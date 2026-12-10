type FlowItem = 1 | 2 | 3 | 4
export type FlowAsk = { item: FlowItem; subject: string; why: string }

export function flowAskSentence(ask: FlowAsk): string {
  return `Flow asks before ${ask.subject}: ${ask.why}.`
}
