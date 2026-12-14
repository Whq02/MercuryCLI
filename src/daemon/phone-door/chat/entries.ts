import { createHash } from 'node:crypto'
import { LOCAL_COMMAND_STDERR_TAG, LOCAL_COMMAND_STDOUT_TAG } from '../../../engine/message-shapes/messageTags.js'
import { SYNTHETIC_MODEL } from '../../../engine/message-shapes/factories.js'
import type { AssistantMessage, RefusedToolCall, ReplyMark } from '../../../engine/message-shapes/message.js'
import { NO_RESPONSE_REQUESTED } from '../../../engine/message-shapes/rejectionText.js'
import { EMPTY_USAGE, type NonNullableUsage } from '../../../engine/request-parts/emptyUsage.js'
import {
  commandOutputRow,
  commandOutputTextOf,
  compactionEndedRow,
  itemRowsOf,
  modeRow,
  outcomeRow,
  refusedCallRowsOf,
  shellOutputTextOf,
  stepRow,
  toolResultRowsOf,
  type RowScope,
  type Unstamped,
} from '../../../engine/rows/project.js'
import { errorClassOf, OUTCOME_STATUSES, type CompactionRow, type OutcomeError, type Row } from '../../../engine/rows/vocabulary.js'
import { accumulateUsage, updateUsage } from '../../../models/roads/anthropic/cacheAndUsage.js'
import { refusalAnsweredBy } from '../../../models/roads/toolCallGate.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'
import { UUID_REGEX } from '../../../platform/primitives/uuid.js'
import { stripGroundNote } from '../../../sessions/transcripts/isolationNote.js'
import { cutForModel, PERSISTED_PREVIEW_CHARS, PERSISTED_PREVIEW_HEAD_SHARE, PERSISTED_PREVIEW_LINE_CAP_CHARS } from '../../../platform/text/cutOutput.js'
import { askIdOf } from '../seam.js'
import type { Entry, SentPrompt, Settler, WholeRow } from '../wire/session.ts'
import type { DeviceId } from '../wire/pairing.ts'
import { isInstant } from '../wire/shape.ts'
import type { StoredRecord } from './records.js'

export const LOG_VERSION = '4'

export type Logged = { readonly n: number; readonly at: string; readonly entry: Entry }
type RecordPlace = { readonly record: number; readonly bytes: number }
export type ReplyPlace = RecordPlace & { readonly reply: number }
export type PromptPlace = RecordPlace & { readonly first: boolean }
export type Said = ReplyPlace | PromptPlace
export type Entered = { readonly at: string; readonly entry: Entry; readonly said?: Said }

export type Projection = {
  take(record: StoredRecord): readonly Entered[]
  turn(): string | null
  holdsCall(call: string): boolean
  inputOf(call: string): Record<string, unknown> | undefined
  missingInput(requestId: string): string | undefined
  asking(): boolean
  firstLine(): string | null
}

type Stored = Readonly<Record<string, unknown>>
type Line = { readonly mode: string; readonly words: string | null; readonly spoken: boolean }
type Cursor = { block: number; stepped: boolean }
type OpenTurn = { readonly id: string; readonly since: number; steps: number; usage: NonNullableUsage; stop: string | null; said: string | null; error: OutcomeError | null }
type Block = { readonly type?: unknown; readonly text?: unknown; readonly source?: unknown; readonly media_type?: unknown }
type Draft<R = Row> = R extends Row ? Unstamped<R> : never

const FIRST_INSTANT = new Date(0).toISOString()
const CALLS_KEPT = 512

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function recordOf(value: unknown): Stored | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Stored) : null
}

function wordsOf(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const texts = (content as Block[]).flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []))
  return texts.length === 0 ? null : texts.join('\n')
}

function carriesResults(content: unknown): boolean {
  return Array.isArray(content) && (content as Block[]).some(block => block.type === 'tool_result')
}

