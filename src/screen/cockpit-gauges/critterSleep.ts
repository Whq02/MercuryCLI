
import { getSessionId, onSessionSwitch } from '../../boot/process-state/processState.js'
import {
  listExecutions,
  subscribeExecutionEvents,
} from '../../engine/execution-plane/executionPlane.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { critterFrameKey, swayPhaseAt, type SwayAnchor } from '../cockpit/critterIdle.js'
import { daemonCrewLivenessSync } from './daemonRosterSnapshot.js'
import { subscribeTurnSignals, turnSignals, type TurnSignals } from '../cockpit/turnSignals.js'
import { subscribeClock } from '../../platform/async/cadence.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const SLEEP_AFTER_MS = 45_000

const SLEEP_CHECK_MS = 30_000

const CREWMATE_EXECUTION_KINDS: ReadonlySet<string> = new Set(['agent'])

export function critterSleepMode(): 'off' | 'forced' | 'live' {
  const env = flagEnv('MERCURY_CRITTER_SLEEP')
  if (env === '0') return 'off'
  if (env === '1') return 'forced'
  return 'live'
}

interface CrewmateActivity {
  liveNow: boolean
  lastEventTs: number
}

const NO_CREWMATES: CrewmateActivity = { liveNow: false, lastEventTs: 0 }

function crewmatesActiveNow(): boolean {
  try {
    return listExecutions(processMainOwner(), { liveOnly: true }).some(r =>
      CREWMATE_EXECUTION_KINDS.has(r.spec.kind),
    )
  } catch (error) {
    passedOver(error)
    return false
  }
}

function signalsActive(s: TurnSignals): boolean {
  return s.turnLive || s.streaming || s.awaitingPermission
}

function lastActivityTs(
  s: TurnSignals,
  baselineTs: number,
  now: number,
  crewmates: CrewmateActivity = NO_CREWMATES,
): number {
  if (signalsActive(s) || crewmates.liveNow) return now
  return Math.max(baselineTs, s.lastTurnEndTs ?? 0, crewmates.lastEventTs)
}

function isAsleepAt(
  s: TurnSignals,
  baselineTs: number,
  now: number,
  crewmates: CrewmateActivity = NO_CREWMATES,
): boolean {
  return now - lastActivityTs(s, baselineTs, now, crewmates) >= SLEEP_AFTER_MS
}


const listeners = new Set<() => void>()
let unsubSignals: (() => void) | null = null
let unsubExec: (() => void) | null = null
let unsubClock: (() => void) | null = null
let unsubSwitch: (() => void) | null = null
let baselineTs = Date.now()
let lastCrewmateEventTs = 0
let sleepSince = 0
let sessionKey = ''
let swayAnchor: SwayAnchor = { phase: 0, at: 0 }

function emit(): void {
  for (const cb of listeners) {
    try {
      cb()
    } catch (error) {
      passedOver(error)
    }
  }
}

function ensureSession(): void {
  const sid = getSessionId() || 'boot'
  if (sid === sessionKey) return
  sessionKey = sid
  baselineTs = Date.now()
  sleepSince = 0
}

function armClock(): void {
  const want =
    listeners.size > 0 &&
    critterSleepMode() === 'live' &&
    (sleepSince === 0 || daemonCrewLivenessSync().engaged)
  if (want === (unsubClock !== null)) return
  if (want) unsubClock = subscribeClock(SLEEP_CHECK_MS, () => recompute())
  else {
    unsubClock?.()
    unsubClock = null
  }
}

function recompute(): void {
  ensureSession()
  const mode = critterSleepMode()
  const now = Date.now()
  let next: number
  if (mode === 'off') next = 0
  else if (mode === 'forced') next = sleepSince || now
  else {
    const crewmates: CrewmateActivity = {
      liveNow: crewmatesActiveNow() || daemonCrewLivenessSync().workersActive,
      lastEventTs: lastCrewmateEventTs,
    }
    next = isAsleepAt(turnSignals(), baselineTs, now, crewmates) ? sleepSince || now : 0
  }
  if (next !== sleepSince) {
    swayAnchor = { phase: swayPhaseAt(now, sleepSince !== 0, swayAnchor), at: now }
    sleepSince = next
    armClock()
    emit()
    return
  }
  armClock()
}

export function critterSleepSince(): number {
  return sleepSince
}

export function critterLiveFrameKey(now: number = Date.now()): string {
  return critterFrameKey(now, sleepSince !== 0, swayAnchor, sleepSince)
}

export function subscribeCritterSleep(cb: () => void): () => void {
  listeners.add(cb)
  if (listeners.size === 1) {
    unsubSignals = subscribeTurnSignals(() => recompute())
    unsubExec = subscribeExecutionEvents(ev => {
      const record = 'record' in ev.event ? ev.event.record : undefined
      if (!record || !CREWMATE_EXECUTION_KINDS.has(record.spec.kind)) return
      lastCrewmateEventTs = Date.now()
      recompute()
    })
    unsubSwitch = onSessionSwitch(() => recompute())
    recompute()
  }
  return () => {
    listeners.delete(cb)
    if (listeners.size === 0) {
      unsubSignals?.()
      unsubSignals = null
      unsubExec?.()
      unsubExec = null
      unsubSwitch?.()
      unsubSwitch = null
      unsubClock?.()
      unsubClock = null
    }
  }
}
