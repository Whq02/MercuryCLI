import { randomUUID } from '../../platform/primitives/crypto.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isProcessAlive, getProcessStartTokenAsync, getProcessStartTokensAsync, isProcessStartInstant } from '../control/ownerWatch.js'
import { RetirementFence } from '../runner-link/runnerQuiescence.js'
import type { RunnerDoor } from '../runner-link/runnerConnection.js'
import { workerPidAlive } from './workerIdentity.js'
import { tokenBinding } from '../process-sweep/processSweep.js'
import { readProcessTreeUnder, readProcessBirth } from '../process-sweep/processTree.js'
import { endProcessTree } from '../../platform/processes/processGroup.js'
import { pollUntil, withDeadline } from '../../platform/async/deadline.js'
import { DurablePublishError } from '../../platform/substrate/durablePublish.js'
import { subscribeConcourseDelta, updateConcourseWorkers, updateConcourseWorkersOrHold, updateConcourseWorkersRidingOut, readSessionWorkers } from './store.js'
import { isNewbornRecord, turnInFlightOf, intendPark, stampParked, type ConcourseWorkerRecordV1, withdrawTerminalParkRequest } from './record.js'
import { terminalsFocusing } from './focus.js'
import { heldByThePhone } from './windowHold.js'
import { settleConcourseWorker } from './settle.js'
import { holderStoppedAs } from '../../engine/message-shapes/turnCut.js'

export type ConcourseParkOutcome =
  | { outcome: 'applied'; runnerId: string; released: boolean }
  | { outcome: 'draining'; runnerId: string }
  | { outcome: 'noop'; reason: 'already-parked' | 'already-parking' }
  | { outcome: 'refused'; reason: 'unknown-session' | 'no-kill-channel' | 'record-unavailable'; detail?: string }

function keepParked(workers: Record<string, ConcourseWorkerRecordV1>, parked: ConcourseWorkerRecordV1): void {
  const standing = workers[parked.runnerId]
  if (standing !== undefined && standing.endedAt === undefined && standing.parkedAt === undefined) workers[parked.runnerId] = parked
}

export function parkConcourseSession(
  sessionId: string,
  by: string,
  roster: { kill(short: string): boolean } | undefined,
  dir?: string,
  opts?: { reason?: string; afterTurn?: boolean },
): ConcourseParkOutcome {
  let out: ConcourseParkOutcome = { outcome: 'refused', reason: 'unknown-session' }
  let toEnd: ConcourseWorkerRecordV1 | undefined
  const token = randomUUID()
  try {
    updateConcourseWorkers(workers => {
      const rec = Object.values(workers).find(r => r.sessionId === sessionId && r.endedAt === undefined)
      if (!rec) return
      if (rec.parkedAt !== undefined) {
        out = { outcome: 'noop', reason: 'already-parked' }
        return
      }
      const alive = workerPidAlive(rec)
      const released = isNewbornRecord(rec)
      if (alive && parkingThisRunner(rec)) {
        out = { outcome: 'noop', reason: 'already-parking' }
        return
      }
      if (alive && !released && turnInFlightOf(rec) && opts?.afterTurn !== false) {
        if (rec.parkRequestedAt === undefined) {
          rec.parkRequestedAt = Date.now()
          rec.parkRequestedBy = by
          if (opts?.reason !== undefined) rec.parkRequestedReason = opts.reason
        }
        out = { outcome: 'draining', runnerId: rec.runnerId }
        return
      }
      if (!released) {
        if (alive) intendPark(rec, token, by, opts?.reason)
        else stampParked(rec, rec.parkIntent?.by ?? by, rec.parkIntent?.reason ?? opts?.reason)
      }
      toEnd = rec
      out = { outcome: 'applied', runnerId: rec.runnerId, released }
    }, dir)
  } catch (error) {
    if (!(error instanceof DurablePublishError)) throw error
    return { outcome: 'refused', reason: 'record-unavailable', detail: error.message }
  }
  if (toEnd === undefined) return out
  const { runnerId, pid } = toEnd
  if (!roster?.kill(runnerId) && workerPidAlive(toEnd)) {
    clearParkIntent(runnerId, token, dir)
    return { outcome: 'refused', reason: 'no-kill-channel', detail: `worker ${runnerId} has a live child (pid ${pid}) and no kill channel — record left live` }
  }
  if (isNewbornRecord(toEnd)) settleConcourseWorker(runnerId, dir)
  return out
}

