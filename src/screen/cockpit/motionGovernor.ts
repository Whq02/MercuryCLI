import { performance as perf, type EventLoopUtilization } from 'node:perf_hooks'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { FRAME_INTERVAL_MS } from '../renderer/constants.js'
import { getTerminalFocusState, subscribeTerminalFocus } from '../renderer/terminal-session/terminalFocusStore.js'
import { critterIdleEnabled } from './critterIdle.js'
import { liveGlyphsEnabled, REDUCED_TICK_MS } from './liveGlyphs.js'

const FRAME_BUDGET_MS = FRAME_INTERVAL_MS
const TRIP_RUN = 12
const TRIP_RUN_COST_MS = 600
const RELEASE_RUN = 48
const LOOP_BUSY_SHARE = 0.5
export const REDUCED_FLOOR_MS = REDUCED_TICK_MS
const REDUCED_CEILING_MS = 2000

type MotionPosture = 'auto' | 'full' | 'reduced' | 'off'
export type IdleMotionLevel = 'full' | 'reduced' | 'off'
export type IdleMotionPart = 'critter' | 'glyphs' | 'clock'
type GovernorLevel = 'full' | 'reduced'
type GovernorTrip = 'paint' | 'wire'

type FrameWireNote = { seq: number; wireBytes: number; drainMs: number | null }

interface LoopMeter {
  begin(): void
  busyShare(): number | null
}

const REAL_LOOP_METER: LoopMeter = (() => {
  let mark: EventLoopUtilization | null = null
  return {
    begin() {
      mark = typeof perf.eventLoopUtilization === 'function' ? perf.eventLoopUtilization() : null
    },
    busyShare() {
      if (mark === null || typeof perf.eventLoopUtilization !== 'function') return null
      const share = perf.eventLoopUtilization(mark).utilization
      return Number.isFinite(share) ? share : null
    },
  }
})()

type GovernorState = {
  posture: MotionPosture
  level: GovernorLevel
  trip: GovernorTrip | null
  overRun: number
  overCostMs: number
  drainRun: number
  drainRunMs: number
  frameDrainMs: number | null
  wireSeq: number
  underRun: number
  reducedPeriodMs: number
  framesSeen: number
  meter: LoopMeter
  listeners: Set<() => void>
}

const S: GovernorState = ((globalThis as Record<string, unknown>).__mercuryMotionGovernor ??= {
  posture: 'auto',
  level: 'full',
  trip: null,
  overRun: 0,
  overCostMs: 0,
  drainRun: 0,
  drainRunMs: 0,
  frameDrainMs: null,
  wireSeq: -1,
  underRun: 0,
  reducedPeriodMs: REDUCED_FLOOR_MS,
  framesSeen: 0,
  meter: REAL_LOOP_METER,
  listeners: new Set(),
}) as GovernorState

function notify(): void {
  for (const fn of S.listeners) fn()
}

export function subscribeIdleMotion(fn: () => void): () => void {
  S.listeners.add(fn)
  const unsubscribeFocus = subscribeTerminalFocus(fn)
  return () => {
    S.listeners.delete(fn)
    unsubscribeFocus()
  }
}


export function motionPosture(): MotionPosture {
  return S.posture
}

export function setMotionPosture(posture: MotionPosture, options: { quiet?: boolean } = {}): void {
  if (S.posture === posture) return
  S.posture = posture
  if (!options.quiet) notify()
}


export function governorTrip(): GovernorTrip | null {
  return S.trip
}

function clearRuns(): void {
  S.overRun = 0
  S.overCostMs = 0
  S.drainRun = 0
  S.drainRunMs = 0
  S.underRun = 0
}

function tripTo(reason: GovernorTrip): void {
  clearRuns()
  S.level = 'reduced'
  S.trip = reason
  S.reducedPeriodMs = REDUCED_FLOOR_MS
  notify()
}

