import { sleep } from '../../../platform/async/sleep.js'
import { errorMessage } from '../../../platform/errors/errors.js'
import { stripTerminalControls } from './transport.js'

export const VAST_DEFAULT_MAX_NETWORK_USD = 1
export const VAST_NETWORK_POLL_MS = 15_000
export const VAST_NETWORK_BLIND_MS = 300_000
export const VAST_NETWORK_WARN_MISSES = 3

export type VastNetworkCharges = {
  readonly inUsd: number
  readonly outUsd: number
  readonly totalUsd: number
}

export class NetworkLimitError extends Error {
  constructor(
    readonly kind: 'limit' | 'blind',
    message: string,
    readonly charges?: VastNetworkCharges,
  ) {
    super(message)
    this.name = 'NetworkLimitError'
  }
}

export function chargeMoney(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  if (rounded > 0 && rounded < 0.01) return '$' + rounded.toFixed(3)
  return Number(rounded.toFixed(2)) === rounded ? '$' + rounded.toFixed(2) : '$' + rounded.toFixed(3)
}

export function vastNetworkLimitWords(target: string, charges: VastNetworkCharges, limitUsd: number): string {
  return `${target} · network charges reached ${chargeMoney(charges.totalUsd)} (limit ${chargeMoney(limitUsd)}: ${chargeMoney(charges.outUsd)} out, ${chargeMoney(charges.inUsd)} in) · Mercury stopped the run and destroyed the machine`
}

export function vastNetworkBlindWarningWords(target: string, misses: number, cause: string): string {
  return `${target} · could not read Vast.ai network charges (${misses} tries in a row: ${cause}) · will keep trying and stop the run if it stays unread for 5 min`
}

export function vastNetworkBlindStopWords(target: string, cause: string): string {
  return `${target} · could not read Vast.ai network charges for 5 min (${cause}) · Mercury stopped the run and destroyed the machine`
}

export interface VastNetworkWatchOptions {
  readonly targetLabel: string
  readonly maxNetworkUsd: number
  readonly readCharges: (signal: AbortSignal) => Promise<VastNetworkCharges>
  readonly signal: AbortSignal
  readonly pollMs?: number
  readonly blindMs?: number
  readonly warnMisses?: number
  readonly now?: () => number
  readonly sleepImpl?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly onWarning: (words: string) => void
  readonly onExceeded: (error: NetworkLimitError) => void
}

export async function watchVastNetworkCharges(options: VastNetworkWatchOptions): Promise<void> {
  const pollMs = options.pollMs ?? VAST_NETWORK_POLL_MS
  const blindMs = options.blindMs ?? VAST_NETWORK_BLIND_MS
  const warnMisses = options.warnMisses ?? VAST_NETWORK_WARN_MISSES
  const now = options.now ?? Date.now
  const wait = options.sleepImpl ?? ((ms: number, signal: AbortSignal) => sleep(ms, signal, { throwOnAbort: true }))
  let consecutiveMisses = 0
  let firstMissAt: number | undefined
  let warned = false
  while (!options.signal.aborted) {
    try {
      await wait(pollMs, options.signal)
    } catch {
      return
    }
    if (options.signal.aborted) return
    try {
      const readSignal = AbortSignal.any([options.signal, AbortSignal.timeout(Math.max(10_000, pollMs))])
      const charges = await options.readCharges(readSignal)
      if (options.signal.aborted) return
      consecutiveMisses = 0
      firstMissAt = undefined
      warned = false
      if (charges.totalUsd >= options.maxNetworkUsd) {
        options.onExceeded(new NetworkLimitError('limit', vastNetworkLimitWords(options.targetLabel, charges, options.maxNetworkUsd), charges))
        return
      }
    } catch (error) {
      if (options.signal.aborted) return
      consecutiveMisses++
      const t = now()
      if (firstMissAt === undefined) firstMissAt = t
      const cause = stripTerminalControls(errorMessage(error)).slice(0, 160) || 'no answer'
      if (t - firstMissAt >= blindMs) {
        options.onExceeded(new NetworkLimitError('blind', vastNetworkBlindStopWords(options.targetLabel, cause)))
        return
      }
      if (!warned && consecutiveMisses >= warnMisses) {
        warned = true
        options.onWarning(vastNetworkBlindWarningWords(options.targetLabel, consecutiveMisses, cause))
      }
    }
  }
}
