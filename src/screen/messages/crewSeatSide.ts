import type { BoardSeat } from '../../crew/board/contracts.js'
import { parkedWords } from '../../crew/board/chat.js'
import { boardWaitWords } from '../../crew/board/waits.js'
import { crewPhaseWords, crewTimeWords, crewTokensLabel, type CrewmateFacts } from '../../engine/connector/crewFacts.js'
import { formatTokens } from '../../platform/text/format.js'
import { truncateToWidth } from '../../platform/text/truncate.js'
import { stringWidth } from '../renderer/stringWidth.js'

export const SEAT_SIDE_JOIN = ' · '
export const SEAT_PLATE_COLUMNS = 24
const SEAT_SIDE_FLOOR = 12
const SEAT_STARTING_WORDS = 'initialising…'

type SeatSide = { counts: string[]; words: string; after: string[] }

export function seatSideOf(facts: CrewmateFacts, seat: BoardSeat | undefined, nowMs: number): SeatSide {
  if (facts.running) {
    const tokens = facts.tokens
    const counts = [
      crewTokensLabel(facts),
      tokens !== null && tokens.input !== null && tokens.output !== null ? `${formatTokens(tokens.input)} in${SEAT_SIDE_JOIN}${formatTokens(tokens.output)} out` : null,
      tokens !== null && (tokens.cached ?? 0) > 0 ? `${formatTokens(tokens.cached ?? 0)} cached` : null,
    ].filter((part): part is string => part !== null)
    return { counts, words: crewPhaseWords(facts, nowMs) ?? (counts.length === 0 ? SEAT_STARTING_WORDS : ''), after: [] }
  }
  if (facts.state === 'landed' && seat?.state === 'parked' && seat.wait !== undefined) return { counts: [], words: parkedWords(boardWaitWords(seat.wait.predicate)), after: [] }
  const context = crewTokensLabel(facts)
  return { counts: [], words: crewTimeWords(facts, nowMs), after: context === null ? [] : [context] }
}

export function fitSeatSide(side: SeatSide, room: number): string | null {
  const joined = (counts: readonly string[], after: readonly string[]): string => [...counts, side.words, ...after].filter(part => part !== '').join(SEAT_SIDE_JOIN)
  const fullest = [
    ...side.after.map((_, dropped) => joined(side.counts, side.after.slice(0, side.after.length - dropped))),
    ...Array.from({ length: side.counts.length + 1 }, (_, dropped) => joined(side.counts.slice(0, side.counts.length - dropped), [])),
  ].filter(candidate => candidate !== '')
  const fits = fullest.find(candidate => stringWidth(candidate) <= room)
  if (fits !== undefined) return fits
  const barest = fullest.at(-1)
  return barest === undefined || room < SEAT_SIDE_FLOOR ? null : truncateToWidth(barest, room)
}
