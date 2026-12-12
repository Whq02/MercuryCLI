import { SESSIONLESS_EXIT_BEAT_MS } from '../control/sessionlessExit.js'
import { ARMED_RESTART_BEAT_MS } from './restart.js'
import type { DaemonRunState } from './state.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'

const PLANE_HEAL_FLOOR_MS = 30_000
const HANDOVER_LOCK_BEAT_MS = 2_000
const RECONCILE_TICK_MS = 60_000

type PeriodicStop = 'stopPlaneHeal' | 'stopArmedBeat' | 'stopSessionBeats' | 'stopLockBeat'

type PeriodicRow =
  | { readonly name: string; readonly everyMs: number; readonly stoppedBy: PeriodicStop }
  | { readonly name: 'the keep-alive'; readonly everyMs: number; readonly stoppedBy: null }

const PERIODIC = [
  { name: 'the plane heal floor', everyMs: PLANE_HEAL_FLOOR_MS, stoppedBy: 'stopPlaneHeal' },
  { name: 'the armed-restart beat', everyMs: ARMED_RESTART_BEAT_MS, stoppedBy: 'stopArmedBeat' },
  { name: 'the sessionless beat', everyMs: SESSIONLESS_EXIT_BEAT_MS, stoppedBy: 'stopSessionBeats' },
  { name: 'the pre-gate predecessor sweep', everyMs: SESSIONLESS_EXIT_BEAT_MS, stoppedBy: 'stopSessionBeats' },
  { name: 'the handover lock beat', everyMs: HANDOVER_LOCK_BEAT_MS, stoppedBy: 'stopLockBeat' },
  { name: 'the reconcile tick', everyMs: RECONCILE_TICK_MS, stoppedBy: 'stopSessionBeats' },
  { name: 'the keep-alive', everyMs: 1 << 30, stoppedBy: null },
] as const satisfies readonly PeriodicRow[]

export function periodicArmer(state: DaemonRunState): (name: (typeof PERIODIC)[number]['name'], work: () => void, alsoStops?: () => void) => ReturnType<typeof setInterval> {
  let next = 0
  return (name, work, alsoStops) => {
    const at = PERIODIC.findIndex(row => row.name === name)
    if (at < next) throw new Error(`the daemon's periodic work is armed in the order of its list: "${name}" was asked after "${PERIODIC[next - 1]?.name ?? 'nothing'}"`)
    next = at + 1
    state.bootStep = name
    const row = PERIODIC[at]!
    const timer = startInterval(work, row.everyMs)
    const stoppedBy = row.stoppedBy
    if (stoppedBy !== null) {
      timer.unref?.()
      const before = state[stoppedBy]
      state[stoppedBy] = () => {
        stopInterval(timer)
        alsoStops?.()
        before?.()
      }
    }
    return timer
  }
}
