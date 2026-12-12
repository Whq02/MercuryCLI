import { randomUUID } from 'node:crypto'
import type { Capabilities, ElicitationAnswer, ElicitationRequestParams, PermissionAnswer, PermissionRequestParams } from '../runner-wire/methods.js'
import { ASK_LEFT_BY_NOBODY, ASK_LEFT_BY_TIMEOUT, SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import type { Peer } from '../runner-wire/peer.js'
import { PeerClosed } from '../runner-wire/peer.js'
import type { ElicitResult } from '../../integrations/mcp-shapes/sdk.js'
import type { CanUseToolFn, Tool, ToolUseContext } from '../../tools/kit/tool.js'
import { PERMISSION_MODES, type PermissionDecision, type PermissionDecisionReason, type PermissionUpdate } from '../../permissions/rules/permissions.js'
import { formatLimit, isDeadlineExceeded } from '../../platform/async/deadline.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { fireHooks, type HookFireResult } from '../../integrations/event-hooks/fire.js'
import { getSessionId } from '../../boot/process-state/processState.js'
import { holderLeftOf, holderLeftUnanswered, UNANSWERED_ASK_REJECT_MESSAGE, turnCutOf } from '../../engine/message-shapes/rejectionText.js'
import { encodeDecisionReasonForWire } from '../../permissions/rules/decisionReasonWire.js'
import { hasPermissionsToUseTool } from '../../permissions/rules/decision/decisionDoor.js'
import { isChangedInput, readOfferedInput } from '../../engine/tool-dispatch/offeredInput.js'
import { applyPermissionUpdates, persistPermissionUpdates } from '../../permissions/rules/permissionUpdate.js'
import { askExpiredCause, askLimitMs, unansweredAskRefusal } from '../../permissions/rules/askClock.js'
import { BASH_TOOL_NAME } from '../../tools/kit/names/bash.js'
import { POWERSHELL_TOOL_NAME } from '../../tools/kit/names/powershell.js'
import { resolveShellCwd } from '../../platform/shell/shellExec.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'
import { recordAskRow } from '../../sessions/transcripts/writer.js'
import type { AskRowFields } from '../../engine/rows/storage.js'

const DOOR_CLOSED_CAUSE = 'the host closed the runner door while the ask was pending'

export function unansweredAskCause(reason: unknown): string | undefined {
  if (turnCutOf(reason).kind !== 'idle-timeout') return undefined
  const limitMs = isDeadlineExceeded(reason) ? (reason as { limitMs?: unknown }).limitMs : undefined
  return typeof limitMs === 'number' && Number.isFinite(limitMs) && limitMs > 0
    ? `nobody answered within ${formatLimit(limitMs, 'configured')}, the turn's no-progress limit`
    : "nobody answered before the turn's no-progress timeout"
}

class AskAborted extends Error {
  constructor(message = 'the ask was aborted') {
    super(message)
    this.name = 'AskAborted'
  }
}

type ToolAskParams = PermissionRequestParams

type AskAnswer = PermissionAnswer & { unanswered?: true; rechecked?: PermissionDecision }
type AskLeft = Pick<Extract<AskRowFields, { step: 'left' }>, 'how' | 'allow' | 'by'>

function leftAs(answer: AskAnswer): AskLeft {
  const allow = answer.outcome === 'allow'
  if (answer.rechecked !== undefined) return { how: 'answered', allow: true, by: 'rule' }
  if (answer.by === ASK_LEFT_BY_TIMEOUT) return { how: 'expired', allow }
  if (answer.by === ASK_LEFT_BY_NOBODY || answer.unanswered === true) return { how: 'withdrawn', allow }
  return { how: 'answered', allow, ...(answer.by !== undefined ? { by: answer.by } : {}) }
}
type AskOptions = { signal?: AbortSignal; key: string; recheck?: () => Promise<PermissionDecision | undefined> }

interface AskChannel {
  askPermission(params: PermissionRequestParams, opts: AskOptions): Promise<AskAnswer>
  parkedAsks(): number
  recheckPendingPermissionRequests(): Promise<void>
}

export interface AskHost extends AskChannel {
  createCanUseTool(): CanUseToolFn
  handleElicitation(serverName: string, message: string, requestedSchema?: Record<string, unknown>, signal?: AbortSignal, mode?: 'form' | 'url', url?: string, elicitationId?: string): Promise<ElicitResult>
  denyPendingPermissionRequests(cause: string): number
  recheckPendingPermissionRequests(): Promise<void>
  pendingControlRequestCount(): number
  setOnControlRequestSent(cb: (() => void) | undefined): void
  setOnControlRequestResolved(cb: (() => void) | undefined): void
}

function serializeDecisionReason(reason: unknown): string | undefined {
  if (!reason || typeof reason !== 'object') return undefined
  const typed = reason as { type?: string; reason?: string; hookName?: string }
  switch (typed.type) {
    case 'rule':
    case 'mode':
    case 'subcommandResult':
    case 'permissionPromptTool':
      return undefined
    default: {
      if (typeof typed.reason === 'string' && typed.reason.length > 0) return typed.reason
      return undefined
    }
  }
}

function describeToolAction(tool: Tool, input: Record<string, unknown>): string {
  try {
    const described =
      (tool as { getActivityDescription?: (i: unknown) => string | null }).getActivityDescription?.(input) ??
      (tool as { getToolUseSummary?: (i: unknown) => string | null }).getToolUseSummary?.(input) ??
      (tool as { userFacingName?: (i: unknown) => string }).userFacingName?.(input)
    return described || tool.name
  } catch {
    return tool.name
  }
}

function decisionOfAnswer(
  answer: AskAnswer,
  tool: Tool,
  originalInput: Record<string, unknown>,
  toolUseContext: Pick<ToolUseContext, 'abortController' | 'setAppState'>,
  onRulesChanged?: () => void,
): PermissionDecision {
  if (answer.outcome === 'allow') {
    const updatedInput = answer.input !== undefined ? answer.input : originalInput
    const updates = (answer.rules ?? []) as PermissionUpdate[]
    if (updates.length > 0) {
      persistPermissionUpdates(updates, { byOperator: true })
      let changed = false
      toolUseContext.setAppState(previous => {
        const updated = applyPermissionUpdates(previous.toolPermissionContext, updates)
        if (updated === previous.toolPermissionContext) return previous
        changed = true
        return { ...previous, toolPermissionContext: updated }
      })
      if (changed) onRulesChanged?.()
    }
    return {
      behavior: 'allow',
      updatedInput,
      userModified: false,
      decisionReason: { type: 'permissionPromptTool', permissionPromptToolName: tool.name, toolResult: answer },
    }
  }
  if (answer.stop === true) toolUseContext.abortController.abort()
  return {
    behavior: 'deny',
    message: answer.message ?? 'Permission denied by the host',
    decisionReason: { type: 'permissionPromptTool', permissionPromptToolName: tool.name, toolResult: answer },
    ...(answer.unanswered === true ? { unanswered: true } : {}),
  }
}

async function readAnsweredInput(decision: PermissionDecision, tool: Tool, asked: Record<string, unknown>, toolUseContext: ToolUseContext): Promise<PermissionDecision> {
  if (decision.behavior !== 'allow' || !isChangedInput(decision.updatedInput, asked)) return decision
  const read = await readOfferedInput(tool, asked, decision.updatedInput, toolUseContext)
  return read.behavior === 'deny' ? read.decision : { ...decision, updatedInput: read.input }
}

function createHostCanUseTool(channel: AskChannel): CanUseToolFn {
  const canUseTool: CanUseToolFn = async (tool, input, toolUseContext, assistantMessage, toolUseID, forceDecision) => {
    const key = randomUUID()
    const parentSignal = toolUseContext.abortController.signal
    const requestController = new AbortController()
    let awayTimer: ReturnType<typeof setTimeout> | undefined
    let away = false
    let askLimit = 0
    let raised = false
    let left: AskLeft = { how: 'withdrawn', allow: false }
    const named = assistantMessage.isVirtual !== true
    const child = toolUseContext.agentId === undefined ? undefined : { agentId: toolUseContext.agentId, messageUuid: assistantMessage.uuid }
    const forwardParentAbort = (): void => requestController.abort()
    parentSignal.addEventListener('abort', forwardParentAbort, { once: true })
    try {
      const engineResult = (forceDecision ?? (await hasPermissionsToUseTool(tool, input, toolUseContext, assistantMessage, toolUseID))) as PermissionDecision
      if (engineResult.behavior === 'allow' || engineResult.behavior === 'deny') return engineResult

      const permissionMode = (toolUseContext.getAppState() as { toolPermissionContext: { mode: string } }).toolPermissionContext.mode
      const wireMode = isOneOf(PERMISSION_MODES, permissionMode) ? permissionMode : undefined
      askLimit = askLimitMs({ mode: permissionMode, crewmate: toolUseContext.agentId !== undefined })
      const askResult = engineResult as { suggestions?: PermissionUpdate[]; blockedPath?: string; decisionReason?: PermissionDecisionReason }

      const hookDecisionPromise = (async (): Promise<HookFireResult | null> => {
        const asked = await fireHooks(
          'permission.ask',
          { tool: tool.name, input, call_id: toolUseID, ...(askResult.suggestions !== undefined ? { suggestions: askResult.suggestions } : {}) },
          { scope: { sessionId: String(getSessionId()), ...(toolUseContext.agentId !== undefined ? { crewmateId: toolUseContext.agentId } : {}) }, signal: parentSignal, toolUseContext, permissionMode },
        )
        return asked.answer.block !== undefined || asked.answer.permission === 'allow' || asked.answer.stop !== undefined ? asked : null
      })()

      const reason = serializeDecisionReason(askResult.decisionReason)
      const reasonDetail = encodeDecisionReasonForWire(askResult.decisionReason)
      const description = tool.isMcp === true
        ? await tool.description(input, {
            isNonInteractiveSession: toolUseContext.options.isNonInteractiveSession,
            toolPermissionContext: toolUseContext.getAppState().toolPermissionContext,
            tools: toolUseContext.options.tools,
          })
        : undefined
      const params: ToolAskParams = {
        kind: 'tool',
        tool_use_id: toolUseID,
        tool_name: tool.name,
        title: describeToolAction(tool as Tool, input),
        ...(description !== undefined ? { description } : {}),
        input,
        ...(askResult.suggestions !== undefined && askResult.suggestions.length > 0 ? { suggestions: askResult.suggestions } : {}),
        ...(askResult.blockedPath !== undefined ? { blocked_path: askResult.blockedPath } : {}),
        ...(tool.name === BASH_TOOL_NAME || tool.name === POWERSHELL_TOOL_NAME ? { cwd: resolveShellCwd(typeof input.cwd === 'string' ? input.cwd : undefined) } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(reasonDetail !== undefined ? { reason_detail: reasonDetail } : {}),
        ...(toolUseContext.agentId !== undefined ? { agent_id: toolUseContext.agentId } : {}),
        ...(wireMode !== undefined ? { mode: wireMode } : {}),
        ...(named ? { request_id: key } : {}),
        ...(assistantMessage.isVirtual === true ? { virtual: true as const } : {}),
      }
      const requestPromise = channel.askPermission(params, {
        signal: requestController.signal,
        key,
        recheck: async () => {
          const context = toolUseContext.getAppState().toolPermissionContext
          const fresh = await hasPermissionsToUseTool(tool, input, toolUseContext, assistantMessage, toolUseID)
          return toolUseContext.getAppState().toolPermissionContext === context ? fresh : undefined
        },
      })
      raised = named
      if (named) void recordAskRow({ step: 'raised', requestId: key, callId: toolUseID, tool: tool.name, ...(askLimit > 0 ? { expires: new Date(Date.now() + askLimit).toISOString() } : {}) }, child)
      if (askLimit > 0) {
        awayTimer = startTimeout(() => {
          away = true
          requestController.abort(askExpiredCause(askLimit))
        }, askLimit)
      }

      const raceOutcome = await Promise.race([
        hookDecisionPromise.then(decision => ({ source: 'hook' as const, decision })),
        requestPromise.then(answer => ({ source: 'host' as const, answer })),
      ])

      if (away) {
        left = { how: 'expired', allow: false }
        return decisionOfAnswer({ outcome: 'deny', message: unansweredAskRefusal(tool.name, askLimit), unanswered: true }, tool as Tool, input, toolUseContext)
      }
      if (raceOutcome.source === 'hook' && raceOutcome.decision) {
        const asked = raceOutcome.decision
        left = { how: 'answered', allow: asked.answer.block === undefined && asked.answer.stop === undefined, by: 'hook' }
        const hookNames = asked.outcomes.map(outcome => outcome.name).join(', ')
        requestController.abort()
        requestPromise.catch(passedOver)
        if (asked.answer.stop !== undefined) toolUseContext.abortController.abort()
        if (asked.answer.block === undefined && asked.answer.stop === undefined) {
          if (asked.answer.rules?.length) {
            persistPermissionUpdates(asked.answer.rules)
            let changed = false
            toolUseContext.setAppState(previous => {
              const updated = applyPermissionUpdates(previous.toolPermissionContext, asked.answer.rules ?? [])
              if (updated === previous.toolPermissionContext) return previous
              changed = true
              return { ...previous, toolPermissionContext: updated }
            })
            if (changed) void channel.recheckPendingPermissionRequests()
          }
          return await readAnsweredInput({
            behavior: 'allow',
            updatedInput: asked.answer.input ?? input,
            userModified: false,
            decisionReason: { type: 'hook', hookName: hookNames },
          }, tool as Tool, input, toolUseContext)
        }
        return {
          behavior: 'deny',
          message: asked.answer.block ?? asked.answer.stop ?? `a hook (${hookNames}) denied this ${tool.name} call`,
          decisionReason: { type: 'hook', hookName: hookNames, reason: asked.answer.block ?? asked.answer.stop },
        }
      }

      const answer = raceOutcome.source === 'host' ? raceOutcome.answer : await requestPromise
      left = leftAs(answer)
      return answer.rechecked ?? await readAnsweredInput(decisionOfAnswer(answer, tool as Tool, input, toolUseContext, () => {
        void channel.recheckPendingPermissionRequests()
      }), tool as Tool, input, toolUseContext)
    } catch (error) {
      if (away) {
        left = { how: 'expired', allow: false }
        return decisionOfAnswer({ outcome: 'deny', message: unansweredAskRefusal(tool.name, askLimit), unanswered: true }, tool as Tool, input, toolUseContext)
      }
      const holderLeft = parentSignal.aborted ? holderLeftOf(turnCutOf(parentSignal.reason)) : null
      if (holderLeft !== null) return decisionOfAnswer({ outcome: 'deny', message: holderLeftUnanswered(holderLeft), unanswered: true }, tool as Tool, input, toolUseContext)
      const unanswered = parentSignal.aborted ? unansweredAskCause(parentSignal.reason) : undefined
      if (unanswered !== undefined) {
        return decisionOfAnswer({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(tool.name, unanswered), unanswered: true }, tool as Tool, input, toolUseContext)
      }
      return {
        behavior: 'deny',
        message: `Tool permission request failed: ${error instanceof Error ? error.message : String(error)}`,
        decisionReason: { type: 'other', reason: 'permission request failed' },
      }
    } finally {
      if (awayTimer !== undefined) stopTimeout(awayTimer)
      parentSignal.removeEventListener('abort', forwardParentAbort)
      if (raised) void recordAskRow({ step: 'left', requestId: key, callId: toolUseID, ...left }, child)
    }
  }
  return canUseTool
}

type ParkedAsk = {
  id: number | null
  toolName: string
  settle: (answer: AskAnswer) => void
  recheck: () => Promise<void>
}

export function createRunnerAsks(peer: Peer, capabilities: () => Capabilities): AskHost {
  const parked = new Map<string, ParkedAsk>()
  let onParked: (() => void) | undefined
  let onSettled: (() => void) | undefined

  const askPermission = (params: PermissionRequestParams, opts: AskOptions): Promise<AskAnswer> => {
    if (peer.closed) return Promise.reject(new PeerClosed(SESSION_VERBS.answerAsk.runner.name, 'the runner door is closed'))
    if (opts.signal?.aborted) return Promise.reject(new AskAborted('the ask was aborted before it was sent'))
    return new Promise<AskAnswer>((resolve, reject) => {
      let settled = false
      const entry: ParkedAsk = {
        id: null,
        toolName: params.tool_name,
        settle: answer => {
          if (settled) return
          settled = true
          parked.delete(opts.key)
          if (entry.id !== null) peer.cancel(entry.id, 'settled by the runner')
          onSettled?.()
          resolve(answer)
        },
        recheck: async () => {
          if (settled || opts.signal?.aborted || opts.recheck === undefined) return
          try {
            const decision = await opts.recheck()
            if (!settled && !opts.signal?.aborted && decision?.behavior === 'allow') entry.settle({ outcome: 'allow', rechecked: decision })
          } catch (error) {
            logForDebugging(`permission recheck failed for ${entry.toolName}: ${error instanceof Error ? error.message : String(error)}`)
          }
        },
      }
      parked.set(opts.key, entry)
      onParked?.()
      const finish = (): void => {
        if (settled) return
        settled = true
        parked.delete(opts.key)
        onSettled?.()
      }
      const sent = peer.send(SESSION_VERBS.answerAsk.runner.name, params, { deadlineMs: null, signal: opts.signal })
      entry.id = sent.id
      sent.answer
        .then(answer => {
          if (settled) return
          finish()
          resolve(answer)
        })
        .catch((error: unknown) => {
          if (settled) return
          finish()
          if (error instanceof PeerClosed) {
            resolve({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(entry.toolName, DOOR_CLOSED_CAUSE), unanswered: true })
            return
          }
          reject(error instanceof Error ? error : new Error(String(error)))
        })
    })
  }

  const recheckPendingPermissionRequests = async (): Promise<void> => {
    await Promise.all([...parked.values()].map(entry => entry.recheck()))
  }

  const channel: AskChannel = { askPermission, parkedAsks: () => parked.size, recheckPendingPermissionRequests }

  return {
    ...channel,
    createCanUseTool: () => createHostCanUseTool(channel),
    async handleElicitation(serverName, message, requestedSchema, signal, mode, url, elicitationId): Promise<ElicitResult> {
      if (!capabilities().elicitation) {
        logForDebugging(`elicitation for ${serverName}: the host declared no elicitation; answered cancel`)
        return { action: 'cancel' } as ElicitResult
      }
      const params: ElicitationRequestParams = {
        server: serverName,
        message,
        ...(mode !== undefined ? { mode } : {}),
        ...(url !== undefined ? { url } : {}),
        ...(elicitationId !== undefined ? { elicitation_id: elicitationId } : {}),
        ...(requestedSchema !== undefined ? { schema: requestedSchema } : {}),
      }
      try {
        const answer: ElicitationAnswer = await peer.request(SESSION_VERBS.elicitationRequest.runner.name, params, { deadlineMs: null, signal })
        return answer as ElicitResult
      } catch (error) {
        logForDebugging(`elicitation for ${serverName} failed; resolving as cancel: ${error instanceof Error ? error.message : String(error)}`)
        return { action: 'cancel' } as ElicitResult
      }
    },
    denyPendingPermissionRequests(cause) {
      let settledCount = 0
      for (const entry of [...parked.values()]) {
        entry.settle({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(entry.toolName, cause), unanswered: true })
        settledCount++
      }
      return settledCount
    },
    pendingControlRequestCount: () => peer.pendingCount,
    setOnControlRequestSent: cb => {
      onParked = cb
    },
    setOnControlRequestResolved: cb => {
      onSettled = cb
    },
  }
}

function settleUnansweredAsk(tool: Pick<Tool, 'settleUnansweredAsk'>, input: Record<string, unknown>, decision: PermissionDecision): PermissionDecision {
  if (decision.behavior !== 'ask' || typeof tool.settleUnansweredAsk !== 'function') return decision
  return tool.settleUnansweredAsk(input, decision) ?? decision
}

export function createRuleOnlyAsks(): AskHost {
  const canUseTool: CanUseToolFn = async (tool, input, toolUseContext, assistantMessage, toolUseId, forceDecision) =>
    settleUnansweredAsk(tool as Tool, input, (forceDecision ?? (await hasPermissionsToUseTool(tool, input, toolUseContext, assistantMessage, toolUseId))) as PermissionDecision)
  return {
    askPermission: params => Promise.resolve({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(params.tool_name, 'this run has no host to answer it'), unanswered: true }),
    parkedAsks: () => 0,
    createCanUseTool: () => canUseTool,
    handleElicitation: () => Promise.resolve({ action: 'cancel' } as ElicitResult),
    denyPendingPermissionRequests: () => 0,
    recheckPendingPermissionRequests: async () => {},
    pendingControlRequestCount: () => 0,
    setOnControlRequestSent: () => {},
    setOnControlRequestResolved: () => {},
  }
}
