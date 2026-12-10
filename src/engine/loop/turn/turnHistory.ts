import type { Tools } from '../../../tools/kit/tool.js'
import type { AssistantMessage, AttachmentMessage, Message, UserMessage } from '../../message-shapes/message.js'
import { normalizeMessagesForAPI } from '../../messages/messages.js'
import type { RunEvent } from '../events.js'
import type { EventMint } from './turnState.js'

declare const RECORDED_ROW_BRAND: unique symbol

export type RecordedHistoryRow<M extends Message = Message> = M & { readonly [RECORDED_ROW_BRAND]: true }

export type TurnHistoryRow = UserMessage | AttachmentMessage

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
  emit: EventMint,
): Generator<RunEvent, void> {
  for (const row of rows) {
    yield* appendTurnHistoryRow(target, row, emit)
  }
}

export function* emitStopHookRow(
  target: RecordedHistoryRow<UserMessage | AttachmentMessage>[],
  row: Message,
  emit: EventMint,
): Generator<RunEvent, void> {
  if (isTurnHistoryRow(row)) {
    yield* appendTurnHistoryRow(target, row, emit)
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
