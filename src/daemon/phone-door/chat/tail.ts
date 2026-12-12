import type { SessionTailV1 } from '../../../engine/connector/seatProjections.js'
import type { PartialRow } from '../wire/session.ts'

export type LiveText = {
  readonly message: string
  readonly block: number
  readonly text: string
  readonly at: string
  readonly phase: 'commentary' | 'final_answer' | null
}

export type Told = { readonly message: string; readonly block: number; readonly sent: number }

export type LivePartial = { readonly offset: number; readonly row: PartialRow }

export function liveTextOf(tail: SessionTailV1 | null): LiveText | null {
  if (tail === null || tail.text === null || tail.messageId === undefined || tail.textBlock === undefined) return null
  return {
    message: tail.messageId,
    block: tail.textBlock,
    text: tail.text.slice(tail.textBlockAt ?? 0),
    at: new Date(tail.atMs).toISOString(),
    phase: tail.phase ?? null,
  }
}

export function partialsOf(
  session: string,
  told: Told | null,
  live: LiveText | null,
  seq: () => number,
): { readonly partials: readonly LivePartial[]; readonly told: Told | null } {
  if (live === null) return { partials: [], told: null }
  const partials: LivePartial[] = []
  const stamp = { session_id: session, timestamp: live.at, message_id: live.message, block: live.block }
  let sent = told !== null && told.message === live.message && told.block === live.block && told.sent <= live.text.length ? told.sent : -1
  if (sent < 0) {
    partials.push({ offset: 0, row: { type: 'block_start', seq: seq(), ...stamp, of: 'text', ...(live.phase === null ? {} : { phase: live.phase }) } })
    sent = 0
  }
  if (live.text.length > sent) {
    partials.push({ offset: sent, row: { type: 'text_delta', seq: seq(), ...stamp, text: live.text.slice(sent) } })
    sent = live.text.length
  }
  return { partials, told: { message: live.message, block: live.block, sent } }
}

export function retractionOf(session: string, told: Told | null, tail: SessionTailV1 | null, seq: () => number): LivePartial | null {
  if (told === null || tail === null || tail.withdrawn !== told.message) return null
  return { offset: 0, row: { type: 'retracted', seq: seq(), session_id: session, timestamp: new Date(tail.atMs).toISOString(), message_id: told.message } }
}
