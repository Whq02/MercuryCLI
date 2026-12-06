import type { UUID } from 'node:crypto'
import type { FoldMetadata, Message } from '../../message-shapes/message.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { stripThinkingFromIndex } from '../../messages/apiFilters.js'
import { computeVerbatimRecentTail, isMercuryFoldKeepTailEnabled } from '../verbatimTail.js'
import type { FitsUnder } from './foldSummary.js'

export type TailSelector = (opts?: Omit<Parameters<typeof computeVerbatimRecentTail>[1], 'tokenBudget' | 'density' | 'turnAsk'>) => ReturnType<typeof computeVerbatimRecentTail>

interface TailNeeds {
  selectTail: TailSelector
  fitsUnder: FitsUnder
  prose: string
  memoryText: string
  landing: number | undefined
  ceiling: number | undefined
  wall: number | undefined
}

export function chooseFoldTail({ selectTail, fitsUnder, prose, memoryText, landing, ceiling, wall }: TailNeeds): { messagesToKeep: Message[] | undefined; tailPrecedingUuid: UUID | undefined; recentRounds: FoldMetadata['recentRounds']; foldTarget: number | undefined } {
  let messagesToKeep: Message[] | undefined
  let tailPrecedingUuid: UUID | undefined
  let recentRounds: FoldMetadata['recentRounds']
  let foldTarget: number | undefined
  if (isMercuryFoldKeepTailEnabled()) {
    const fits = (limit: number | undefined, resultsFolded = false) => fitsUnder(limit, resultsFolded, prose, memoryText)
    const probes: Array<[limit: number | undefined, resultsFolded: boolean, target: number | undefined]> = [
      [landing, false, undefined],
      [ceiling, false, undefined],
      [landing, true, landing],
      [ceiling, true, ceiling],
      ...(wall !== undefined ? ([[wall, false, undefined], [wall, true, wall]] as Array<[number, boolean, number | undefined]>) : []),
    ]
    let tail: ReturnType<typeof computeVerbatimRecentTail> = null
    for (const [at, [limit, resultsFolded, target]] of probes.entries()) {
      try {
        tail = selectTail({ fits: fits(limit, resultsFolded) })
        foldTarget = target
        break
      } catch (error) {
        if (landing === undefined || at === probes.length - 1) throw error
      }
    }
    if (tail !== null && tail.keep.length > 0) {
      messagesToKeep = stripThinkingFromIndex(tail.keep, 0)
      tailPrecedingUuid = tail.precedingUuid
      recentRounds = { budget: tail.tokenBudget, kept: tail.roundsKept, tokens: tail.estimatedTokens, reason: tail.reason }
      logForDebugging(`compact: verbatim tail keeps ${tail.roundsKept} rounds (${tail.keep.length} messages)`)
    }
  }
  return { messagesToKeep, tailPrecedingUuid, recentRounds, foldTarget }
}
