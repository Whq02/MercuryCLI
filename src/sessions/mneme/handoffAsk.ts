import { getSessionId, isRunInputClosed } from '../../boot/process-state/processState.js'
import type { CanUseToolFn } from '../../tools/kit/tool.js'
import { getCommandQueue } from '../../engine/command-queue/commandQueue.js'
import type { Message } from '../../engine/message-shapes/message.js'
import type { PermissionDecision } from '../../permissions/rules/permissions.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isUnattendedRun } from '../../engine/posture/runtimePosture.js'
import { runForkedAgent, type CacheSafeParams, type ForkedAgentParams } from '../../crew/agents/forkedAgent.js'
import { EMPTY_USAGE, type NonNullableUsage } from '../../engine/request-parts/emptyUsage.js'
import { outageIsRefusal } from '../../engine/requests/reconnectLadder.js'
import { recoveryNoticeFacts } from '../../engine/requests/recoveryBudget.js'
import { accumulateUsage } from '../../models/roads/anthropic/cacheAndUsage.js'
import { createUserMessage } from '../../engine/message-shapes/factories.js'
import { handoffReask, measureNovelty, noveltyRecord } from './handoffNovelty.js'
import { stampToday } from './entryPage.js'
import { HANDOFF_TEXT_CAP, lastThatAsked, ledgerEntryOf, noteGivenBy, readLedger, recordHandoff } from './ledger.js'
import { lineageJoined } from './lineageSession.js'
import { mnemeProjectKey } from './paths.js'
import { sessionCloseAsks } from './sessionClose.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

export const inThousands = (n: number): string => n.toLocaleString('en-US')

const HANDOFF_ASK =
  `Leave one note for the next session to orient itself just enough for the next session to know the repo\'s workings, nothing else. Include only what this session did or saw: leave out any statement about a file or about git that no tool call of this session showed — do not guess it or copy it from an earlier note — and if this session did and saw nothing, say so in one line. Keep prose concise, effective, and short. Reply with the note alone; it is stored exactly as written, up to ${inThousands(HANDOFF_TEXT_CAP)} characters.`

export const HANDOFF_ASK_BUDGET_MS = 120_000

const asked = new Set<string>()

export function handoffAsked(sessionId: string): boolean {
  return asked.has(sessionId)
}

function sessionEndsWithThisTurn(): boolean {
  return isRunInputClosed() && !getCommandQueue().some(command => command.agentId === undefined)
}

export function handoffAskDue(input: { agentId?: string; querySource?: string; sessionId?: string }): boolean {
  if (!lineageJoined() || isUnattendedRun()) return false
  if (input.agentId !== undefined) return false
  if (input.querySource !== 'sdk' && input.querySource !== 'main_thread') return false
  const sessionId = input.sessionId ?? String(getSessionId())
  if (asked.has(sessionId)) return false
  if (!sessionEndsWithThisTurn()) return false
  const entry = ledgerEntryOf(mnemeProjectKey(), sessionId)
  return entry !== null && entry.handoff === null
}

