import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { isProcessAlive, decideOrphanShutdown } from '../control/ownerWatch.js'
import { runCleanupFunctions } from '../../platform/processes/cleanupRegistry.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { startInterval } from '../../platform/async/timers.js'

export const WORKER_PARENT_PID_ENV = 'MERCURY_WORKER_PARENT_PID'

const WORKER_WATCH_INTERVAL_MS = 4000
const WORKER_WATCH_GRACE_CHECKS = 2

export function parseWorkerParentPid(env: NodeJS.ProcessEnv = hostEnv()): number | null {
  const raw = flagEnv(WORKER_PARENT_PID_ENV, env)?.trim()
  if (!raw) return null
  const pid = Number(raw)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

const WORKER_ORPHAN_CLEANUP_CAP_MS = 1_500

async function orphanExit(cleanup: () => Promise<void>): Promise<void> {
  try {
    await withDeadline(cleanup().catch(passedOverAs(undefined)), WORKER_ORPHAN_CLEANUP_CAP_MS, () => undefined)
  } catch (error) {
    passedOver(error)
  }
  process.exit(0)
}

let armed = false

export function armWorkerParentWatch(): boolean {
  if (armed) return false
  const parentPid = parseWorkerParentPid()
  if (parentPid === null) return false
  armed = true
  let deadStreak = 0
  const timer = startInterval(() => {
    const parentAlive = isProcessAlive(parentPid)
    deadStreak = parentAlive ? 0 : deadStreak + 1
    if (
      decideOrphanShutdown({
        ownerPid: parentPid,
        ownerAlive: parentAlive,
        deadStreak,
        graceChecks: WORKER_WATCH_GRACE_CHECKS,
        persist: false,
      })
    ) {
      void orphanExit(runCleanupFunctions)
    }
  }, WORKER_WATCH_INTERVAL_MS)
  timer.unref?.()
  return true
}
