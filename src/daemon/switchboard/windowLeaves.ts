import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { keepOwnRecordUntil } from '../../sessions/transcripts/concurrentSessions.js'

const SEAT_BY = `operator:${process.pid}`
const TELL_BUDGET_MS = 1500

export type DaemonToldOfLeaving = 'daemon-decides' | 'not-understood' | 'unanswered'

let told: Promise<DaemonToldOfLeaving> | undefined

async function tell(): Promise<DaemonToldOfLeaving> {
  const { daemonControlRpc } = await import('../control/controlSocket.js')
  try {
    const reply = await daemonControlRpc({ ...SESSION_VERBS.windowLeaves.daemon, sessionId: 'all', by: SEAT_BY }, { timeoutMs: TELL_BUDGET_MS })
    if (reply.ok === true) return 'daemon-decides'
    if (reply.code !== 'EUNKNOWN') return 'unanswered'
    const parked = await daemonControlRpc({ ...SESSION_VERBS.parkAll.daemon, sessionId: 'all', by: SEAT_BY }, { timeoutMs: TELL_BUDGET_MS })
    logForDebugging(`[switchboard] this daemon is of a build that does not know a leaving window, so the quit parks all as before: ${parked.ok === true ? (parked.detail ?? 'applied') : parked.error}`)
    return 'not-understood'
  } catch (e) {
    logForDebugging(`[switchboard] the daemon was not told that this window leaves (its own watch of the window stops and parks the sessions): ${e}`)
    return 'unanswered'
  }
}

export function tellDaemonTheWindowLeaves(): Promise<DaemonToldOfLeaving> {
  told ??= tell()
  return told
}

let armed = false

export function armWindowLeaves(): void {
  if (armed) return
  armed = true
  keepOwnRecordUntil(tellDaemonTheWindowLeaves)
  registerCleanup(async () => {
    await tellDaemonTheWindowLeaves()
  })
}