function promptContentOf(content: unknown, first: boolean): SentPrompt['content'] | null {
  if (typeof content === 'string') return first ? stripGroundNote(content) : content
  if (!Array.isArray(content)) return null
  const blocks: Exclude<SentPrompt['content'], string> = []
  for (const [at, block] of (content as Block[]).entries()) {
    const text = block.type !== 'text' || typeof block.text !== 'string' ? null : first && at === 0 ? stripGroundNote(block.text) : block.text
    if (text !== null && (text !== '' || block.text === '')) blocks.push({ type: 'text', text })
    const source = block.type === 'image' ? recordOf(block.source) : null
    const type = source === null ? block.media_type : typeof source.data === 'string' ? source.media_type : undefined
    if (block.type === 'image' && typeof type === 'string') blocks.push({ type: 'image', media_type: type, data: '' })
  }
  return blocks.length === 0 ? null : blocks
}

function promptIn(stored: Stored, first: boolean): SentPrompt['content'] | null {
  if (stored.type === 'queue-operation') return promptContentOf(typeof stored.content === 'string' ? stored.content : stored.blocks, first)
  if (stored.type === 'user') return promptContentOf(recordOf(stored.message)?.content, first)
  if (stored.type === 'attachment') return promptContentOf(recordOf(stored.attachment)?.prompt, first)
  return null
}

function lineIn(stored: Stored): string | null {
  if (stored.type === 'queue-operation') return textOf(stored.commandUuid)
  if (stored.type === 'user') return textOf(stored.uuid)
  const held = stored.type === 'attachment' ? recordOf(stored.attachment) : null
  return held?.type === 'queued_command' ? textOf(held.source_uuid) : null
}

export function wordsAloneOf(prompt: SentPrompt): string {
  return typeof prompt.content === 'string' ? prompt.content : prompt.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')
}

export function promptAgain(session: string, record: StoredRecord, said: PromptPlace, sentAt: string): SentPrompt | null {
  const own = lineIn(record.row)
  const content = promptIn(record.row, said.first)
  return own === null || content === null ? null : { type: 'prompt', id: lineIdOf(session, own), content, sent_at: sentAt }
}

export function replyAgain(record: StoredRecord, said: ReplyPlace): string | null {
  const message = recordOf(record.row.message)
  return message === null ? null : (itemRowsOf({ session_id: '' }, '', message.content).flatMap(row => (row.type === 'text' ? [row.text] : []))[said.reply] ?? null)
}