function clearParkIntent(runnerId: string, token: string, dir?: string): void {
  updateConcourseWorkersOrHold(workers => {
    const w = workers[runnerId]
    if (w?.parkIntent?.token === token) delete w.parkIntent
  }, dir)
}

export function holderLeftWordsOf(sessionId: string, pid: number, dir?: string): string | undefined {
  const rec = Object.values(readSessionWorkers(dir)).find(r => r.sessionId === sessionId && r.pid === pid)
  return holderStoppedAs(rec?.parkReason ?? rec?.parkIntent?.reason ?? rec?.parkRequestedReason)?.words
}

export function nameParkRequestReason(runnerId: string, reason: string, dir?: string): boolean {
  let named = false
  updateConcourseWorkers(workers => {
    const rec = workers[runnerId]
    if (!rec || rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.parkRequestedAt === undefined) return
    rec.parkRequestedReason = reason
    named = true
  }, dir)
  return named
}

export const RETIREMENT_EXIT_WAIT_MS = 10_000

export type ConcourseRetireOutcome =
  | { outcome: 'parked'; runnerId: string }
  | { outcome: 'refused'; runnerId?: string; reason: string; fenced: boolean }

const retirementFences = new Map<string, RetirementFence>()

export function parkingThisRunner(rec: Pick<ConcourseWorkerRecordV1, 'pid' | 'parkIntent'>): boolean {
  return rec.parkIntent !== undefined && rec.parkIntent.pid === rec.pid
}

export function retirementFenced(runnerId: string): boolean {
  return retirementFences.get(runnerId)?.fenced === true
}

export async function onceParkLands(runnerId: string, dir?: string, withinMs = RETIREMENT_EXIT_WAIT_MS): Promise<boolean> {
  const clear = (): boolean => !retirementFenced(runnerId) && readSessionWorkers(dir)[runnerId]?.parkIntent === undefined
  if (clear()) return true
  let stop: (() => void) | undefined
  try {
    const settled = new Promise<boolean>(resolve => {
      const check = (): void => {
        if (clear()) resolve(true)
      }
      stop = subscribeConcourseDelta(check, dir)
      check()
    })
    return await withDeadline(settled, withinMs, clear)
  } finally {
    stop?.()
  }
}

export async function parkReply(runnerId: string, dir?: string, withinMs?: number) {
  if (!await onceParkLands(runnerId, dir, withinMs)) return { outcome: 'draining' as const, detail: `${runnerId} is still leaving the session` }
  return readSessionWorkers(dir)[runnerId]?.parkedAt !== undefined
    ? { outcome: 'applied' as const, detail: `parked ${runnerId}` }
    : { outcome: 'refused' as const, detail: `${runnerId} did not park` }
}

export function retirementRefusal(rec: Pick<ConcourseWorkerRecordV1, 'lastDeliveryAt' | 'lastTurnSettledAt' | 'pid' | 'procStart' | 'parkedAt' | 'endedAt' | 'stoppedAt' | 'attachedAt' | 'bornBlankAt'>): string | null {
  if (rec.endedAt !== undefined) return 'the session already ended'
  if (rec.parkedAt !== undefined) return 'the session is already parked'
  if (rec.stoppedAt !== undefined) return 'the session is stopped'
  if (rec.attachedAt !== undefined) return 'a terminal is attached to the session'
  if (turnInFlightOf(rec)) return 'a turn is in flight'
  if (!workerPidAlive(rec)) return 'the runner is not alive'
  return null
}

