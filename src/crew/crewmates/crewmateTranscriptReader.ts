
import { existsSync } from 'node:fs'
import { historyHead, historyRange } from '../../sessions/transcripts/historyParts.js'
import path from 'node:path'

import { decodeTranscriptBuffer } from '../../sessions/fabric/transcriptDecode.js'
import { startsWithApiErrorPrefix } from '../../engine/requests/apiErrorPrefix.js'
import type { ApiUsage } from '../../engine/message-shapes/wire.js'
import { turnCutOfText, turnCutResultText } from '../../engine/message-shapes/turnCut.js'
import { getTokenCountFromUsage } from '../../engine/context-window/tokenUsage.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../tools/kit/names/structuredOutput.js'
import { isCrewmateOutcome } from '../../tools/structured-output/crewmateOutcome.js'
import { isRepairText, ownWordsOn, yieldAnswerOf } from '../../tools/crewmate/structuredResult.js'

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

function answersAYield(response: ResponseView | null, results: readonly unknown[], accepted: boolean): boolean {
  return results.some(b => {
    const block = b && typeof b === 'object' ? (b as Record<string, unknown>) : undefined
    if (block === undefined || block.type !== 'tool_result' || (accepted && block.is_error === true)) return false
    return response !== null && response.calls.some(call => call.name === STRUCTURED_OUTPUT_TOOL_NAME && call.id !== undefined && call.id === block.tool_use_id)
  })
}

function yieldWordsOf(response: ResponseView | null, results: readonly unknown[], repairing: boolean): string | null {
  const call = response !== null && response.calls.length === 1 ? response.calls[0] : undefined
  if (response === null || call === undefined || !answersAYield(response, results, true)) return null
  const words = yieldAnswerOf({ texts: response.texts, own: response.own, summary: isCrewmateOutcome(call.input) ? call.input.summary.trim() : '' }).join('\n')
  return words !== '' || repairing ? words : null
}

type RawEntry = {
  type?: unknown
  timestamp?: unknown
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
  let finalText: string | undefined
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
  let repairing = false
  let response: ResponseView | null = null

  for (const e of entries) {
    const msg = e.message
    const content = msg?.content
    if (e.type === 'user') {
      end = OPEN_END
      const asked = typeof content === 'string' ? [content] : Array.isArray(content) ? content.flatMap(b => (b && typeof b === 'object' && (b as Record<string, unknown>).type === 'text' ? [String((b as Record<string, unknown>).text ?? '')] : [])) : []
      if (asked.some(isRepairText)) repairing = true
      else if (asked.some(text => text.trim() !== '')) repairing = false
      const yielded = Array.isArray(content) ? yieldWordsOf(response, content, repairing) : null
      const closesRepair = repairing && Array.isArray(content) && answersAYield(response, content, false)
      response = null
      const cutOf = (text: string): void => {
        const cut = turnCutOfText(text)
        if (cut === null) return
        end = cut.kind === 'operator' ? STOPPED_END : { kind: 'cut', words: turnCutResultText(cut).replace(/^Cut off/, 'cut off') }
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
      if (yielded !== null && end === OPEN_END) {
        end = COMPLETED_END
        if (!repairing && yielded !== '') finalText = yielded
      }
      if (closesRepair) repairing = false
      continue
    }
    if (e.type === 'attachment' && e.attachment?.type === 'queued_command') {
      end = OPEN_END
      repairing = false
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
          if (!apiError && !repairing) finalText = t
        }
      }
    }
    if (apiError) end = FAILED_END
    else if (opensCall) end = OPEN_END
    else if (spoke) end = COMPLETED_END
  }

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