function textOf(message: Message): string {
  if (message.type !== 'assistant' || message.isApiErrorMessage === true) return ''
  const parts: string[] = []
  for (const block of message.message.content) {
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

export function assistantText(messages: readonly Message[]): string {
  const message = messages.findLast(row => row.type === 'assistant' || row.type === 'user')
  if (message?.type !== 'assistant' || message.message.content.some(block => block.type === 'tool_use')) return ''
  return textOf(message)
}

function finalAssistant(messages: readonly Message[]): Message | null {
  const message = messages.findLast(row => row.type === 'assistant' || row.type === 'user')
  return message?.type === 'assistant' ? message : null
}

function handoffAskText(sessionId: string): { text: string; tools: Set<string> } {
  const extra = sessionCloseAsks(sessionId)
  const tools = new Set<string>()
  for (const ask of extra) for (const tool of ask.tools ?? []) tools.add(tool)
  return { text: [HANDOFF_ASK, ...extra.map(ask => ask.line.trim())].join('\n'), tools }
}

export function handoffNotice(note: { text: string; stored: boolean; overCap?: boolean } | null): string {
  if (note === null) return 'No note was kept: the model gave none.'
  if (note.overCap === true) return `No note was kept: it was ${inThousands(note.text.length)} characters, and a note is kept exactly as written only up to ${inThousands(HANDOFF_TEXT_CAP)}.`
  if (!note.stored) return 'No note was kept: it could not be written to the record of this project.'
  return `Note kept for the next session (${inThousands(note.text.length)} characters).`
}

export function noteGivenLine(sessionId: string): string | null {
  if (!lineageJoined()) return null
  const note = noteGivenBy(lastThatAsked(readLedger(mnemeProjectKey()), sessionId))
  return note === null ? null : `Started from the note the last session left, written ${stampToday(note.at)} (${inThousands(note.text.length)} characters).`
}

export type AskRunner = (params: ForkedAgentParams) => Promise<{ messages: Message[]; terminal?: { reason: string }; totalUsage?: NonNullableUsage }>

export async function askForHandoff(input: {
  cacheSafeParams: CacheSafeParams
  sessionId?: string
  signal?: AbortSignal
  localExit?: boolean
  again?: boolean
  budgetMs?: number
  canUseTool?: CanUseToolFn
  run?: AskRunner
  onUsage?: (usage: NonNullableUsage) => void
}): Promise<{ text: string; stored: boolean; reasked: boolean; overCap?: boolean } | null> {
  const sessionId = input.sessionId ?? String(getSessionId())
  if (!lineageJoined() || (asked.has(sessionId) && input.again !== true)) return null
  asked.add(sessionId)
  const abortController = new AbortController()
  const budget = startTimeout(() => abortController.abort(new Error('the handoff ask ran past its budget')), input.budgetMs ?? HANDOFF_ASK_BUDGET_MS)
  const onParentAbort = (): void => abortController.abort(input.signal?.reason)
  if (input.signal?.aborted) onParentAbort()
  else input.signal?.addEventListener('abort', onParentAbort, { once: true })
  const ask = handoffAskText(sessionId)
  const denied: PermissionDecision = {
    behavior: 'deny',
    message: 'the note is written from what is already known; tools are unavailable while leaving it',
    decisionReason: { type: 'other', reason: 'the session is leaving its note' },
  }
  const canUseTool: CanUseToolFn = async (tool, toolInput, toolUseContext, assistantMessage, toolUseID, forceDecision) => {
    if (!ask.tools.has(tool.name)) return denied
    if (input.canUseTool === undefined) return { behavior: 'allow' }
    return input.canUseTool(tool, toolInput, toolUseContext, assistantMessage, toolUseID, forceDecision)
  }
  const onMessage = (message: Message): void => {
    const facts = recoveryNoticeFacts(message)
    if (input.localExit && facts?.status === 503 && message.type === 'system' && message.subtype === 'api_error' && /\bstill loading\b|\bshutting down\b|\bdraining\b/i.test(message.error.message)) abortController.abort(message.error)
    const outage = facts?.outage
    if (outage !== undefined && outageIsRefusal(outage.code)) abortController.abort(new Error("nothing listens at the model's address"))
  }
  try {
    const run: AskRunner = input.run ?? runForkedAgent
    const askMessage: Message = { ...createUserMessage({ content: ask.text, isMeta: true }), replyEffort: 'low' }
    const params = (promptMessages: Message[]): ForkedAgentParams =>
      ({
        promptMessages,
        cacheSafeParams: input.cacheSafeParams,
        canUseTool,
        querySource: 'side_question',
        forkLabel: 'handoff',
        onMessage,
        overrides: { abortController, alwaysCallCanUseTool: true },
        ...(input.localExit ? { maxOutputTokens: 2048 } : {}),
        maxTurns: ask.tools.size > 0 ? 4 : 2,
        skipTranscript: true,
        skipCacheWrite: true,
      }) as ForkedAgentParams
    const result = await run(params([askMessage]))
    let usage = result.totalUsage ?? EMPTY_USAGE
    if (result.terminal?.reason !== 'completed' || abortController.signal.aborted) {
      input.onUsage?.(usage)
      return null
    }
    const first = assistantText(result.messages)
    if (first.trim() === '' || !lineageJoined()) {
      input.onUsage?.(usage)
      return null
    }
    let text = first
    let reasked = false
    const measure = measureNovelty(first, noveltyRecord(mnemeProjectKey(), sessionId))
    const answer = finalAssistant(result.messages)
    if (measure.reask && answer !== null) {
      reasked = true
      try {
        const again = await run(params([askMessage, answer, { ...createUserMessage({ content: handoffReask(measure), isMeta: true }), replyEffort: 'low' }]))
        usage = accumulateUsage(usage, again.totalUsage ?? EMPTY_USAGE)
        const second = again.terminal?.reason === 'completed' && !abortController.signal.aborted ? assistantText(again.messages) : ''
        if (second.trim() !== '') text = second
      } catch (error) {
        logForDebugging(`handoff re-ask failed for ${sessionId}; the first note stands: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    input.onUsage?.(usage)
    if (text.length > HANDOFF_TEXT_CAP) {
      logForDebugging(`handoff note for ${sessionId} not stored: ${text.length} characters over the ${HANDOFF_TEXT_CAP} cap`)
      return { text, stored: false, reasked, overCap: true }
    }
    const entry = recordHandoff(mnemeProjectKey(), sessionId, text)
    return { text, stored: entry?.handoff?.text === text, reasked }
  } catch (error) {
    logForDebugging(`handoff ask failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    return null
  } finally {
    stopTimeout(budget)
    input.signal?.removeEventListener('abort', onParentAbort)
  }
}
