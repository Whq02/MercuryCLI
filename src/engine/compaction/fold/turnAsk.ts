import type { Message, UserMessage } from '../../message-shapes/message.js'
import type { ContentBlockParam } from '../../message-shapes/wire.js'
import { isNotificationLaneRow } from '../../message-shapes/noticeRows.js'
import { wrapInSystemReminder } from '../../message-shapes/text.js'
import { isTurnCutText } from '../../message-shapes/turnCut.js'
import { operatorTextOf } from '../../compaction-window/operatorMessages.js'
import { createUserMessage } from '../../messages/messages.js'
import { isReplyRow, isTurnBoundary } from '../../../screen/cockpit/turnReceipt.js'

const TURN_ASK_NOTE = `The operator's message that opened the turn in flight follows, word for word.`

export type TurnAsk = { opener: UserMessage; row: UserMessage }

function carriedBlocks(row: Message): ContentBlockParam[] | null {
  if (row.type !== 'user' || row.isMeta !== true || !Array.isArray(row.message.content)) return null
  const [note, ...blocks] = row.message.content
  return note?.type === 'text' && note.text === wrapInSystemReminder(TURN_ASK_NOTE) ? blocks : null
}

function opensAnotherTurn(row: Message): boolean {
  if (row.type === 'attachment') return isNotificationLaneRow(row)
  if (row.type !== 'user') return false
  return (row.origin !== undefined && row.origin.kind !== 'human') || isTurnBoundary(row)
}

export function turnAskInFlight(messages: readonly Message[]): TurnAsk | null {
  const at = messages.findLastIndex(row => carriedBlocks(row) !== null || operatorTextOf(row) !== null)
  const opener = messages[at]
  if (opener === undefined || opener.type !== 'user') return null
  const carried = carriedBlocks(opener)
  if (carried === null && isTurnCutText(operatorTextOf(opener) ?? '')) return null
  let closed = false
  for (const row of messages.slice(at + 1)) {
    if (row.type === 'assistant') closed = row.isApiErrorMessage === true || isReplyRow(row, true)
    else if (closed && opensAnotherTurn(row)) return null
  }
  if (closed) return null
  const content = opener.message.content
  const blocks = carried ?? (typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content)
  return { opener, row: createUserMessage({ content: [{ type: 'text', text: wrapInSystemReminder(TURN_ASK_NOTE) }, ...blocks], isMeta: true }) }
}

export function turnAskRows(ask: TurnAsk | null | undefined, keep: readonly Message[]): UserMessage[] {
  return ask === null || ask === undefined || keep.some(row => row.uuid === ask.opener.uuid) ? [] : [ask.row]
}
