
import { existsSync, readFileSync } from 'node:fs'
import { historyHead, historyRange } from '../../sessions/transcripts/historyParts.js'
import path from 'node:path'

import { decodeTranscriptBuffer } from '../../sessions/fabric/transcriptDecode.js'
import { startsWithApiErrorPrefix } from '../../engine/requests/apiErrorPrefix.js'
import type { ApiUsage } from '../../engine/message-shapes/wire.js'
import { turnCutOfText, turnCutResultText } from '../../engine/message-shapes/turnCut.js'
import { deriveUUID } from '../../engine/message-shapes/identity.js'
import { getTokenCountFromUsage } from '../../engine/context-window/tokenUsage.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../tools/kit/names/structuredOutput.js'
import { crewmateOutcomeOf } from '../../tools/structured-output/crewmateOutcome.js'
import { ownWordsOn, repairTurnAfter, reportOf, summaryIsReport, yieldAnswerOf } from '../../tools/crewmate/structuredResult.js'
import type { Message } from '../../engine/message-shapes/message.js'
import type { ContractSource, OutcomeDrawing } from '../../tools/structured-output/contract.js'
import { ONE_SHOT_BUILTIN_AGENT_TYPES } from '../../tools/kit/names/crewmate.js'
import { changeTransactionEnabled } from '../../tools/engines/change-transaction/contracts.js'
import { savedCloseNoteOf } from '../../screen/messages/savedCloseNote.js'

export const PROMPT_CAP_CHARS = 8_000
export const ACTIVITY_LAST_N = 40
export const ACTIVITY_INPUT_SUMMARY_CHARS = 120
export const ACTIVITY_RESULT_PREVIEW_CHARS = 200
export const REASONING_LAST_N = 8
export const REASONING_EACH_CAP_CHARS = 2_000
export const OUTCOME_CAP_CHARS = 4_000

export const MAX_FULL_READ_BYTES = 16 * 1024 * 1024
const HEAD_READ_BYTES = 64 * 1024
const TAIL_READ_BYTES = 2 * 1024 * 1024

export type CrewmateToolCallView = {
  name: string
  inputSummary: string
  resultPreview?: string
  isError?: boolean
  timestamp?: string
}

export type CrewmateUsageRollup = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  contextTokens: number
  apiTurns: number
}

export type CrewmateTranscriptView = {
  prompt?: string
  promptTruncated?: boolean
  toolCalls: CrewmateToolCallView[]
  toolCallsTotal: number
  reasoning: string[]
  reasoningTotal: number
  unreadableReasoningTotal: number
  finalText?: string
  finalTextTruncated?: boolean
  model?: string
  usage?: CrewmateUsageRollup
  entryCount: number
  truncatedRead?: boolean
  end: CrewmateTranscriptEnd
}

export type CrewmateTranscriptEnd = {
  kind: 'completed' | 'failed' | 'stopped' | 'cut'
  words: string
}
const OPEN_END: CrewmateTranscriptEnd = { kind: 'cut', words: 'cut off mid-turn' }
const NO_ROWS_END: CrewmateTranscriptEnd = { kind: 'cut', words: 'no readable rows' }
const COMPLETED_END: CrewmateTranscriptEnd = { kind: 'completed', words: 'completed' }
const FAILED_END: CrewmateTranscriptEnd = { kind: 'failed', words: 'failed' }
const STOPPED_END: CrewmateTranscriptEnd = { kind: 'stopped', words: 'stopped' }

export function transcriptEndWords(end: CrewmateTranscriptEnd | undefined): string {
  return end === undefined ? 'transcript on disk (unreadable)' : `${end.words} (transcript on disk)`
}