export async function retireConcourseSession(
  sessionId: string,
  by: string,
  roster: { kill(short: string): boolean; door(short: string): RunnerDoor | undefined; has(short: string): { alive: boolean; present: boolean }; expectExit?(short: string, expected: boolean): boolean; onExit?(short: string, listener: () => void): () => void },
  dir?: string,
  opts?: { reason?: string; exitWaitMs?: number; requestStands?: true },
): Promise<ConcourseRetireOutcome> {
  const { quiesceSessionRunner } = await import('../session-seat/sessionSeat.js')
  if (opts?.requestStands !== true) {
    const asked = Object.values(readSessionWorkers(dir)).find(r => r.sessionId === sessionId && r.endedAt === undefined)
    const requested = asked === undefined ? undefined : requestedRetirements.get(asked.runnerId)
    if (asked !== undefined && requested !== undefined && (await requested)) return { outcome: 'parked', runnerId: asked.runnerId }
  }
  const rec = Object.values(readSessionWorkers(dir)).find(r => r.sessionId === sessionId && r.endedAt === undefined)
  if (!rec) return { outcome: 'refused', reason: 'unknown-session', fenced: false }
  const runnerId = rec.runnerId
  const standing = retirementFences.get(runnerId)
  if (standing !== undefined) {
    const result = await standing.demand()
    return result.outcome === 'parked' ? { outcome: 'parked', runnerId } : { outcome: 'refused', runnerId, reason: result.reason, fenced: result.fenced }
  }
  const current = (): ConcourseWorkerRecordV1 | undefined => readSessionWorkers(dir)[runnerId]
  const requestedAt = rec.parkRequestedAt
  let intentSaved = false
  const fence = new RetirementFence({
    request: request => quiesceSessionRunner(runnerId, request, roster),
    refusal: () => {
      const now = current()
      if (now === undefined) return 'the record vanished'
      if (opts?.requestStands === true) {
        if (now.parkRequestedAt === undefined || now.parkRequestedAt !== requestedAt) return 'the park request was withdrawn'
        if (stopOutranksPark(now)) return 'a stop is in progress'
      }
      return retirementRefusal(now)
    },
    persistIntent: async token => {
      await updateConcourseWorkersRidingOut(workers => {
        const w = workers[runnerId]
        if (!w) throw new Error('the record vanished before the intent landed')
        if (w.pid !== rec.pid || w.parkIntent !== undefined) throw new Error('the runner or its park intent changed under the retirement')
        intendPark(w, token, by, opts?.reason)
      }, dir)
      intentSaved = true
    },
    clearIntent: token => {
      if (intentSaved) clearParkIntent(runnerId, token, dir)
    },
    expectExit: expected => {
      roster.expectExit?.(runnerId, expected)
    },
    observeExit: async () => {
      const waitMs = opts?.exitWaitMs ?? RETIREMENT_EXIT_WAIT_MS
      if (waitMs <= 0) return false
      const exited = (): boolean => {
        const seat = roster.has(runnerId)
        const now = current()
        return !seat.alive && !(now !== undefined && workerPidAlive(now))
      }
      if (roster.onExit === undefined) {
        return pollUntil(() => (exited() ? true : undefined), 50, waitMs, () => false)
      }
      const until = Date.now() + waitMs
      let stop: (() => void) | undefined
      try {
        const exitEvent = new Promise<void>(resolve => {
          stop = roster.onExit!(runnerId, () => {
            stop?.()
            resolve()
          })
        })
        if (exited()) return true
        const leftForEvent = until - Date.now()
        if (leftForEvent <= 0) return false
        const waited = await withDeadline(exitEvent.then(() => 'exited' as const), leftForEvent, () => 'timeout' as const)
        if (exited()) return true
        if (waited === 'timeout') return false
        const leftForPoll = until - Date.now()
        if (leftForPoll <= 0) return false
        return pollUntil(() => (exited() ? true : undefined), left => Math.min(50, Math.max(1, left)), leftForPoll, () => false)
      } finally {
        stop?.()
      }
    },
    persistParked: token => {
      let parked: ConcourseWorkerRecordV1 | undefined
      updateConcourseWorkersOrHold(workers => {
        if (parked !== undefined) {
          keepParked(workers, parked)
          return
        }
        const w = workers[runnerId]
        if (!w || w.parkIntent?.token !== token) throw new Error('the park intent changed under the retirement')
        stampParked(w, w.parkIntent.by, w.parkIntent.reason)
        parked = w
      }, dir)
    },
  })
  retirementFences.set(runnerId, fence)
  try {
    const result = await fence.retire(randomUUID().replace(/-/g, ''))
    if (result.outcome === 'parked') return { outcome: 'parked', runnerId }
    if (opts?.requestStands !== true) {
      try {
        updateConcourseWorkers(workers => {
          const w = workers[runnerId]
          if (w && w.parkedAt === undefined) w.parkRefused = { reason: result.reason, at: Date.now(), by }
        }, dir)
      } catch (error) {
        if (!(error instanceof DurablePublishError)) throw error
        logForDebugging(`[concourse] ${runnerId}: the refused park (${result.reason}) was not stamped on its record: ${error.message}`, { level: 'warn' })
      }
    }
    return { outcome: 'refused', runnerId, reason: result.reason, fenced: result.fenced }
  } finally {
    if (retirementFences.get(runnerId) === fence && !fence.fenced) retirementFences.delete(runnerId)
  }
}

