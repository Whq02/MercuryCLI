import { LRUCache } from 'lru-cache'

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getIsNonInteractiveSession, getOriginalCwd, getSessionId } from '../../boot/process-state/processState.js'
import { getProjectDir } from '../../sessions/transcripts/sessionStoragePortable.js'
import { getCurrentWorktreeSession } from '../git/worktree/session.js'
import { logError } from '../logs/errorLog.js'
import { logForDebugging } from '../logs/debugLog.js'
import { registerCleanup } from '../processes/cleanupRegistry.js'
import { durableAtomicPublishSync } from '../substrate/durablePublish.js'
import { flagEnabled, flagEnv } from '../substrate/flagRegistry.js'
import {
  type CacheClockClass,
  type CadencePrior,
  type Decision,
  type SessionRollup,
  type SimCacheState,
  type TierLease,
  type TtlChoice,
  CACHE_COST,
  TTL_MS,
  classifyGap,
  decideInitialTtl,
  newSimCacheState,
  priorFromRollups,
  shouldEscalate,
  stepCache,
  tierLeaseOf,
  tierLeaseWarm,
} from './cacheClockCore.js'
import { passedOver } from '../errors/passedOver.js'
import { hostEnv } from '../environment/hostEnv.js'

const ROLLUP_FLUSH_EVERY = 8
const ROLLUP_KEEP_FILES = 200
const PRIOR_SCAN_LIMIT = 100
const LEASE_FLUSH_MS = 60_000

interface OwnerClock {
  decision: Decision | null
  ineligible: string | null
  escalatedAtIso: string | null
  lastStart: number | null
  lastEligibleStart: number | null
  prefixKey: string | null
  baseline: SimCacheState
}

interface ClockState {
  sessionsDir: string
  cls: CacheClockClass
  startedIso: string
  prior: CadencePrior
  owners: LRUCache<string, OwnerClock>
  recent: OwnerClock | null
  priorLease: TierLease | null
  lease: TierLease | null
  leaseFlushedAt: number | null
  requests: number
  gapsOver5m: number
  gapsOver1h: number
  tokens: { read: number; w5m: number; w1h: number; uncached: number }
  costActual: number
  costBaseline: number
  observesSinceFlush: number
}

let clock: ClockState | null = null

function freshState(): ClockState {
  const dir = sessionsDir()
  reapOldRollups(dir)
  return {
    sessionsDir: dir,
    cls: resolveClass(),
    startedIso: new Date().toISOString(),
    prior: readPrior(dir),
    owners: new LRUCache({ max: 128 }),
    recent: null,
    priorLease: readOwnLease(dir),
    lease: null,
    leaseFlushedAt: null,
    requests: 0,
    gapsOver5m: 0,
    gapsOver1h: 0,
    tokens: { read: 0, w5m: 0, w1h: 0, uncached: 0 },
    costActual: 0,
    costBaseline: 0,
    observesSinceFlush: 0,
  }
}

function clockEnabled(): boolean {
  return flagEnabled('MERCURY_CACHE_CLOCK')
}

function resolvePin(): TtlChoice | null {
  const raw = (flagEnv('MERCURY_CACHE_TTL') ?? '').trim().toLowerCase()
  return raw === '5m' || raw === '1h' ? raw : null
}

function resolveClass(): CacheClockClass {
  const e = hostEnv()
  const worker = (flagEnv('MERCURY_DAEMON_PERMISSION_MODE', e) ?? '') !== ''
  if (worker) return 'worker'
  return getIsNonInteractiveSession() ? 'headless' : 'interactive'
}

function sessionsDir(): string {
  const identity = getCurrentWorktreeSession()?.originalCwd ?? getOriginalCwd()
  return join(getProjectDir(identity), 'cache-clock', 'sessions')
}

