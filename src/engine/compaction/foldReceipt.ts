import type { FoldMetadata } from '../message-shapes/message.js'
import { formatTokens } from '../../platform/text/format.js'

export type FoldReceipt = {
  trigger: FoldMetadata['trigger']
  before: number | null
  after: { tokens: number; source: 'estimate' } | null
  landing: { tokens: number; source: 'provider' } | null
  rounds: { kept: number; requested: number | null; budget: number | null; tokens: number; reason: string; folded: number; turnAsk: boolean } | null
  proseSkipped: boolean
  memory: { state: 'committed' | 'pending' | 'failed'; id: string | null; reason: string | null } | null
  prunedBodies: 0 | null
}

const ROUND_REASONS: Readonly<Record<string, string>> = {
  'requested-rounds-fit': 'all requested',
  'available-rounds': 'all there were',
  'request-budget': 'the request budget',
  'no-room': 'no room left for a turn',
  'no-complete-tail': 'no complete round',
  disabled: 'tail disabled',
}

export function foldReceipt(meta: FoldMetadata, landing?: { input: number } | null): FoldReceipt {
  const typed = meta.ledger !== undefined || meta.recentRounds !== undefined || meta.memory !== undefined
  return {
    trigger: meta.trigger,
    before: typeof meta.preTokens === 'number' && meta.preTokens > 0 ? meta.preTokens : null,
    after: typeof meta.postTokens === 'number' && meta.postTokens >= 0 ? { tokens: meta.postTokens, source: 'estimate' } : null,
    landing: landing && landing.input > 0 ? { tokens: landing.input, source: 'provider' } : null,
    rounds: meta.recentRounds ? { kept: meta.recentRounds.kept, requested: meta.recentRounds.requested ?? null, budget: meta.recentRounds.budget ?? null, tokens: meta.recentRounds.tokens, reason: meta.recentRounds.reason, folded: meta.recentRounds.folded ?? 0, turnAsk: meta.recentRounds.turnAsk === true } : null,
    proseSkipped: meta.proseSkipped === true,
    memory: meta.memory
      ? meta.memory.state === 'committed'
        ? { state: 'committed', id: meta.memory.pointer.id, reason: null }
        : { state: meta.memory.state, id: null, reason: meta.memory.reason }
      : null,
    prunedBodies: typed ? 0 : null,
  }
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

function roundWords({ kept, requested, budget, tokens, reason, folded, turnAsk }: NonNullable<FoldReceipt['rounds']>): string {
  const why =
    budget !== null && reason === 'tail-budget' ? `${formatTokens(tokens)} of ${formatTokens(budget)} tokens`
    : budget !== null && reason === 'over-budget' ? `${formatTokens(tokens)} tokens, over the ${formatTokens(budget)} tail`
    : ROUND_REASONS[reason] ?? reason
  if (kept === 0) return turnAsk ? `the turn's opening message kept whole, no recent rounds (${why})` : `no recent rounds kept whole (${why})`
  const whole = folded > 0 ? `kept, ${plural(folded, 'large result')} folded into the summary` : 'kept whole'
  if (requested === null) return `last ${plural(kept, 'round')}${turnAsk ? ` and the turn's opening message` : ''} ${whole} (${why})`
  if (kept < requested) return `last ${kept} of ${requested} rounds ${whole} (${why})`
  return `last ${plural(kept, 'round')} ${whole}${reason === 'no-room' ? ` (${why})` : ''}`
}

export function foldReceiptWords(receipt: FoldReceipt): string[] {
  const words: string[] = []
  if (receipt.rounds) words.push(roundWords(receipt.rounds))
  if (receipt.proseSkipped) words.push('no summary taken')
  if (receipt.memory) {
    words.push(receipt.memory.state === 'committed' ? `1 fact moved to memory [${receipt.memory.id}]` : `nothing moved to memory (${receipt.memory.reason})`)
  }
  if (receipt.prunedBodies === 0) words.push('nothing pruned')
  if (receipt.before !== null) {
    const after = receipt.landing ?? receipt.after
    words.push(after === null ? `folded ${formatTokens(receipt.before)} tokens of history` : `${formatTokens(receipt.before)} → ${formatTokens(after.tokens)} tokens (${after.source})`)
  }
  return words
}