const clip = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max)}…`

export function summarizeToolInput(input: unknown): string {
  if (input === null || input === undefined) return ''
  if (typeof input !== 'object') return clip(String(input), ACTIVITY_INPUT_SUMMARY_CHARS)
  const obj = input as Record<string, unknown>
  for (const key of [
    'command',
    'file_path',
    'path',
    'pattern',
    'query',
    'prompt',
    'description',
    'url',
  ]) {
    const v = obj[key]
    if (typeof v === 'string' && v.length > 0) {
      return clip(v.replace(/\s+/g, ' '), ACTIVITY_INPUT_SUMMARY_CHARS)
    }
  }
  const first = Object.values(obj).find(
    v => typeof v === 'string' && (v as string).length > 0,
  )
  if (typeof first === 'string') {
    return clip(first.replace(/\s+/g, ' '), ACTIVITY_INPUT_SUMMARY_CHARS)
  }
  try {
    return clip(JSON.stringify(obj) ?? '', ACTIVITY_INPUT_SUMMARY_CHARS)
  } catch (error) {
    passedOver(error)
    return '<unserializable input>'
  }
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(b =>
        b && typeof b === 'object' && (b as { type?: unknown }).type === 'text'
          ? String((b as { text?: unknown }).text ?? '')
          : '',
      )
      .join(' ')
  }
  return ''
}

type ResponseView = { id: string | undefined; calls: Array<{ id: string | undefined; name: string; input: unknown }>; texts: string[]; own: boolean }

function answersAYield(response: ResponseView | null, results: readonly unknown[]): boolean {
  return results.some(b => {
    const block = b && typeof b === 'object' ? (b as Record<string, unknown>) : undefined
    if (block === undefined || block.type !== 'tool_result' || block.is_error === true) return false
    return response !== null && response.calls.some(call => call.name === STRUCTURED_OUTPUT_TOOL_NAME && call.id !== undefined && call.id === block.tool_use_id)
  })
}

function yieldWordsOf(response: ResponseView | null, results: readonly unknown[]): string | null {
  const call = response !== null && response.calls.length === 1 ? response.calls[0] : undefined
  if (response === null || call === undefined || !answersAYield(response, results)) return null
  return yieldAnswerOf({ texts: response.texts, own: response.own, summary: crewmateOutcomeOf(call.input)?.summary.trim() ?? '' }).join('\n')
}

function holdsToolResult(block: unknown): boolean {
  return block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'tool_result'
}

function turnRow<T extends { type?: unknown }>(row: T): row is T & Message {
  return row.type === 'user' || row.type === 'assistant' || row.type === 'attachment'
}

function failedEntry(entry: RawEntry): boolean {
  if (entry.isApiErrorMessage === true) return true
  const content = entry.message?.content
  return Array.isArray(content) && content.some(block => block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && startsWithApiErrorPrefix(String((block as { text?: unknown }).text ?? '')))
}

const NO_SIDECAR = { source: 'built-in', model: undefined } as const

function contractBeside(file: string): { source: ContractSource; model: string | undefined } {
  if (!file.endsWith('.jsonl')) return NO_SIDECAR
  try {
    const sidecar = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as { model?: unknown; structuredOutputSpec?: { source?: unknown } } | null
    const source = sidecar?.structuredOutputSpec?.source
    return { source: source === 'dispatch' || source === 'agent-definition' ? source : 'built-in', model: typeof sidecar?.model === 'string' ? sidecar.model : undefined }
  } catch (error) {
    passedOver(error)
    return NO_SIDECAR
  }
}

type RawEntry = {
  type?: unknown
  timestamp?: unknown
  isMeta?: unknown
  isApiErrorMessage?: unknown
  roadNote?: unknown
  attachment?: { type?: unknown }
  message?: {
    id?: unknown
    role?: unknown
    model?: unknown
    content?: unknown
    usage?: Record<string, unknown>
  }
}

export async function readCrewmateTranscript(
  file: string,
): Promise<CrewmateTranscriptView | undefined> {
  let raw: string
  let truncatedRead = false
  try {
    const head = historyHead(file)
    if (!head.end && !existsSync(file)) return undefined
    const size = head.before + head.end - head.start
    if (size <= MAX_FULL_READ_BYTES) raw = historyRange(head, 0, size).toString('utf8')
    else {
      truncatedRead = true
      const first = historyRange(head, 0, HEAD_READ_BYTES).toString('utf8')
      const last = historyRange(head, size - TAIL_READ_BYTES, size).toString('utf8')
      raw = first.slice(0, first.lastIndexOf('\n') + 1) + last.slice(last.indexOf('\n') + 1)
    }
  } catch (error) {
    passedOver(error)
    return undefined
  }

  const entries = decodeTranscriptBuffer<RawEntry>(raw).entries

  let prompt: string | undefined
  let promptTruncated = false
  const toolCallsAll: CrewmateToolCallView[] = []
  const pendingResults = new Map<string, CrewmateToolCallView>()
  const reasoningAll: string[] = []
  let unreadableReasoningTotal = 0
  let model: string | undefined
  const usage: CrewmateUsageRollup = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    contextTokens: 0,
    apiTurns: 0,
  }
  const seenUsageIds = new Set<string>()
  const seenToolUseIds = new Set<string>()
  let end: CrewmateTranscriptEnd = OPEN_END
  let helperEnd = end
  let mercuryRow = false
  const mark = (next: CrewmateTranscriptEnd): void => {
    end = next
    if (!mercuryRow) helperEnd = next
  }
  let repairing = false
  let response: ResponseView | null = null

  for (const e of entries) {
    repairing = repairTurnAfter(repairing, e)
    const msg = e.message
    const content = msg?.content
    mercuryRow = e.type === 'user' && e.isMeta === true && !(Array.isArray(content) && content.some(holdsToolResult))
    if (e.type === 'user') {
      mark(OPEN_END)
      const yielded = Array.isArray(content) ? yieldWordsOf(response, content) : null
      response = null
      const cutOf = (text: string): void => {
        const cut = turnCutOfText(text)
        if (cut === null) return
        mark(cut.kind === 'operator' ? STOPPED_END : { kind: 'cut', words: turnCutResultText(cut).replace(/^Cut off/, 'cut off') })
      }
      if (typeof content === 'string') cutOf(content)
      if (prompt === undefined && typeof content === 'string') {
        promptTruncated = content.length > PROMPT_CAP_CHARS
        prompt = clip(content, PROMPT_CAP_CHARS)
        continue
      }
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || typeof b !== 'object') continue
          const block = b as Record<string, unknown>
          if (block.type === 'text') cutOf(String(block.text ?? ''))
          if (prompt === undefined && block.type === 'text') {
            const t = String(block.text ?? '')
            promptTruncated = t.length > PROMPT_CAP_CHARS
            prompt = clip(t, PROMPT_CAP_CHARS)
          }
          if (block.type === 'tool_result') {
            const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : ''
            const call = pendingResults.get(id)
            if (call) {
              call.resultPreview = clip(
                toolResultText(block.content).replace(/\s+/g, ' ').trim(),
                ACTIVITY_RESULT_PREVIEW_CHARS,
              )
              call.isError = block.is_error === true
              pendingResults.delete(id)
            }
          }
        }
      }
      if (yielded !== null && (repairing || yielded !== '') && end === OPEN_END) mark(COMPLETED_END)
      continue
    }
    if (e.type === 'attachment' && e.attachment?.type === 'queued_command') {
      mark(OPEN_END)
      response = null
      continue
    }
    if (e.type !== 'assistant') continue

    if (typeof msg?.model === 'string') model = msg.model
    const mid = typeof msg?.id === 'string' ? msg.id : undefined
    const u = msg?.usage
    if (u && (mid === undefined || !seenUsageIds.has(mid))) {
      if (mid !== undefined) seenUsageIds.add(mid)
      usage.apiTurns += 1
      const n = (v: unknown): number => (typeof v === 'number' ? v : 0)
      usage.inputTokens += n(u.input_tokens)
      usage.outputTokens += n(u.output_tokens)
      usage.cacheReadTokens += n(u.cache_read_input_tokens)
      usage.cacheCreationTokens += n(u.cache_creation_input_tokens)
      usage.contextTokens = getTokenCountFromUsage({
        input_tokens: n(u.input_tokens),
        output_tokens: n(u.output_tokens),
        cache_read_input_tokens: n(u.cache_read_input_tokens),
        cache_creation_input_tokens: n(u.cache_creation_input_tokens),
        ...(typeof u.context_input_tokens === 'number' ? { context_input_tokens: u.context_input_tokens } : {}),
      } as ApiUsage)
    }
    if (!Array.isArray(content)) continue
    if (response === null || mid === undefined || response.id !== mid) response = { id: mid, calls: [], texts: [], own: false }
    let opensCall = false
    let apiError = e.isApiErrorMessage === true
    let spoke = false
    for (const b of content) {
      if (!b || typeof b !== 'object') continue
      const block = b as Record<string, unknown>
      if (block.type === 'tool_use') {
        opensCall = true
        const id = typeof block.id === 'string' ? block.id : undefined
        if (id !== undefined) {
          if (seenToolUseIds.has(id)) continue
          seenToolUseIds.add(id)
        }
        const call: CrewmateToolCallView = {
          name: String(block.name ?? '?'),
          inputSummary: summarizeToolInput(block.input),
          timestamp: typeof e.timestamp === 'string' ? e.timestamp : undefined,
        }
        toolCallsAll.push(call)
        response.calls.push({ id, name: call.name, input: block.input })
        if (id !== undefined) pendingResults.set(id, call)
      } else if (block.type === 'thinking') {
        const t = String(block.thinking ?? '')
        if (t.length > 0) reasoningAll.push(clip(t, REASONING_EACH_CAP_CHARS))
        else unreadableReasoningTotal += 1
      } else if (block.type === 'redacted_thinking') {
        unreadableReasoningTotal += 1
      } else if (block.type === 'text') {
        const t = String(block.text ?? '')
        if (startsWithApiErrorPrefix(t)) apiError = true
        if (t.trim().length > 0) {
          spoke = true
          if (!apiError && e.roadNote !== true) {
            response.texts.push(t)
            if (ownWordsOn(model, block)) response.own = true
          }
        }
      }
    }
    if (apiError) mark(FAILED_END)
    else if (opensCall) mark(OPEN_END)
    else if (spoke) mark(COMPLETED_END)
  }

  const launched = contractBeside(file)
  const turnRows: Message[] = entries.filter(turnRow).filter(entry => !(entry.type === 'assistant' && failedEntry(entry)))
  const report = reportOf(turnRows, { source: launched.source }, launched.model, helperEnd.kind === 'completed').blocks.join('\n')
  const finalText = report === '' ? undefined : report

  return {
    end: entries.length === 0 ? NO_ROWS_END : end,
    prompt,
    promptTruncated: promptTruncated || undefined,
    toolCalls: toolCallsAll.slice(-ACTIVITY_LAST_N),
    toolCallsTotal: toolCallsAll.length,
    reasoning: reasoningAll.slice(-REASONING_LAST_N),
    reasoningTotal: reasoningAll.length,
    unreadableReasoningTotal,
    finalText: finalText === undefined ? undefined : clip(finalText, OUTCOME_CAP_CHARS),
    finalTextTruncated:
      finalText !== undefined && finalText.length > OUTCOME_CAP_CHARS
        ? true
        : undefined,
    model,
    usage: usage.apiTurns > 0 ? usage : undefined,
    entryCount: entries.length,
    truncatedRead: truncatedRead || undefined,
  }
}

export function crewmateTranscriptFileIn(
  transcriptDir: string,
  agentId: string,
): string {
  return path.join(transcriptDir, `agent-${agentId}.jsonl`)
}

export function resolveCrewmateTranscriptFile(
  dirs: readonly (string | undefined)[],
  agentId: string,
): string | undefined {
  let primary: string | undefined
  for (const d of dirs) {
    if (!d) continue
    const p = crewmateTranscriptFileIn(d, agentId)
    primary ??= p
    try {
      if (existsSync(p)) return p
    } catch (error) {
      passedOver(error)
    }
  }
  return primary
}

export function outcomeDrawingOf(source: ContractSource | undefined, agentType: string | undefined): OutcomeDrawing | undefined {
  if (source !== 'built-in') return undefined
  return changeTransactionEnabled() && !(agentType !== undefined && ONE_SHOT_BUILTIN_AGENT_TYPES.has(agentType)) ? 'note' : 'nothing'
}

export function outcomeDrawingBeside(file: string): OutcomeDrawing | undefined {
  try {
    const sidecar = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as { agentType?: unknown; structuredOutputSpec?: { source?: unknown; draws?: unknown } } | null
    const spec = sidecar?.structuredOutputSpec
    if (spec?.source !== 'built-in') return undefined
    if (spec.draws === 'note' || spec.draws === 'nothing') return spec.draws
    return outcomeDrawingOf('built-in', typeof sidecar?.agentType === 'string' ? sidecar.agentType : undefined)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

type DrawnBlock = { type?: unknown; id?: unknown; name?: unknown; input?: unknown; text?: unknown; tool_use_id?: unknown; is_error?: unknown; phase?: string }
type DrawnRow = { type?: unknown; uuid?: unknown; roadNote?: unknown; isMeta?: unknown; isApiErrorMessage?: unknown; message?: { id?: unknown; model?: unknown; content?: unknown } }
type RowsHeld<T, M extends DrawnRow> = { of: (row: T) => M; with: (row: T, message: M) => T }

const drawnBlocksOf = (row: DrawnRow): DrawnBlock[] => {
  const content = row.message?.content
  return Array.isArray(content) ? (content as DrawnBlock[]) : []
}
const CLOSE_NOTE_INDEX = 0x7c000
const withDrawnBlocks = <M extends DrawnRow>(row: M, content: DrawnBlock[]): M => ({ ...row, message: { ...row.message, content } }) as M
const withNotedBlocks = <M extends DrawnRow>(row: M, content: DrawnBlock[]): M =>
  ({ ...withDrawnBlocks(row, content), ...(typeof row.uuid === 'string' ? { uuid: deriveUUID(row.uuid as Parameters<typeof deriveUUID>[0], CLOSE_NOTE_INDEX) } : {}) }) as M
const lastTextIn = (blocks: readonly DrawnBlock[]): number => blocks.findLastIndex(block => block.type === 'text')
const withNoteAt = (blocks: readonly DrawnBlock[], at: number, note: string): DrawnBlock[] => blocks.map((block, n) => (n === at ? { ...block, text: `${String(block.text)}\n\n${note}` } : block))

export function closeNoteRowsOf<T extends DrawnRow>(rows: T[], drawing: OutcomeDrawing | undefined): T[] {
  return closeNoteRowsHeld<T, T>(rows, drawing, { of: row => row, with: (_row, message) => message })
}

export function closeNoteRowsHeld<T, M extends DrawnRow>(rows: T[], drawing: OutcomeDrawing | undefined, held: RowsHeld<T, M>): T[] {
  if (drawing === undefined) return rows
  const { of, with: put } = held
  const accepted = new Map<unknown, boolean>()
  const landed = new Map<unknown, number>()
  const turnRows: Message[] = []
  for (const row of rows) {
    const message = of(row)
    if (turnRow(message)) turnRows.push(message)
    if (message.type !== 'user') continue
    for (const block of drawnBlocksOf(message)) {
      if (block.type !== 'tool_result') continue
      accepted.set(block.tool_use_id, block.is_error !== true)
      landed.set(block.tool_use_id, turnRows.length)
    }
  }
  const noted = new Set<unknown>()
  const out: T[] = []
  let repairing = false
  let answered = false
  for (const row of rows) {
    const message = of(row)
    const blocks = drawnBlocksOf(message)
    const opened = repairing
    repairing = repairTurnAfter(repairing, message)
    if (repairing && !opened) answered = false
    if (message.type === 'user') {
      const kept = blocks.filter(block => !(block.type === 'tool_result' && noted.has(block.tool_use_id)))
      if (kept.length === blocks.length) out.push(row)
      else if (kept.length > 0) out.push(put(row, withDrawnBlocks(message, kept)))
      continue
    }
    if (message.type !== 'assistant') {
      out.push(row)
      continue
    }
    const response = message.message?.id
    let kept: DrawnBlock[] = []
    let moved = false
    let noteHere = false
    for (const block of blocks) {
      const outcome = block.type === 'tool_use' && block.name === STRUCTURED_OUTPUT_TOOL_NAME && accepted.get(block.id) !== false ? crewmateOutcomeOf(block.input) : undefined
      if (outcome === undefined) {
        kept.push(block)
        continue
      }
      moved = true
      if (!accepted.has(block.id)) continue
      noted.add(block.id)
      if (drawing === 'nothing') {
        const summary = outcome.summary.trim()
        if (summary !== '' && !(repairing && answered) && summaryIsReport(turnRows.slice(0, landed.get(block.id)), undefined)) {
          kept.push({ type: 'text', text: summary })
          noteHere = true
          answered ||= repairing
        }
        continue
      }
      const note = savedCloseNoteOf(outcome)
      const before = response === undefined ? -1 : out.findLastIndex(earlier => of(earlier).type === 'assistant' && of(earlier).message?.id === response && lastTextIn(drawnBlocksOf(of(earlier))) >= 0)
      if (lastTextIn(kept) >= 0) {
        kept = withNoteAt(kept, lastTextIn(kept), note)
        noteHere = true
      } else if (before >= 0) {
        out[before] = put(out[before]!, withNotedBlocks(of(out[before]!), withNoteAt(drawnBlocksOf(of(out[before]!)), lastTextIn(drawnBlocksOf(of(out[before]!))), note)))
      } else {
        kept.push({ type: 'text', text: note })
        noteHere = true
      }
    }
    if (!moved) out.push(row)
    else if (kept.length > 0) out.push(put(row, noteHere ? withNotedBlocks(message, kept) : withDrawnBlocks(message, kept)))
  }
  return out
}
