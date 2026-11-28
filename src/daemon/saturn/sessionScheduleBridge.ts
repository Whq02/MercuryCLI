import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import type { SaturnFactsRowV1, ScheduleOpRequestV1 } from './saturn.js'
import type { LocalWakeFacts } from '../../tools/schedule-wakeup/localWake.js'

import type { ResultOf } from '../runner-wire/methods.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'

export type ScheduleEditAnswer = ResultOf<'schedule/edit'>
type ScheduleEditDoor = (edit: ScheduleOpRequestV1, signal: AbortSignal) => Promise<ScheduleEditAnswer>
let editDoor: ScheduleEditDoor | null = null

export function registerScheduleEditDoor(send: ScheduleEditDoor): void {
  editDoor = send
}

export function scheduleEditDoor(): ScheduleEditDoor | null {
  return editDoor
}

export function latchScheduleRow(row: SaturnFactsRowV1): void {
  if (rosterCache !== null) rosterCache = [...rosterCache.filter(r => r.id !== row.id), { ...row }]
}

let pendingEdits: ScheduleOpRequestV1[] = []
let rosterCache: SaturnFactsRowV1[] | null = null
let rosterPushedAtMs: number | null = null
let seatObserved = false
let wakeSink: ((prompt: string, facts?: LocalWakeFacts) => void) | null = null
let wakeFailureSink: ((error: unknown, prompt: string, facts?: LocalWakeFacts) => void) | null = null
const localWakeTimers = new Set<ReturnType<typeof setTimeout>>()

export const PENDING_SCHEDULE_EDIT_CAP = 20

export function markScheduleSeatObserved(): void {
  seatObserved = true
}

export function scheduleSeatObserved(): boolean {
  return seatObserved
}

export type ScheduleSubmitOutcome =
  | { road: 'seat' }
  | { road: 'refused'; reason: string }

export function submitSessionScheduleEdit(edit: ScheduleOpRequestV1): ScheduleSubmitOutcome {
  if (!seatObserved) {
    return {
      road: 'refused',
      reason:
        'this run has no session record — schedules live on Session Manager sessions (the daemon applies them); a bare headless run can arm a process-local wake instead',
    }
  }
  if (pendingEdits.length >= PENDING_SCHEDULE_EDIT_CAP) {
    return { road: 'refused', reason: `too many pending schedule edits (${PENDING_SCHEDULE_EDIT_CAP}) — the seat has not drained yet` }
  }
  pendingEdits = [...pendingEdits, edit]
  return { road: 'seat' }
}

export function takePendingScheduleEdits(): ScheduleOpRequestV1[] {
  const taken = pendingEdits
  pendingEdits = []
  return taken
}

export function latchSessionScheduleRoster(rows: SaturnFactsRowV1[], pushedAtMs: number = Date.now()): void {
  rosterCache = rows.map(r => ({ ...r }))
  rosterPushedAtMs = pushedAtMs
}

export function sessionScheduleRoster(): SaturnFactsRowV1[] | null {
  return rosterCache === null ? null : rosterCache.map(r => ({ ...r }))
}

export function sessionScheduleRosterPushedAtMs(): number | null {
  return rosterPushedAtMs
}


export function registerLocalWakeSink(
  sink: (prompt: string, facts?: LocalWakeFacts) => void,
  onFailure?: (error: unknown, prompt: string, facts?: LocalWakeFacts) => void,
): void {
  wakeSink = sink
  wakeFailureSink = onFailure ?? null
}

export function localWakeAvailable(): boolean {
  return wakeSink !== null
}

export function armLocalWake(delaySeconds: number, prompt: string, facts?: LocalWakeFacts): { ok: true; atMs: number } | { ok: false; reason: string } {
  const sink = wakeSink
  if (sink === null) return { ok: false, reason: 'this surface has no wake queue — nothing can deliver a local wake here' }
  const onFailure = wakeFailureSink
  const atMs = Date.now() + Math.max(1, Math.round(delaySeconds)) * 1000
  const timer = startTimeout(() => {
    localWakeTimers.delete(timer)
    try {
      sink(prompt, facts)
    } catch (err) {
      logError(new Error(`the local wake armed for ${facts?.spelling ?? `${Math.round(delaySeconds)}s`} could not be queued and was not delivered: ${errorMessage(err)}`))
      if (onFailure !== null) {
        try {
          onFailure(err, prompt, facts)
        } catch (notifyErr) {
          logError(notifyErr)
        }
      }
    }
  }, Math.max(1000, Math.round(delaySeconds) * 1000))
  timer.unref?.()
  localWakeTimers.add(timer)
  return { ok: true, atMs }
}


export const WAKE_REASON_ENV_FLAG = 'MERCURY_WAKE_REASON'

export function wakeReasonEnabled(): boolean {
  return flagEnabled(WAKE_REASON_ENV_FLAG)
}

export function applyWakeReason(prompt: string, reason: string | undefined): string {
  if (!wakeReasonEnabled()) return prompt
  const collapsed = reason?.replace(/[\r\n]+/g, ' ').trim()
  if (!collapsed) return prompt
  return `[self-paced wake — why you woke: ${collapsed}]\n\n${prompt}`
}

export function _resetScheduleBridgeForTesting(): void {
  editDoor = null
  pendingEdits = []
  rosterCache = null
  rosterPushedAtMs = null
  seatObserved = false
  wakeSink = null
  wakeFailureSink = null
  for (const t of localWakeTimers) stopTimeout(t)
  localWakeTimers.clear()
}