function readPrior(dir: string): CadencePrior {
  try {
    const own = `${getSessionId()}.json`
    const files = readdirSync(dir)
      .filter(f => f.endsWith('.json') && f !== own)
      .map(f => {
        const p = join(dir, f)
        try {
          return { p, mtime: statSync(p).mtimeMs }
        } catch (error) {
          passedOver(error)
          return null
        }
      })
      .filter((x): x is { p: string; mtime: number } => x !== null)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, PRIOR_SCAN_LIMIT)
    const rollups = files.map(({ p }) => {
      try {
        return JSON.parse(readFileSync(p, 'utf8')) as unknown
      } catch (error) {
        passedOver(error)
        return null
      }
    })
    return priorFromRollups(rollups)
  } catch {
    return { sessions: 0, gapSessions: 0 }
  }
}

function readOwnLease(dir: string): TierLease | null {
  try {
    return tierLeaseOf(JSON.parse(readFileSync(join(dir, `${getSessionId()}.json`), 'utf8')) as unknown)
  } catch (error) {
    passedOver(error)
    return null
  }
}

function reapOldRollups(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        const p = join(dir, f)
        try {
          return { p, mtime: statSync(p).mtimeMs }
        } catch (error) {
          passedOver(error)
          return null
        }
      })
      .filter((x): x is { p: string; mtime: number } => x !== null)
      .sort((a, b) => b.mtime - a.mtime)
    for (const { p } of files.slice(ROLLUP_KEEP_FILES)) {
      try {
        unlinkSync(p)
      } catch (error) {
        passedOver(error)
      }
    }
  } catch (error) {
    passedOver(error)
  }
}

const ROLLUP_FLUSH_ESCALATION_STREAK = 3
let rollupFailureStreak = 0
let lastRollupFailure: { at: number; message: string } | null = null
let lastRollupOkAt: number | null = null
let rollupTeardownRegistered = false

export function getCacheClockFlushHealth(): {
  streak: number
  lastFailure: { at: number; message: string } | null
  lastRollupOkAt: number | null
} {
  return {
    streak: rollupFailureStreak,
    lastFailure: lastRollupFailure,
    lastRollupOkAt: lastRollupOkAt,
  }
}

export function flushCacheClockNow(): void {
  if (clock !== null) flushRollup(clock)
}

function flushRollup(state: ClockState): void {
  const owner = state.recent
  if (!owner?.decision && state.requests === 0) return
  try {
    const dir = state.sessionsDir
    if (dir === '') return
    mkdirSync(dir, { recursive: true })
    const rollup: SessionRollup = {
      v: 1,
      sessionId: String(getSessionId()),
      cls: state.cls,
      startedIso: state.startedIso,
      decidedTtl: owner?.escalatedAtIso ? '5m' : owner?.decision?.ttl ?? '5m',
      ...(owner?.escalatedAtIso && {
        escalatedAtIso: owner.escalatedAtIso,
      }),
      ...(state.lease !== null && { tier: state.lease }),
      requests: state.requests,
      gapsOver5m: state.gapsOver5m,
      gapsOver1h: state.gapsOver1h,
      tokens: { ...state.tokens },
      costUnits: {
        actual: Math.round(state.costActual),
        baseline5m: Math.round(state.costBaseline),
      },
      updatedIso: new Date().toISOString(),
    }
    durableAtomicPublishSync(
      join(dir, `${rollup.sessionId}.json`),
      JSON.stringify(rollup, null, 1),
    )
    rollupFailureStreak = 0
    lastRollupFailure = null
    lastRollupOkAt = Date.now()
  } catch (error) {
    rollupFailureStreak++
    lastRollupFailure = { at: Date.now(), message: String(error) }
    logForDebugging(
      `Failed to write cache-clock rollup (streak ${rollupFailureStreak}): ${error}`,
      rollupFailureStreak >= ROLLUP_FLUSH_ESCALATION_STREAK
        ? { level: 'error' }
        : undefined,
    )
  }
}