function release(): void {
  clearRuns()
  S.level = 'full'
  S.trip = null
  S.reducedPeriodMs = REDUCED_FLOOR_MS
  notify()
}

export function noteFrameWire(wire: FrameWireNote | null): void {
  if (wire === null || wire.seq === S.wireSeq) return
  S.wireSeq = wire.seq
  const drain = wire.drainMs
  S.frameDrainMs = drain !== null && Number.isFinite(drain) && drain >= 0 ? drain : null
}

export function noteFrameCost(costMs: number): void {
  if (!Number.isFinite(costMs) || costMs < 0) return
  const drainMs = S.frameDrainMs
  S.frameDrainMs = null
  S.framesSeen++
  if (S.level === 'full') {
    if (drainMs !== null) {
      if (drainMs > FRAME_BUDGET_MS) {
        S.drainRun++
        S.drainRunMs += drainMs
        if (S.drainRun >= TRIP_RUN && S.drainRunMs >= TRIP_RUN_COST_MS) {
          tripTo('wire')
          return
        }
      } else {
        S.drainRun = 0
        S.drainRunMs = 0
      }
    }
    if (costMs > FRAME_BUDGET_MS) {
      if (S.overRun === 0) S.meter.begin()
      S.overRun++
      S.overCostMs += costMs
      if (S.overRun >= TRIP_RUN && S.overCostMs >= TRIP_RUN_COST_MS) {
        S.overRun = 0
        S.overCostMs = 0
        const busy = S.meter.busyShare()
        if (busy === null || busy >= LOOP_BUSY_SHARE) tripTo('paint')
      }
    } else {
      S.overRun = 0
      S.overCostMs = 0
    }
    return
  }
  let period = S.reducedPeriodMs
  if (costMs > period) period = Math.min(REDUCED_CEILING_MS, period * 2)
  else if (costMs * 4 < period) period = Math.max(REDUCED_FLOOR_MS, period / 2)
  if (period !== S.reducedPeriodMs) {
    S.reducedPeriodMs = period
    notify()
  }
  if (costMs <= FRAME_BUDGET_MS && (drainMs === null || drainMs <= FRAME_BUDGET_MS)) {
    S.underRun++
    if (S.underRun >= RELEASE_RUN) release()
  } else {
    S.underRun = 0
  }
}


function postureLevel(): IdleMotionLevel {
  return S.posture === 'auto' ? S.level : S.posture
}

export function governedMotionLevel(part: IdleMotionPart): IdleMotionLevel {
  const base = postureLevel()
  const critter = critterIdleEnabled() ? base : 'off'
  const glyphs = liveGlyphsEnabled() ? base : 'off'
  if (part === 'critter') return critter
  if (part === 'glyphs') return glyphs
  return critter === 'off' && glyphs === 'off' ? 'off' : base
}

export function idleMotionLevel(part: IdleMotionPart): IdleMotionLevel {
  return getTerminalFocusState() === 'blurred' ? 'off' : governedMotionLevel(part)
}

export function clockPeriodMs(baseMs: number): number {
  return governedMotionLevel('clock') === 'reduced' ? Math.max(baseMs, S.reducedPeriodMs) : baseMs
}

export function motionGovernorFacts(): {
  posture: MotionPosture
  level: GovernorLevel
  trip: GovernorTrip | null
  effective: IdleMotionLevel
  reducedPeriodMs: number
  framesSeen: number
} {
  return {
    posture: S.posture,
    level: S.level,
    trip: S.trip,
    effective: governedMotionLevel('clock'),
    reducedPeriodMs: S.reducedPeriodMs,
    framesSeen: S.framesSeen,
  }
}


let padMs: number | null = null

export function burnFrameCostPad(): void {
  if (padMs === null) {
    const raw = Number(flagEnv('MERCURY_FRAME_COST_PAD_MS') ?? '0')
    padMs = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 5000) : 0
  }
  if (padMs === 0) return
  const until = perf.now() + padMs
  while (perf.now() < until) {
  }
}