export async function completeFencedRetirement(runnerId: string, dir?: string): Promise<boolean> {
  const fence = retirementFences.get(runnerId)
  if (fence !== undefined) {
    if (!fence.fenced) return false
    const result = await fence.reconcileExit()
    if (!fence.fenced && retirementFences.get(runnerId) === fence) retirementFences.delete(runnerId)
    return result.outcome === 'parked'
  }
  let completed = false
  updateConcourseWorkers(workers => {
    const w = workers[runnerId]
    if (!w || w.endedAt !== undefined || w.parkedAt !== undefined || w.parkIntent === undefined) return
    if (workerPidAlive(w)) return
    const intent = w.parkIntent
    stampParked(w, intent.by, intent.reason)
    completed = true
  }, dir)
  return completed
}

export function completeRequestedPark(
  runnerId: string,
  roster: { kill(short: string): boolean } | undefined,
  dir?: string,
): boolean {
  const standing = readSessionWorkers(dir)[runnerId]
  if (!standing || standing.endedAt !== undefined || standing.parkedAt !== undefined || standing.parkRequestedAt === undefined) return false
  let completed = false
  updateConcourseWorkers(workers => {
    const rec = workers[runnerId]
    if (!rec || rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.parkRequestedAt === undefined) return
    if (stopOutranksPark(rec) || rec.parkIntent !== undefined || workerPidAlive(rec)) return
    roster?.kill(rec.runnerId)
    stampParked(rec, rec.parkRequestedBy ?? 'daemon', rec.parkRequestedReason)
    completed = true
  }, dir)
  return completed
}

function stopOutranksPark(rec: Pick<ConcourseWorkerRecordV1, 'stopRequestedAt' | 'stoppedAt'>): boolean {
  return rec.stopRequestedAt !== undefined || rec.stoppedAt !== undefined
}

const requestedRetirements = new Map<string, Promise<boolean>>()

export function retireRequestedPark(
  runnerId: string,
  roster: Parameters<typeof retireConcourseSession>[2],
  dir?: string,
  opts?: { exitWaitMs?: number },
): Promise<boolean> {
  const standing = requestedRetirements.get(runnerId)
  if (standing !== undefined) return standing
  const retirement: Promise<boolean> = retireForRequest(runnerId, roster, dir, opts).finally(() => {
    if (requestedRetirements.get(runnerId) === retirement) requestedRetirements.delete(runnerId)
  })
  requestedRetirements.set(runnerId, retirement)
  return retirement
}

async function retireForRequest(
  runnerId: string,
  roster: Parameters<typeof retireConcourseSession>[2],
  dir?: string,
  opts?: { exitWaitMs?: number },
): Promise<boolean> {
  const rec = readSessionWorkers(dir)[runnerId]
  if (!rec || rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.parkRequestedAt === undefined) return false
  if (stopOutranksPark(rec) || rec.parkIntent !== undefined || retirementFences.has(runnerId) || turnInFlightOf(rec) || !workerPidAlive(rec)) return false
  const retired = await retireConcourseSession(rec.sessionId, rec.parkRequestedBy ?? 'daemon', roster, dir, {
    ...(rec.parkRequestedReason !== undefined ? { reason: rec.parkRequestedReason } : {}),
    ...(opts?.exitWaitMs !== undefined ? { exitWaitMs: opts.exitWaitMs } : {}),
    requestStands: true,
  })
  return retired.outcome === 'parked'
}

export function operatorTookSessionBack(sessionId: string, dir?: string): boolean {
  const standing = Object.values(readSessionWorkers(dir)).find(r => r.sessionId === sessionId && r.endedAt === undefined)
  if (!standing || standing.parkRequestedAt === undefined) return false
  let withdrawn = false
  updateConcourseWorkers(workers => {
    const rec = Object.values(workers).find(r => r.sessionId === sessionId && r.endedAt === undefined)
    if (rec) withdrawn = withdrawTerminalParkRequest(rec)
  }, dir)
  return withdrawn
}

export const HOSTLESS_RUNNER_GRACE_MS = 3_000
const HOSTLESS_FIRST_LOOK_MS = 3_000

type LeftRunnerRecord = ConcourseWorkerRecordV1 & { pid: number; procStart: string }

function mayBeLeftWithoutHost(rec: ConcourseWorkerRecordV1, hosted: (runnerId: string) => boolean): rec is LeftRunnerRecord {
  if (rec.endedAt !== undefined || rec.attachedAt !== undefined || rec.pid === undefined || rec.procStart === undefined) return false
  if (rec.pid <= 1 || rec.pid === process.pid) return false
  return !hosted(rec.runnerId) && isProcessAlive(rec.pid)
}