export function lineIdOf(session: string, id: string): string {
  if (UUID_REGEX.test(id)) return id
  const hex = createHash('sha1').update(`${session}\n${id}`).digest('hex')
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`
}

function cut(output: string): string {
  return cutForModel(output, { maxChars: PERSISTED_PREVIEW_CHARS, headShare: PERSISTED_PREVIEW_HEAD_SHARE, maxLineChars: PERSISTED_PREVIEW_LINE_CAP_CHARS, noun: 'output' }).text
}

const BY_PHONE = 'phone:'

function settlerOf(how: unknown, by: unknown): Settler {
  if (how === 'expired') return { kind: 'timeout' }
  if (how !== 'answered') return { kind: 'turn_end' }
  return typeof by === 'string' && by.startsWith(BY_PHONE) && by.length > BY_PHONE.length ? { kind: 'phone', device: by.slice(BY_PHONE.length) as DeviceId } : { kind: 'terminal' }
}

type Call = { readonly tool: string; readonly input: Record<string, unknown> }

export const MISSING_INPUT = 'The input for this call is not on this computer. You can deny it, but cannot allow it from the phone.'

export function createProjection(session: string): Projection {
  const seen = new Set<string>()
  const cursors = new Map<string, Cursor>()
  const lines = new Map<string, Line>()
  const queued = new Map<string, { readonly prompt: SentPrompt; readonly said: PromptPlace }>()
  const awaited = new Set<string>()
  const calls = new Map<string, Call>()
  const asked = new Map<string, string | undefined>()
  const early = new Map<string, Stored[]>()
  let reached: string[] = []
  let taken: string[] = []
  let command: Line | null = null
  let firstLine: string | null = null
  let open: OpenTurn | null = null
  let model: string | null = null
  let turns = 0
  let rows = 0
  let at = FIRST_INSTANT
  let here: RecordPlace = { record: 0, bytes: 0 }
  let replies = 0
  let out: Entered[] = []

  const scope = (): RowScope => (open === null ? { session_id: session } : { session_id: session, turn: turns })

  const log = (entry: Entry, said?: Said): void => {
    out.push(said === undefined ? { at, entry } : { at, entry, said })
  }

  const row = (draft: Draft): void => {
    rows += 1
    if (draft.type === 'tool_call') {
      calls.set(draft.call_id, { tool: draft.tool, input: draft.input })
      if (calls.size > CALLS_KEPT) calls.delete(calls.keys().next().value!)
      reached.push(draft.call_id)
    }
    log({ is: 'row', row: { ...draft, seq: rows, timestamp: at } as WholeRow }, draft.type === 'text' ? { ...here, reply: replies++ } : undefined)
  }

  const instantOr = (value: unknown): string => (isInstant(value) ? value : at)

  const queueOperation = (stored: Stored): void => {
    const own = textOf(stored.commandUuid)
    if (own === null) return
    const id = lineIdOf(session, own)
    switch (stored.operation) {
      case 'enqueue': {
        const mode = typeof stored.mode === 'string' ? stored.mode : 'prompt'
        const spoken = mode === 'prompt' && stored.isMeta !== true
        if (spoken) firstLine ??= id
        const first = id === firstLine
        const content = promptIn(stored, first)
        const words = typeof content === 'string' ? content : null
        lines.set(id, { mode, words, spoken })
        if (!spoken || content === null || seen.has(own) || queued.has(id)) return
        const origin = recordOf(stored.origin)
        const prompt: SentPrompt = {
          type: 'prompt',
          id,
          content,
          sent_at: instantOr(stored.sentAt),
          ...(origin !== null && typeof origin.kind === 'string' ? { origin: { ...origin, kind: origin.kind } } : {}),
        }
        queued.set(id, { prompt, said: { ...here, first } })
        log({ is: 'queued', prompt })
        return
      }
      case 'dequeue':
      case 'remove': {
        const line = lines.get(id)
        lines.delete(id)
        if (line === undefined) return
        command = line
        if (!line.spoken) return
        if (open === null) taken.push(id)
        const held = queued.get(id)
        if (held === undefined) {
          awaited.add(id)
          return
        }
        queued.delete(id)
        seen.add(own)
        log({ is: 'prompt', prompt: held.prompt }, held.said)
        return
      }
      case 'pop':
        lines.delete(id)
        if (queued.delete(id)) log({ is: 'withdrawn', id, why: stored.reason === 'lost' ? 'ended' : 'taken_back' })
        return
      default:
        return
    }
  }

  const turnStart = (stored: Stored): void => {
    const id = textOf(stored.turnId)
    if (id === null || open?.id === id) return
    turns += 1
    open = { id, since: Date.parse(at), steps: 0, usage: EMPTY_USAGE, stop: null, said: null, error: null }
    row({ type: 'turn', state: 'started', turn_id: id, message_ids: taken, ...(model === null ? {} : { model }), session_id: session, turn: turns })
    taken = []
  }

  const turnEnd = (stored: Stored): void => {
    const id = textOf(stored.turnId)
    if (id === null) return
    const turn = open?.id === id ? open : null
    const status = isOneOf(OUTCOME_STATUSES, stored.status) ? stored.status : 'failed'
    const error: OutcomeError | null = turn === null ? null : status === 'failed' ? turn.error : status === 'refused' && turn.said !== null ? { message: turn.said, class: 'command' } : null
    row(
      outcomeRow(
        { session_id: session, turn: Math.max(1, turns) },
        {
          turnId: id,
          status,
          steps: turn?.steps ?? 0,
          wallMs: turn === null ? 0 : Math.max(0, Date.parse(at) - turn.since),
          usage: turn?.usage ?? EMPTY_USAGE,
          models: {},
          denials: [],
          ...(turn === null || turn.stop === null ? {} : { stopReason: turn.stop }),
          ...(error === null ? {} : { error }),
        },
      ),
    )
    if (turn !== null) open = null
  }

  const assistant = (stored: Stored, fresh: boolean): void => {
    const message = recordOf(stored.message)
    if (message === null || stored.isVirtual === true || stored.isSidechain === true) return
    if (stored.isApiErrorMessage === true) {
      const words = wordsOf(message.content)
      if (fresh && open !== null && words !== null) open.error = { message: words, class: errorClassOf(typeof stored.error === 'string' ? stored.error : undefined) }
      return
    }
    if (message.model === SYNTHETIC_MODEL && wordsOf(message.content) === NO_RESPONSE_REQUESTED) return
    const id = textOf(message.id) ?? textOf(stored.uuid)
    if (id === null) return
    let cursor = cursors.get(id)
    if (cursor === undefined) {
      cursor = { block: 0, stepped: false }
      cursors.set(id, cursor)
    }
    if (fresh) {
      for (const item of itemRowsOf(scope(), id, message.content, cursor.block, stored.inReplyTo as readonly ReplyMark[] | undefined)) row(item)
      cursor.block += Array.isArray(message.content) ? message.content.length : 1
      const refused = ((stored.refusedToolCalls as readonly RefusedToolCall[] | undefined) ?? []).filter(refusal => !refusalAnsweredBy(refusal, [stored as unknown as AssistantMessage]))
      for (const call of refusedCallRowsOf(scope(), id, refused, cursor.block)) row(call)
      cursor.block += refused.length
    }
    if (cursor.stepped || message.stop_reason === null || message.stop_reason === undefined) return
    cursor.stepped = true
    const usage = updateUsage(EMPTY_USAGE, recordOf(message.usage) as Parameters<typeof updateUsage>[1])
    row(stepRow(scope(), { messageId: id, model: typeof message.model === 'string' ? message.model : '', stopReason: String(message.stop_reason), usage }))
    if (open === null) return
    open.steps += 1
    open.stop = String(message.stop_reason)
    open.usage = accumulateUsage(open.usage, usage)
  }

  const commandOutput = (words: string): void => {
    const shell = command?.mode === 'bash' ? shellOutputTextOf(words) : null
    if (shell !== null) {
      row(commandOutputRow(scope(), shell, command?.words ?? undefined))
      return
    }
    if (!words.includes(LOCAL_COMMAND_STDOUT_TAG) && !words.includes(LOCAL_COMMAND_STDERR_TAG)) return
    row(commandOutputRow(scope(), commandOutputTextOf(words), command?.words?.split(/\s+/)[0]))
  }

  const user = (stored: Stored, fresh: boolean): void => {
    const message = recordOf(stored.message)
    if (!fresh || message === null || stored.isSidechain === true) return
    const own = textOf(stored.uuid)
    const id = own === null ? null : lineIdOf(session, own)
    if (id !== null && awaited.delete(id)) {
      const first = id === firstLine
      const content = promptIn(stored, first)
      if (content !== null) {
        log({ is: 'prompt', prompt: { type: 'prompt', id, content, sent_at: instantOr(stored.timestamp) } }, { ...here, first })
        return
      }
    }
    if (carriesResults(message.content)) {
      for (const result of toolResultRowsOf(scope(), message.content)) row({ ...result, output: cut(result.output) })
      return
    }
    const words = wordsOf(message.content)
    if (words === null || stored.isCompactSummary === true) return
    if (open !== null && stored.isMeta !== true) open.said = words
    commandOutput(words)
  }

  const attachment = (stored: Stored, fresh: boolean): void => {
    const held = recordOf(stored.attachment)
    const own = held?.type === 'queued_command' ? textOf(held.source_uuid) : null
    if (!fresh || held === null || own === null) return
    const id = lineIdOf(session, own)
    const first = id === firstLine
    const content = promptIn(stored, first)
    if (content !== null && awaited.delete(id)) log({ is: 'prompt', prompt: { type: 'prompt', id, content, sent_at: instantOr(held.sentAt) } }, { ...here, first })
  }

  const ask = (stored: Stored, childCall?: StoredRecord['childCall']): void => {
    const requestId = textOf(stored.requestId)
    const callId = textOf(stored.callId)
    if (requestId === null || callId === null) return
    if (stored.step === 'left') {
      if (asked.delete(requestId)) log({ is: 'settled', ask: askIdOf(requestId), by: settlerOf(stored.how, stored.by), answer: stored.allow === true ? { outcome: 'allow' } : { outcome: 'deny' } })
      else early.get(callId)?.push(stored)
      return
    }
    if (stored.step !== 'raised') return
    const call = childCall ?? calls.get(callId)
    if (call === undefined) {
      early.set(callId, [...(early.get(callId) ?? []), stored])
      if (early.size > CALLS_KEPT) early.delete(early.keys().next().value!)
      return
    }
    const input = call.input ?? undefined
    asked.set(requestId, input === undefined ? call.tool : undefined)
    const expires = stored.expires
    log({
      is: 'ask',
      id: askIdOf(requestId),
      expires: isInstant(expires) ? expires : null,
      request: {
        kind: 'tool', tool_use_id: callId, tool_name: call.tool, input: input ?? {},
        ...(childCall === undefined ? {} : { agent_id: childCall.agentId }),
        ...(input === undefined ? { description: MISSING_INPUT } : {}),
      },
    })
  }

  const system = (stored: Stored, fresh: boolean): void => {
    if (!fresh) return
    if (stored.subtype === 'compact_boundary') {
      const meta = recordOf(stored.compactMetadata)
      const trigger: CompactionRow['trigger'] = meta?.trigger === 'auto' || meta?.trigger === 'overflow' ? meta.trigger : 'manual'
      row(compactionEndedRow(scope(), { trigger, ...(typeof meta?.preTokens === 'number' ? { tokensBefore: meta.preTokens } : {}) }))
      return
    }
    if (stored.subtype === 'local_command' && typeof stored.content === 'string') commandOutput(stored.content)
  }

  return {
    take(record) {
      out = []
      reached = []
      here = { record: record.start, bytes: record.bytes }
      replies = 0
      if (isInstant(record.at)) at = record.at
      const stored = record.row
      const uuid = textOf(stored.uuid)
      const fresh = uuid === null || !seen.has(uuid)
      if (uuid !== null) seen.add(uuid)
      switch (stored.type) {
        case 'queue-operation':
          queueOperation(stored)
          break
        case 'turn-start':
          turnStart(stored)
          break
        case 'turn-end':
          turnEnd(stored)
          break
        case 'assistant':
          assistant(stored, fresh)
          break
        case 'user':
          user(stored, fresh)
          break
        case 'attachment':
          attachment(stored, fresh)
          break
        case 'system':
          system(stored, fresh)
          break
        case 'mode':
          if (typeof stored.mode === 'string') row(modeRow(scope(), stored.mode))
          break
        case 'ask':
          ask(stored, record.childCall)
          break
        case 'model':
          if (typeof stored.model === 'string') model = stored.model
          break
        default:
          break
      }
      for (const call of reached) {
        const waiting = early.get(call)
        early.delete(call)
        for (const held of waiting ?? []) ask(held)
      }
      return out
    },
    turn: () => open?.id ?? null,
    holdsCall: call => calls.has(call),
    inputOf: call => calls.get(call)?.input ?? undefined,
    missingInput: requestId => asked.get(requestId),
    asking: () => asked.size > 0,
    firstLine: () => firstLine,
  }
}
