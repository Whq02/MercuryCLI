import type { Tools } from '../../../tools/kit/tool.js'
import type { AssistantMessage, AttachmentMessage, Message, UserMessage } from '../../message-shapes/message.js'
import { normalizeMessagesForAPI } from '../../messages/messages.js'
import type { RunEvent } from '../events.js'
import type { EventMint } from './turnState.js'

declare const RECORDED_ROW_BRAND: unique symbol

export type RecordedHistoryRow<M extends Message = Message> = M & { readonly [RECORDED_ROW_BRAND]: true }

export type TurnHistoryRow = UserMessage | AttachmentMessage

export const TURN_HISTORY_ROW_KINDS = [
  'stop_hook',
  'reasoning_only_recovery',
  'max_output_tokens_recovery',
  'stream_fault_recovery',
  'empty_reply_retry',
  'tool_call_refusal_recovery',
  'tool_call_refusal_inline',
  'chant_recovery',
  'announced_step_nudge',
  'checkpoint_settle_guard',
  'queued_message',
  'drained_queued_command',
  'rewind_record',
  'max_turns_closing',
  'digest_hook_attachment',
  'digest_hook_context',
  'dead_thinking',
  'dropped_thinking',
  'bound_prefix',
  'images_left_out',
  'tool_attachment',
] as const

export type TurnHistoryRowKind = (typeof TURN_HISTORY_ROW_KINDS)[number]

function markRecorded<M extends Message>(row: M): RecordedHistoryRow<M> {
  return row as RecordedHistoryRow<M>
}

export function recordedHistoryFromSeed(rows: readonly Message[]): RecordedHistoryRow[] {
  return rows.map(row => markRecorded(row))
}

export function recordedAssistantReply(message: AssistantMessage): RecordedHistoryRow<AssistantMessage> {
  return markRecorded(message)
}

export function isTurnHistoryRow(message: Message): message is TurnHistoryRow {
  return message.type === 'user' || message.type === 'attachment'
}

export function* appendTurnHistoryRow<T extends Message, M extends TurnHistoryRow & T>(
  target: RecordedHistoryRow<T>[],
  row: M,
  _kind: TurnHistoryRowKind,
  emit: EventMint,
): Generator<RunEvent, RecordedHistoryRow<M>> {
  const recorded = markRecorded(row)
  target.push(recorded)
  if (row.type === 'attachment') {
    yield emit({ kind: 'attachment', message: row })
  } else {
    yield emit({ kind: 'hook_message', message: row })
  }
  return recorded
}

export function* appendTurnHistoryRows<T extends Message, M extends TurnHistoryRow & T>(
  target: RecordedHistoryRow<T>[],
  rows: readonly M[],
  kind: TurnHistoryRowKind,
  emit: EventMint,
): Generator<RunEvent, void> {
  for (const row of rows) {
    yield* appendTurnHistoryRow(target, row, kind, emit)
  }
}

export function* emitStopHookRow(
  target: RecordedHistoryRow<UserMessage | AttachmentMessage>[],
  row: Message,
  emit: EventMint,
): Generator<RunEvent, void> {
  if (isTurnHistoryRow(row)) {
    yield* appendTurnHistoryRow(target, row, 'stop_hook', emit)
    return
  }
  yield emit({ kind: 'hook_message', message: row })
}

export function* appendSettledToolResults(
  target: RecordedHistoryRow<UserMessage | AttachmentMessage>[],
  message: Message,
  tools: Tools,
  event: RunEvent,
): Generator<RunEvent, void> {
  yield event
  for (const row of normalizeMessagesForAPI([message], tools)) {
    if (row.type === 'user') target.push(markRecorded(row))
  }
}
