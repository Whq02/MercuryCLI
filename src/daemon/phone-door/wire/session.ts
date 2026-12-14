import type { ParamsOf, PartialRowType, PromptRow, ResultOf, Row } from 'mercury-cli-sdk'
import type { ChatId } from './directory.ts'
import type { DeviceId } from './pairing.ts'
import {
  count,
  flag,
  foreign,
  id,
  type Id,
  type Infer,
  instant,
  isInstant,
  isUuid,
  maybe,
  oneOf,
  orNull,
  text,
  variants,
} from './shape.ts'

export type AskId = Id<'ask'>

export type PartialRow = Extract<Row, { type: PartialRowType }>
export type WholeRow = Exclude<Row, PartialRow>
export type SentPrompt = PromptRow & { id: string; sent_at: string }
export type PermissionAsk = ParamsOf<'permission/request'>
export type PermissionAnswer = ResultOf<'permission/request'>

const PARTIAL_TYPES: Record<PartialRowType, true> = {
  block_start: true,
  text_delta: true,
  reasoning_delta: true,
  tool_input_delta: true,
  retracted: true,
}

function enveloped(value: Record<string, unknown>): boolean {
  return (
    typeof value.type === 'string' &&
    typeof value.seq === 'number' &&
    typeof value.session_id === 'string' &&
    typeof value.timestamp === 'string'
  )
}

function partial(value: Record<string, unknown>): boolean {
  return typeof value.type === 'string' && Object.hasOwn(PARTIAL_TYPES, value.type)
}

export const wholeRow = foreign<WholeRow>(
  'a session row with a type, a seq, a session_id and a timestamp',
  (value) => enveloped(value) && !partial(value),
)

export const partialRow = foreign<PartialRow>(
  'a partial row with a type, a seq, a session_id and a timestamp',
  (value) => enveloped(value) && partial(value),
)

export const sentPrompt = foreign<SentPrompt>(
  'a prompt row with a UUID for its id, its content and the time it was sent',
  (value) =>
    value.type === 'prompt' &&
    isUuid(value.id) &&
    isInstant(value.sent_at) &&
    (typeof value.content === 'string' || Array.isArray(value.content)),
)

export const permissionAsk = foreign<PermissionAsk>(
  'a permission request with a tool name, a tool use id and an input',
  (value) =>
    value.kind === 'tool' &&
    typeof value.tool_use_id === 'string' &&
    typeof value.tool_name === 'string' &&
    typeof value.input === 'object' &&
    value.input !== null,
)

export const permissionAnswer = foreign<PermissionAnswer>(
  'a permission answer whose outcome is allow or deny',
  (value) => value.outcome === 'allow' || value.outcome === 'deny',
)

const settler = variants('kind', {
  phone: { device: id<DeviceId>() },
  terminal: {},
  timeout: {},
  turn_end: {},
})

export const entry = variants('is', {
  row: { row: wholeRow },
  queued: { prompt: sentPrompt },
  prompt: { prompt: sentPrompt },
  withdrawn: { id: text, why: oneOf(['taken_back', 'ended']) },
  ask: { id: id<AskId>(), expires: orNull(instant), request: permissionAsk },
  settled: { ask: id<AskId>(), by: settler, answer: permissionAnswer },
})

export const receipt = variants('to', {
  start: { chat: id<ChatId>() },
  say: {
    result: foreign<ResultOf<'queue/add'>>(
      'the answer to queue/add',
      (value) => typeof value.accepted === 'boolean',
    ),
  },
  withdraw: {
    result: foreign<ResultOf<'queue/withdraw'>>(
      'the answer to queue/withdraw',
      (value) => typeof value.withdrawn === 'boolean',
    ),
  },
  interrupt: {
    result: foreign<ResultOf<'turn/interrupt'>>(
      'the answer to turn/interrupt',
      (value) => typeof value.interrupted === 'boolean',
    ),
  },
  answer: { taken: flag },
  archive: { chat: id<ChatId>() },
  set_mute: { chat: id<ChatId>(), muted: flag },
  set_model: {
    result: foreign<ResultOf<'session/set_model'>>(
      'the answer to session/set_model',
      (value) => typeof value.model === 'string' && (value.at === 'now' || value.at === 'turn_end'),
    ),
  },
  transcribed: { text },
  not_switched: { words: text },
  not_delivered: {
    words: text,
    why: maybe(oneOf(['too_many', 'too_large', 'unsupported', 'unreadable'])),
    image: maybe(count),
  },
  not_answered: { words: text },
  not_transcribed: {
    why: oneOf(['too_large', 'unsupported', 'no_voice', 'busy', 'cancelled', 'failed']),
    words: text,
  },
  refused: { why: oneOf(['no_such_chat', 'no_such_folder', 'ended']) },
})

export function wordsOf(prompt: SentPrompt): string {
  if (typeof prompt.content === 'string') return prompt.content
  return prompt.content.map((block) => (block.type === 'text' ? block.text : '[image]')).join(' ')
}

export type Entry = Infer<typeof entry>
export type Receipt = Infer<typeof receipt>
export type Settler = Infer<typeof settler>