function ownerAtStart(state: ClockState, key: string): OwnerClock {
  const existing = state.owners.get(key)
  if (existing) return existing
  const owner: OwnerClock = { decision: null, ineligible: null, escalatedAtIso: null, lastStart: null, lastEligibleStart: null, prefixKey: null, baseline: newSimCacheState('5m') }
  state.owners.set(key, owner)
  return owner
}

export function cacheClockTtlDecision(args: {
  eligible: boolean
  ineligible?: string
  ownerKey?: string
  prefixKey?: string
  now: number
}): TtlChoice | null {
  try {
    if (!clockEnabled()) return null
    const state = clock ??= freshState()
    if (!rollupTeardownRegistered) {
      rollupTeardownRegistered = true
      registerCleanup(async () => {
        flushCacheClockNow()
        if (rollupFailureStreak > 0) logForDebugging(`[cache-clock] teardown: session rollup unflushed (streak ${rollupFailureStreak}): ${lastRollupFailure?.message ?? 'unknown'}`, { level: 'error' })
      })
    }
    const owner = ownerAtStart(state, args.ownerKey ?? '')
    state.recent = owner
    const pin = resolvePin()
    const cold = owner.lastStart === null || args.now - owner.lastStart > TTL_MS['5m']
    owner.lastStart = args.now
    if (!args.eligible && pin === null) {
      owner.decision = null
      owner.ineligible = args.ineligible ?? 'the session is not eligible for the 1h tier'
      owner.lastEligibleStart = null
      owner.escalatedAtIso = null
      owner.prefixKey = null
      return null
    }
    if (owner.decision === null && (cold || pin !== null)) {
      owner.decision = decideInitialTtl({ enabled: true, pin, eligible: args.eligible, cls: state.cls, prior: state.prior })
      owner.ineligible = null
    }
    if (args.prefixKey !== undefined && owner.prefixKey !== args.prefixKey) {
      owner.prefixKey = args.prefixKey
      const lease = state.priorLease
      if (owner.decision?.escalation && lease && tierLeaseWarm(lease, args.prefixKey, args.now)) {
        owner.decision = { ttl: '1h', escalation: false }
        owner.escalatedAtIso = lease.sinceIso
        state.lease = lease
      }
    }
    const previous = owner.lastEligibleStart
    owner.lastEligibleStart = args.now
    if (previous !== null) {
      const gap = args.now - previous
      const kind = classifyGap(gap)
      if (kind === 'over5m') state.gapsOver5m++
      if (kind === 'over1h') state.gapsOver1h++
      if (owner.decision && shouldEscalate(owner.decision, gap)) {
        owner.decision = { ttl: '1h', escalation: false }
        owner.escalatedAtIso = new Date(args.now).toISOString()
        flushRollup(state)
      }
    }
    return owner.decision?.ttl ?? null
  } catch (e: unknown) {
    logError(e)
    return null
  }
}

function holdLease(state: ClockState, owner: OwnerClock | undefined, ttl: TtlChoice, args: { prefixKey?: string | null; startedAt?: number; now: number; touched: boolean }): void {
  if (ttl !== '1h' || !args.touched) return
  if (typeof args.prefixKey !== 'string' || args.prefixKey !== owner?.prefixKey) return
  state.lease = {
    ttl: '1h',
    heldAtIso: new Date(args.startedAt ?? args.now).toISOString(),
    sinceIso: owner.escalatedAtIso ?? state.startedIso,
    prefixKey: args.prefixKey,
  }
  if (state.leaseFlushedAt === null || args.now - state.leaseFlushedAt >= LEASE_FLUSH_MS) {
    state.leaseFlushedAt = args.now
    state.observesSinceFlush = 0
    flushRollup(state)
  }
}

