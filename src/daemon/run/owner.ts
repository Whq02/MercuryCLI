import { pollUntil } from '../../platform/async/deadline.js'
import {
  nameParkRequestReason,
  nextLiveCockpitOwner,
  parkAllConcourseSessions,
  parkConcourseSession,
  readSessionWorkers,
  stampedTerminalPid,
  WINDOW_CLOSED_REASON,
} from '../concourse-workers/concourseWorkers.js'
import type { ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { heldByAWindow, heldByThatWindow, openWindows, recordedWindow } from '../concourse-workers/windowHold.js'
import { readDaemonState, writeDaemonState } from '../control/controlSocket.js'
import { armOwnerPipe, getProcessStartTokenAsync, isProcessAlive, parseOwnerFd, startOwnerWatch } from '../control/ownerWatch.js'
import { decideSessionlessExit } from '../control/sessionlessExit.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { PHONE_DOOR_CLOSED_ASK_CAUSE, PHONE_UNPAIRED_ASK_CAUSE, retireWorkerAsks, WINDOW_CLOSED_ASK_CAUSE } from '../session-seat/permissionAsks.js'
import type { DaemonRunState } from './state.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const TURN_CUT_SETTLE_MS = 8_000

interface OwnerNeeds {
  shutdown: (signal: string) => void
}

interface SessionlessNeeds {
  liveWorkers: () => { live: number }
  requestShutdown: (signal: string) => void
}

export function markHosted(state: DaemonRunState): void {
  if (!state.sessionless.hosted) state.sessionless = { ...state.sessionless, hosted: true }
}

function passOwnership(state: DaemonRunState, needs: OwnerNeeds, next: number): void {
  state.currentOwnerPid = next
  void readDaemonState()
    .then(rec => (rec && rec.pid === process.pid ? writeDaemonState({ ...rec, ownerPid: next }) : undefined))
    .catch(e => console.error(`[daemon] ownership passed to the live cockpit pid ${next}, but the daemon record was not updated and still names the previous owner: ${errorMessage(e)}`))
  void armOwnerWatch(state, needs, next, false)
}

function stillToPark(shorts: readonly string[]): ConcourseWorkerRecordV1[] {
  const workers = readSessionWorkers()
  return shorts.flatMap(short => workers[short] ?? []).filter(rec => rec.endedAt === undefined && rec.parkedAt === undefined && rec.parkRequestedAt !== undefined)
}

async function parkedWithin(shorts: readonly string[], ms: number): Promise<void> {
  if (shorts.length > 0) await pollUntil(() => (stillToPark(shorts).length === 0 ? true : undefined), 100, ms, () => false)
}

function endWhatStillStands(shorts: readonly string[], by: string, roster: DaemonRunState['roster']): void {
  for (const rec of stillToPark(shorts)) {
    const ended = parkConcourseSession(rec.sessionId, by, roster ?? undefined, undefined, { afterTurn: false, reason: WINDOW_CLOSED_REASON })
    console.error(`[daemon] ${rec.runnerId} did not end its turn when asked — ${ended.outcome === 'applied' ? 'its runner is ended and it parks' : ended.outcome}`)
  }
}

type LetGo = (rec: ConcourseWorkerRecordV1) => boolean

async function stopWhatNoWindowHolds(state: DaemonRunState, by: string, letGo: LetGo, gone: number | undefined, askCause: string): Promise<void> {
  const windows = openWindows(gone)
  const roster = state.roster
  const cut: string[] = []
  for (const rec of Object.values(readSessionWorkers())) {
    if (rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.stoppedAt !== undefined || !letGo(rec) || heldByAWindow(rec, windows, gone)) continue
    if (parkConcourseSession(rec.sessionId, by, roster ?? undefined).outcome !== 'draining') continue
    if (nameParkRequestReason(rec.runnerId, WINDOW_CLOSED_REASON)) roster?.door(rec.runnerId)?.request(SESSION_VERBS.interrupt.runner.name, { hard: true }).catch(passedOver)
    cut.push(rec.runnerId)
  }
  await parkedWithin(cut, TURN_CUT_SETTLE_MS)
  endWhatStillStands(cut, by, roster)
  for (const short of cut) retireWorkerAsks(short, askCause)
}

const goings = new Map<number | undefined, Promise<void>>()

function aWindowWent(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, signal: string, by = `daemon:${signal}`): Promise<void> {
  const standing = goings.get(gone)
  if (standing !== undefined) return standing
  const left = recordedWindow(gone)
  const going = settleAfterAWindow(state, needs, gone, rec => heldByThatWindow(rec, left), signal, by, WINDOW_CLOSED_ASK_CAUSE).finally(() => goings.delete(gone))
  goings.set(gone, going)
  return going
}

async function settleAfterAWindow(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, letGo: LetGo, signal: string, by: string, askCause: string): Promise<void> {
  await stopWhatNoWindowHolds(state, by, letGo, gone, askCause)
  if (state.shuttingDown) return
  const owner = state.currentOwnerPid
  if (state.persist || owner === null || (owner !== gone && isProcessAlive(owner))) return
  if (openWindows(gone).length === 0) await stopWhatNoWindowHolds(state, by, () => true, gone, askCause)
  if (state.shuttingDown) return
  const next = nextLiveCockpitOwner(gone ?? null) ?? openWindows(gone)[0]?.pid
  if (next !== undefined) {
    passOwnership(state, needs, next)
    console.error(`[daemon] the window that owned this daemon (pid ${gone}) is gone (${signal}) — ownership passes to the open window pid ${next}; the daemon stays up`)
    return
  }
  if (state.phoneDoor?.keepsTheDaemon() === true) {
    console.error(`[daemon] no window is open (${signal}) — the phone’s door is open with a phone paired, so the daemon stays up`)
    return
  }
  console.error(`[daemon] ${gone === undefined ? 'no window is open' : `the last window (pid ${gone}) is gone`} (${signal}) — every session is parked and the daemon leaves`)
  needs.shutdown(signal)
}

export type PhoneLetGo = 'idle' | 'door-closed' | 'unpaired'

export async function thePhoneLetGo(state: DaemonRunState, needs: OwnerNeeds, why: PhoneLetGo, sessions: readonly string[]): Promise<void> {
  await goings.get(undefined)?.catch(passedOver)
  const signal = `phone-${why}`
  const askCause = why === 'unpaired' ? PHONE_UNPAIRED_ASK_CAUSE : PHONE_DOOR_CLOSED_ASK_CAUSE
  const letGo: LetGo = rec => sessions.includes(rec.sessionId)
  if (why === 'idle' || state.planeServedByOther !== null) await stopWhatNoWindowHolds(state, `daemon:${signal}`, letGo, undefined, askCause)
  else await settleAfterAWindow(state, needs, undefined, letGo, signal, `daemon:${signal}`, askCause)
}

export function windowLeaves(state: DaemonRunState, needs: OwnerNeeds, by: string): void {
  void aWindowWent(state, needs, stampedTerminalPid(by), 'window-left', by).then(() => {
    if (!state.shuttingDown) parkAllConcourseSessions(by, state.roster ?? undefined, undefined, { exceptFocusedByLiveTerminal: true })
  })
}

export async function armOwnerWatch(state: DaemonRunState, needs: OwnerNeeds, pid: number, withPipe: boolean): Promise<void> {
  state.ownerWatch?.stop()
  state.ownerPipe?.close()
  state.ownerPipe = undefined
  const ownerStartToken = await getProcessStartTokenAsync(pid)
  if (state.shuttingDown || state.currentOwnerPid !== pid) return
  state.ownerWatch = startOwnerWatch({
    ownerPid: pid,
    baselineToken: ownerStartToken,
    log: line => console.error(line),
    onOrphan: why => {
      state.ownerPipe?.close()
      void aWindowWent(state, needs, pid, why)
    },
  })
  if (withPipe) {
    const ownerFd = parseOwnerFd()
    if (ownerFd !== null) {
      state.ownerPipe = armOwnerPipe(ownerFd, () => state.ownerWatch?.ownerPipeClosed(), line => console.error(line))
      if (!state.ownerPipe.armed) {
        console.error(`[daemon] owner pipe not armed (${state.ownerPipe.why ?? 'unknown'}) — the liveness beat and the minute identity probe watch alone`)
      }
    }
  }
}

export function makeSessionlessBeat(state: DaemonRunState, { liveWorkers, requestShutdown }: SessionlessNeeds): () => void {
  let lastHold = ''
  return () => {
    if (state.restartAfterTeardown) return
    const live = liveWorkers().live
    const superseded = state.planeServedByOther !== null && isProcessAlive(state.planeServedByOther.pid)
    const persists = state.persist || state.currentOwnerPid === null || state.phoneDoor?.keepsTheDaemon() === true
    const candidate = live === 0 && state.birthsInFlight === 0 && (state.sessionless.hosted || superseded) && !state.foreground && (superseded || !persists)
    const scheduled = candidate && !superseded ? Object.values(readSessionWorkers()).some(r => r.endedAt === undefined && ((r.schedules?.length ?? 0) > 0 || (r.heldFires?.length ?? 0) > 0)) : false
    const verdict = decideSessionlessExit(state.sessionless, {
      live,
      birthsInFlight: state.birthsInFlight,
      superseded,
      persist: persists,
      foreground: state.foreground,
      scheduled,
      now: Date.now(),
    })
    state.sessionless = verdict.state
    if (!verdict.exit) {
      if (candidate && verdict.hold !== lastHold && !verdict.hold.startsWith('empty for')) {
        lastHold = verdict.hold
        console.error(`[daemon] no session is hosted here — held by: ${verdict.hold}`)
      }
      return
    }
    console.error(`[daemon] ${verdict.why} — shutting down`)
    requestShutdown('sessionless')
  }
}
