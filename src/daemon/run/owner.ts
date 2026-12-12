import { pollUntil } from '../../platform/async/deadline.js'
import {
  nameParkRequestReason,
  nextLiveCockpitOwner,
  parkAllConcourseSessions,
  parkConcourseSession,
  readSessionWorkers,
  stampedTerminalPid,
} from '../concourse-workers/concourseWorkers.js'
import type { ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { heldByAWindow, heldByThatWindow, openWindows, recordedWindow, sessionRunsWork } from '../concourse-workers/windowHold.js'
import { readDaemonState, writeDaemonState } from '../control/controlSocket.js'
import { armOwnerPipe, getProcessStartTokenAsync, isProcessAlive, parseOwnerFd, startOwnerWatch } from '../control/ownerWatch.js'
import { decideSessionlessExit } from '../control/sessionlessExit.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { holderLeftAskCause, retireWorkerAsks } from '../session-seat/permissionAsks.js'
import type { DaemonRunState } from './state.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { type HolderThatLeft, PHONE_DOOR_CLOSED, PHONE_UNPAIRED, WINDOW_CLOSED } from '../../engine/message-shapes/turnCut.js'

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

type Leaving = { readonly holder: HolderThatLeft; readonly namesTheWorkItEnds: boolean }

const A_WINDOW_LEFT: Leaving = { holder: WINDOW_CLOSED, namesTheWorkItEnds: false }

function endWhatStillStands(shorts: readonly string[], by: string, roster: DaemonRunState['roster'], left: HolderThatLeft): void {
  for (const rec of stillToPark(shorts)) {
    const ended = parkConcourseSession(rec.sessionId, by, roster ?? undefined, undefined, { afterTurn: false, reason: left.stopped })
    console.error(`[daemon] ${rec.runnerId} did not end its turn when asked — ${ended.outcome === 'applied' ? 'its runner is ended and it parks' : ended.outcome}`)
  }
}

type LetGo = (rec: ConcourseWorkerRecordV1) => boolean

function whatNoWindowHolds(letGo: LetGo, gone: number | undefined): ConcourseWorkerRecordV1[] {
  const windows = openWindows(gone)
  return Object.values(readSessionWorkers()).filter(rec => rec.endedAt === undefined && rec.parkedAt === undefined && rec.stoppedAt === undefined && letGo(rec) && !heldByAWindow(rec, windows, gone))
}

async function stopWhatNoWindowHolds(state: DaemonRunState, by: string, letGo: LetGo, gone: number | undefined, leaving: Leaving): Promise<ConcourseWorkerRecordV1[]> {
  const roster = state.roster
  const left = leaving.holder
  const cut: ConcourseWorkerRecordV1[] = []
  const endedAtWork: ConcourseWorkerRecordV1[] = []
  for (const rec of whatNoWindowHolds(letGo, gone)) {
    const atWork = leaving.namesTheWorkItEnds && sessionRunsWork(rec)
    const parked = parkConcourseSession(rec.sessionId, by, roster ?? undefined, undefined, atWork ? { reason: left.stopped } : undefined)
    if (parked.outcome === 'applied' && atWork) endedAtWork.push(rec)
    if (parked.outcome !== 'draining') continue
    if (nameParkRequestReason(rec.runnerId, left.stopped)) roster?.door(rec.runnerId)?.request(SESSION_VERBS.interrupt.runner.name, { hard: true }).catch(passedOver)
    cut.push(rec)
  }
  const shorts = cut.map(rec => rec.runnerId)
  await parkedWithin(shorts, TURN_CUT_SETTLE_MS)
  endWhatStillStands(shorts, by, roster, left)
  for (const short of shorts) retireWorkerAsks(short, holderLeftAskCause(left))
  return [...endedAtWork, ...cut]
}

const goings = new Map<number | undefined, Promise<ConcourseWorkerRecordV1[]>>()

function aWindowWent(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, signal: string, by = `daemon:${signal}`): Promise<ConcourseWorkerRecordV1[]> {
  const standing = goings.get(gone)
  if (standing !== undefined) return standing
  const left = recordedWindow(gone)
  const going = settleAfterAWindow(state, needs, gone, rec => heldByThatWindow(rec, left), signal, by, A_WINDOW_LEFT).finally(() => goings.delete(gone))
  goings.set(gone, going)
  return going
}

async function settleAfterAWindow(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, letGo: LetGo, signal: string, by: string, leaving: Leaving): Promise<ConcourseWorkerRecordV1[]> {
  const stopped = await stopWhatNoWindowHolds(state, by, letGo, gone, leaving)
  if (state.shuttingDown) return stopped
  const owner = state.currentOwnerPid
  if (state.persist || owner === null || (owner !== gone && isProcessAlive(owner))) return stopped
  if (openWindows(gone).length === 0) stopped.push(...(await stopWhatNoWindowHolds(state, by, () => true, gone, leaving)))
  if (state.shuttingDown) return stopped
  const next = nextLiveCockpitOwner(gone ?? null) ?? openWindows(gone)[0]?.pid
  if (next !== undefined) {
    passOwnership(state, needs, next)
    console.error(`[daemon] the window that owned this daemon (pid ${gone}) is gone (${signal}) — ownership passes to the open window pid ${next}; the daemon stays up`)
    return stopped
  }
  if (state.phoneDoor?.keepsTheDaemon() === true) {
    console.error(`[daemon] no window is open (${signal}) — the phone’s door is open with a phone paired, so the daemon stays up`)
    return stopped
  }
  console.error(`[daemon] ${gone === undefined ? 'no window is open' : `the last window (pid ${gone}) is gone`} (${signal}) — every session is parked and the daemon leaves`)
  needs.shutdown(signal)
  return stopped
}

export type PhoneLetGo = 'idle' | 'door-closed' | 'unpaired'

export async function thePhoneLetGo(state: DaemonRunState, needs: OwnerNeeds, why: PhoneLetGo, sessions: readonly string[]): Promise<ConcourseWorkerRecordV1[]> {
  await goings.get(undefined)?.catch(passedOver)
  const signal = `phone-${why}`
  const by = `daemon:${signal}`
  const letGo: LetGo = rec => sessions.includes(rec.sessionId)
  if (why === 'idle') {
    for (const rec of whatNoWindowHolds(letGo, undefined)) parkConcourseSession(rec.sessionId, by, state.roster ?? undefined)
    return []
  }
  const leaving: Leaving = { holder: why === 'unpaired' ? PHONE_UNPAIRED : PHONE_DOOR_CLOSED, namesTheWorkItEnds: true }
  return state.planeServedByOther !== null ? stopWhatNoWindowHolds(state, by, letGo, undefined, leaving) : settleAfterAWindow(state, needs, undefined, letGo, signal, by, leaving)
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
