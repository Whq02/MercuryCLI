import type { AttachmentMessage, Message, UserMessage } from '../../message-shapes/message.js'
import type { RunEvent } from '../events.js'
import type { EventMint } from './turnState.js'

export type TurnHistoryRow = UserMessage | AttachmentMessage

export function isTurnHistoryRow(message: Message): message is TurnHistoryRow {
  return message.type === 'user' || message.type === 'attachment'
}

export function* appendTurnHistoryRow<T extends Message, M extends TurnHistoryRow & T>(
  target: T[],
  row: M,
  emit: EventMint,
): Generator<RunEvent, M> {
  target.push(row)
  if (row.type === 'attachment') {
    yield emit({ kind: 'attachment', message: row })
  } else {
    yield emit({ kind: 'hook_message', message: row })
  }
  return row
}

export function* appendTurnHistoryRows<T extends Message, M extends TurnHistoryRow & T>(
  target: T[],
  rows: readonly M[],
  emit: EventMint,
): Generator<RunEvent, void> {
  for (const row of rows) {
    yield* appendTurnHistoryRow(target, row, emit)
  }
}

export function* emitStopHookRow(
  target: Message[],
  row: Message,
  emit: EventMint,
): Generator<RunEvent, void> {
  if (isTurnHistoryRow(row)) {
    yield* appendTurnHistoryRow(target, row, emit)
    return
  }
  yield emit({ kind: 'hook_message', message: row })
}
