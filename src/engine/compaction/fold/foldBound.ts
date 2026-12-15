import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { classifyModelRoute } from '../../../models/roads/routeLaw.js'
import { COLD_INGEST_MS_PER_1K_TOKENS, firstByteBudgetMs, streamIdleTimeoutMsForRoute } from '../../../models/roads/streamIdleBudget.js'
import { recordWireFoldRow, type WireFoldRow } from '../../requests/dumpPrompts.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'

const FOLD_STALL_MS = 120_000

export const ERROR_MESSAGE_FOLD_TIMEOUT =
  'The summary call stalled and was stopped; the conversation is unchanged. Try again, or start fresh with /clear.'

function foldStallMsFor(model: string): number {
  const verdict = classifyModelRoute(model)
  return Math.max(FOLD_STALL_MS, streamIdleTimeoutMsForRoute(verdict.kind === 'route' ? verdict.route : null))
}

function foldFirstByteAllowanceMs(estTokens: number): number {
  const tokens = Number.isFinite(estTokens) && estTokens > 0 ? estTokens : 0
  return FOLD_STALL_MS + Math.round((tokens / 1000) * COLD_INGEST_MS_PER_1K_TOKENS)
}

type FoldCut = 'silence'

export type FoldBound = {
  controller: AbortController
  signal: AbortSignal
  touch(): void
  content(): void
  request(): void
  hitDeadline(): boolean
  cutBy(): FoldCut | null
  dispose(): void
}

export function armFoldBound(parent: AbortSignal, road: WireFoldRow['road'], estTokens: number, model: string, cold: boolean): FoldBound {
  const stallMs = foldStallMsFor(model)
  const transportFirstByteMs = firstByteBudgetMs({ cold, promptTokens: estTokens, idleMs: stallMs })
  const firstByteMs = Math.max(stallMs, foldFirstByteAllowanceMs(estTokens), transportFirstByteMs)
  const controller = new AbortController()
  let timedOut = false
  let contentSeen = false
  const onParentAbort = (): void => controller.abort()
  if (parent.aborted) controller.abort()
  else parent.addEventListener('abort', onParentAbort, { once: true })
  const expire = (): void => {
    if (timedOut) return
    timedOut = true
    controller.abort()
  }
  let stall: NodeJS.Timeout | null = startTimeout(expire, firstByteMs)
  stall.unref?.()
  const rearm = (): void => {
    if (stall !== null) stopTimeout(stall)
    stall = startTimeout(expire, contentSeen ? stallMs : firstByteMs)
    stall.unref?.()
  }
  logForDebugging(`compact: ${road} lane bound armed — first-byte allowance ${firstByteMs} ms for ≈${Math.round(estTokens)} tokens, stall ${stallMs} ms after the first event (${cold ? 'cold' : 'warm'} prefix)`)
  return {
    controller,
    signal: controller.signal,
    touch: rearm,
    content(): void {
      contentSeen = true
      rearm()
    },
    request(): void {
      contentSeen = false
      rearm()
    },
    hitDeadline: () => timedOut,
    cutBy: () => timedOut ? 'silence' : null,
    dispose(): void {
      if (stall !== null) stopTimeout(stall)
      parent.removeEventListener('abort', onParentAbort)
    },
  }
}

export function foldCutWords(_bound: FoldBound): string {
  return 'silence on the wire'
}

export function shouldRideCacheSharingFork(model: string, _thinkingConfig?: { type: string }): boolean {
  const verdict = classifyModelRoute(model)
  if (verdict.kind === 'absence') return false
  if (verdict.kind === 'unrecognised') return true
  return verdict.route === 'anthropic'
}

function foldFamilyOf(model: string): string {
  const verdict = classifyModelRoute(model)
  return verdict.kind === 'route' ? verdict.route : verdict.kind
}

export function recordFoldRoad(
  model: string,
  road: WireFoldRow['road'],
  startedAt: number,
  outcome: WireFoldRow['outcome'],
  detail?: string,
): void {
  recordWireFoldRow({
    family: foldFamilyOf(model),
    road,
    model,
    outcome,
    ms: Date.now() - startedAt,
    ...(detail !== undefined ? { detail } : {}),
  })
}
