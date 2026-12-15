
export interface SeatWaitFacts {
  width: number
  holders: readonly string[]
}

export const CHAT_HOLDER = 'the chat'

function seatWaitParts(facts: SeatWaitFacts): { gate: string; holders: string } {
  const held = `${Math.min(facts.holders.length, facts.width)} of ${facts.width} held`
  return { gate: `waiting for a seat — ${held}`, holders: facts.holders.join(', ') }
}

export function seatWaitWords(facts: SeatWaitFacts): string {
  const { gate, holders } = seatWaitParts(facts)
  return holders === '' ? gate : `${gate} (${holders})`
}

export function splitWaitSentence(sentence: string): { gate: string; holders: string } {
  if (!sentence.endsWith(')') || /[\n\r\u2028\u2029]/.test(sentence)) return { gate: sentence, holders: '' }
  let at = sentence.lastIndexOf('held (', sentence.length - 7)
  while (at > 0 && /\w/.test(sentence[at - 1]!)) at = sentence.lastIndexOf('held (', at - 1)
  return at < 0 ? { gate: sentence, holders: '' } : { gate: sentence.slice(0, at + 4), holders: sentence.slice(at + 6, -1) }
}