async function pidsGoneToOthers(left: readonly LeftRunnerRecord[]): Promise<Set<ConcourseWorkerRecordV1>> {
  const strangers = new Set<ConcourseWorkerRecordV1>()
  for (const instant of [true, false]) {
    const alike = left.filter(rec => isProcessStartInstant(rec.procStart) === instant)
    if (alike.length === 0) continue
    const births = await getProcessStartTokensAsync(alike, undefined, HOSTLESS_FIRST_LOOK_MS)
    for (const rec of alike) {
      const birth = births.get(rec.pid)
      if (birth === '' || tokenBinding(rec.procStart, birth) === 'stranger') strangers.add(rec)
    }
  }
  return strangers
}

export async function endRunnersLeftWithoutHost(
  hosted: (runnerId: string) => boolean,
  dir?: string,
  opts?: { graceMs?: number },
): Promise<Array<{ runnerId: string; pid: number }>> {
  const ended: Array<{ runnerId: string; pid: number }> = []
  const records = Object.values(readSessionWorkers(dir))
  const strangers = await pidsGoneToOthers(records.filter((rec): rec is LeftRunnerRecord => mayBeLeftWithoutHost(rec, hosted)))
  for (const rec of records) {
    if (!mayBeLeftWithoutHost(rec, hosted) || strangers.has(rec)) continue
    const pid = rec.pid
    const under = await readProcessTreeUnder(pid)
    if (under === null) {
      logForDebugging(`[daemon] ${rec.runnerId} (pid ${pid}) has no host and is passed over: this daemon stands in its tree or its group, or the process table does not say where this daemon stands`)
      continue
    }
    if (tokenBinding(rec.procStart, await getProcessStartTokenAsync(pid, rec.procStart)) !== 'bound') continue
    await endProcessTree(pid, 'SIGTERM')
    await pollUntil(
      () => (isProcessAlive(pid) || under.some(member => isProcessAlive(member.pid)) ? undefined : true),
      50,
      opts?.graceMs ?? HOSTLESS_RUNNER_GRACE_MS,
      () => false,
    )
    let gone = !isProcessAlive(pid)
    if (!gone) {
      const still = tokenBinding(rec.procStart, await getProcessStartTokenAsync(pid, rec.procStart))
      if (still === 'bound') {
        await endProcessTree(pid, 'SIGKILL')
        gone = !isProcessAlive(pid)
      } else {
        gone = still === 'stranger'
      }
    }
    for (const member of under) {
      if (!isProcessAlive(member.pid)) continue
      if (tokenBinding(member.birth, await readProcessBirth(member.pid)) === 'bound') await endProcessTree(member.pid, 'SIGKILL')
    }
    if (gone) ended.push({ runnerId: rec.runnerId, pid })
  }
  return ended
}

export function pendingParkRequests(dir?: string): string[] {
  return Object.values(readSessionWorkers(dir))
    .filter(r => r.endedAt === undefined && r.parkedAt === undefined && r.parkRequestedAt !== undefined && workerPidAlive(r))
    .map(r => r.runnerId)
}

export interface ConcourseParkAllReceipt {
  parked: string[]
  draining: string[]
  released: string[]
  skipped: string[]
  refused: string[]
}

export function parkAllConcourseSessions(
  by: string,
  roster: { kill(short: string): boolean } | undefined,
  dir?: string,
  opts?: { reason?: string; exceptFocusedByLiveTerminal?: boolean; afterTurn?: boolean },
): ConcourseParkAllReceipt {
  const receipt: ConcourseParkAllReceipt = { parked: [], draining: [], released: [], skipped: [], refused: [] }
  for (const rec of Object.values(readSessionWorkers(dir))) {
    if (rec.endedAt !== undefined || rec.parkedAt !== undefined) continue
    if (rec.stoppedAt !== undefined || rec.attachedAt !== undefined) {
      receipt.skipped.push(rec.runnerId)
      continue
    }
    if (opts?.exceptFocusedByLiveTerminal === true && (heldByThePhone(rec) || terminalsFocusing(rec).some(terminal => terminal !== by))) {
      receipt.skipped.push(rec.runnerId)
      continue
    }
    const out = parkConcourseSession(rec.sessionId, by, roster, dir, {
      ...(opts?.reason !== undefined ? { reason: opts.reason } : {}),
      ...(opts?.afterTurn !== undefined ? { afterTurn: opts.afterTurn } : {}),
    })
    if (out.outcome === 'applied') (out.released ? receipt.released : receipt.parked).push(rec.runnerId)
    else if (out.outcome === 'draining') receipt.draining.push(rec.runnerId)
    else if (out.outcome === 'refused') receipt.refused.push(rec.runnerId)
  }
  return receipt
}