export function cacheClockObserve(args: {
  ownerKey?: string
  ttl?: TtlChoice | null
  readMultiplier?: number
  cacheReadTokens: number
  cacheCreationTotal: number
  cacheCreation5m: number | null
  cacheCreation1h: number | null
  uncachedInputTokens: number
  now: number
  prefixKey?: string | null
  startedAt?: number
}): void {
  try {
    if (!clockEnabled()) return
    if (clock === null) return
    const state = clock
    const owner = state.owners.peek(args.ownerKey ?? '')
    const decidedTtl = args.ttl === undefined ? owner?.decision?.ttl : args.ttl
    if (!decidedTtl) return
    const readMultiplier = args.readMultiplier ?? CACHE_COST.read
    state.requests++
    holdLease(state, owner, decidedTtl, { ...args, touched: args.cacheReadTokens > 0 || args.cacheCreationTotal > 0 })

    const w1h =
      args.cacheCreation1h ?? (decidedTtl === '1h' ? args.cacheCreationTotal : 0)
    const w5m =
      args.cacheCreation5m ?? (decidedTtl === '1h' ? 0 : args.cacheCreationTotal)
    state.tokens.read += args.cacheReadTokens
    state.tokens.w5m += w5m
    state.tokens.w1h += w1h
    state.tokens.uncached += args.uncachedInputTokens

    state.costActual +=
      args.cacheReadTokens * readMultiplier +
      w5m * CACHE_COST.write5m +
      w1h * CACHE_COST.write1h +
      args.uncachedInputTokens * CACHE_COST.uncached

    const promptTokens =
      args.cacheReadTokens + args.cacheCreationTotal
    const base = stepCache(owner?.baseline ?? newSimCacheState('5m'), args.startedAt ?? args.now, promptTokens, '5m', readMultiplier)
    state.costBaseline +=
      base.costUnits + args.uncachedInputTokens * CACHE_COST.uncached

    state.observesSinceFlush++
    if (state.requests === 3 || state.observesSinceFlush >= ROLLUP_FLUSH_EVERY) {
      state.observesSinceFlush = 0
      flushRollup(state)
    }
  } catch (e: unknown) {
    logError(e)
  }
}

export function cacheClockSnapshot(): {
  engaged: boolean
  ttl: TtlChoice | null
  cls: CacheClockClass | null
  escalated: boolean
  reason: string | null
} {
  if (!clockEnabled()) return { engaged: false, ttl: null, cls: null, escalated: false, reason: 'the clock is off (MERCURY_CACHE_CLOCK=0)' }
  if (clock?.recent == null) {
    return { engaged: false, ttl: null, cls: null, escalated: false, reason: NO_REQUEST_YET }
  }
  return {
    engaged: clock.recent.decision !== null,
    ttl: clock.recent.decision?.ttl ?? null,
    cls: clock.cls,
    escalated: clock.recent.escalatedAtIso !== null,
    reason: clock.recent.decision !== null ? null : (clock.recent.ineligible ?? 'the session is not eligible for the 1h tier'),
  }
}

export const NO_REQUEST_YET = 'no Anthropic request has gone out in this process'

export function cacheClockGateWords(gate: { eligible: boolean; reason: string | null }): string {
  const where = `${NO_REQUEST_YET} (a daemon-hosted session sends its requests from its worker)`
  const pin = resolvePin()
  if (pin === '1h') return `${where}; MERCURY_CACHE_TTL=1h pins the 1h tier for every request of this home, the operator's billing consent`
  if (pin === '5m') return `${where}; MERCURY_CACHE_TTL=5m pins the 5m tier for every request of this home`
  if (gate.eligible) return `${where}; the 1h gate for this home is open (a claude.ai subscription, not on extra usage): the clock engages at the first request and moves to the 1h tier after a gap past the 5m tier`
  return `${where}; the 1h gate for this home is shut: ${gate.reason ?? 'the session is not eligible for the 1h tier'}`
}

export function resetCacheClockForTesting(): void {
  clock = null
  rollupFailureStreak = 0
  lastRollupFailure = null
  lastRollupOkAt = null
}
