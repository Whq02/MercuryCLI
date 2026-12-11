import { pollUntil } from '../../platform/async/deadline.js'
import {
  nameParkRequestReason,
  nextLiveCockpitOwner,
  parkAllConcourseSessions,
  parkConcourseSession,
  readSessionWorkers,
  stampedTerminalPid,
  turnInFlightOf,
  WINDOW_CLOSED_REASON,
  writingItsNote,
} from '../concourse-workers/concourseWorkers.js'
import type { ConcourseWorkerRecordV1 } from '../concourse-workers/record.js'
import { heldByAWindow, heldByThatWindow, openWindows, recordedWindow, type OpenWindow } from '../concourse-workers/windowHold.js'
import { readDaemonState, writeDaemonState } from '../control/controlSocket.js'
import { armOwnerPipe, getProcessStartTokenAsync, isProcessAlive, parseOwnerFd, startOwnerWatch } from '../control/ownerWatch.js'
import { decideSessionlessExit } from '../control/sessionlessExit.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { retireWorkerAsks, WINDOW_CLOSED_ASK_CAUSE } from '../session-seat/permissionAsks.js'
import { HANDOFF_EXIT_BUDGET_MS } from '../../sessions/mneme/exitHandoff.js'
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

function endWhatStillStands(shorts: readonly string[], by: string, roster: DaemonRunState['roster'], reason: string | undefined, late: string): void {
  for (const rec of stillToPark(shorts)) {
    const ended = parkConcourseSession(rec.sessionId, by, roster ?? undefined, undefined, { afterTurn: false, ...(reason === undefined ? {} : { reason }) })
    console.error(`[daemon] ${rec.runnerId} ${late} — ${ended.outcome === 'applied' ? 'its runner is ended and it parks' : ended.outcome}`)
  }
}

async function parkWhenItsNoteIsWritten(writers: ReadonlyArray<{ runnerId: string; sessionId: string }>, by: string, roster: DaemonRunState['roster']): Promise<void> {
  if (writers.length === 0) return
  const written = await pollUntil(() => (writers.every(writer => !writingItsNote(writer.sessionId)) ? true : undefined), 100, HANDOFF_EXIT_BUDGET_MS, () => false)
  endWhatStillStands(writers.map(writer => writer.runnerId), by, roster, undefined, written ? 'left its note for the next session' : 'did not finish its note for the next session in time')
}

async function stopWhatNoWindowHolds(state: DaemonRunState, by: string, left: OpenWindow | undefined, gone: number | undefined): Promise<void> {
  const windows = openWindows(gone)
  const roster = state.roster
  const cut: string[] = []
  const writingNotes: Array<{ runnerId: string; sessionId: string }> = []
  for (const rec of Object.values(readSessionWorkers())) {
    if (rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.stoppedAt !== undefined || !heldByThatWindow(rec, left) || heldByAWindow(rec, windows, gone)) continue
    const working = turnInFlightOf(rec)
    if (parkConcourseSession(rec.sessionId, by, roster ?? undefined).outcome !== 'draining') continue
    if (!working) {
      writingNotes.push({ runnerId: rec.runnerId, sessionId: rec.sessionId })
      continue
    }
    if (nameParkRequestReason(rec.runnerId, WINDOW_CLOSED_REASON)) roster?.door(rec.runnerId)?.request(SESSION_VERBS.interrupt.runner.name, { hard: true }).catch(passedOver)
    cut.push(rec.runnerId)
  }
  const notesWritten = parkWhenItsNoteIsWritten(writingNotes, by, roster)
  await parkedWithin(cut, TURN_CUT_SETTLE_MS)
  endWhatStillStands(cut, by, roster, WINDOW_CLOSED_REASON, 'did not end its turn when asked')
  for (const short of cut) retireWorkerAsks(short, WINDOW_CLOSED_ASK_CAUSE)
  await notesWritten
}

const goings = new Map<number | undefined, Promise<void>>()

function aWindowWent(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, signal: string, by = `daemon:${signal}`): Promise<void> {
  const standing = goings.get(gone)
  if (standing !== undefined) return standing
  const going = settleAfterAWindow(state, needs, gone, recordedWindow(gone), signal, by).finally(() => goings.delete(gone))
  goings.set(gone, going)
  return going
}

async function settleAfterAWindow(state: DaemonRunState, needs: OwnerNeeds, gone: number | undefined, left: OpenWindow | undefined, signal: string, by: string): Promise<void> {
  await stopWhatNoWindowHolds(state, by, left, gone)
  if (state.shuttingDown) return
  const owner = state.currentOwnerPid
  if (state.persist || owner === null || (owner !== gone && isProcessAlive(owner))) return
  if (openWindows(gone).length === 0) await stopWhatNoWindowHolds(state, by, undefined, gone)
  if (state.shuttingDown) return
  const next = nextLiveCockpitOwner(gone ?? null) ?? openWindows(gone)[0]?.pid
  if (next !== undefined) {
    passOwnership(state, needs, next)
    console.error(`[daemon] the window that owned this daemon (pid ${gone}) is gone (${signal}) — ownership passes to the open window pid ${next}; the daemon stays up`)
    return
  }
  console.error(`[daemon] the last window (pid ${gone}) is gone (${signal}) — every session is parked and the daemon leaves`)
  needs.shutdown(signal)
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
    const candidate = live === 0 && state.birthsInFlight === 0 && (state.sessionless.hosted || superseded) && !state.foreground && (superseded || !(state.persist || state.currentOwnerPid === null))
    const scheduled = candidate && !superseded ? Object.values(readSessionWorkers()).some(r => r.endedAt === undefined && ((r.schedules?.length ?? 0) > 0 || (r.heldFires?.length ?? 0) > 0)) : false
    const verdict = decideSessionlessExit(state.sessionless, {
      live,
      birthsInFlight: state.birthsInFlight,
      superseded,
      persist: state.persist || state.currentOwnerPid === null,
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
