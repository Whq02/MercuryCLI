import { readSessionAsks, readSessionFacts, type SessionFactsV1 } from '../../engine/connector/seatProjections.js'
import { sessionFactsFromWire } from '../../engine/connector/seatWire.js'
import { workRowRuns } from '../../engine/connector/workCounts.js'
import { withDeadline } from '../../platform/async/deadline.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { findCanonicalGitRoot } from '../../platform/git/git.js'
import { sessionJobsHolding } from '../../platform/processes/sessionJob.js'
import { sessionJobMaker } from '../../platform/processes/sessionJobName.js'
import { recordedWindows } from '../../sessions/transcripts/concurrentSessions.js'
import { getProjectDir } from '../../sessions/transcripts/sessionStoragePortable.js'
import { getProcessStartInstant, isProcessAlive } from '../control/ownerWatch.js'
import type { RunnerDoor } from '../runner-link/runnerConnection.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { stampedTerminalPid, terminalStampsOf, turnInFlightOf, type ConcourseWorkerRecordV1 } from './record.js'
import { readSessionWorkers } from './store.js'
import { workerPidAlive } from './workerIdentity.js'

export type OpenWindow = { pid: number; folder: string }

const START_CLOCK_SLACK_MS = 2000

type StartOf = (pid: number) => string | null

function startedBy(pid: number, recordedAtMs: number, startOf: StartOf): boolean {
  if (process.platform === 'win32') {
    const jobs = sessionJobsHolding(pid)
    if ('reason' in jobs) return true
    return jobs.names.some(name => {
      const maker = sessionJobMaker(name)
      return maker !== null && maker.pid === pid && maker.madeAtMs <= recordedAtMs + START_CLOCK_SLACK_MS
    })
  }
  const instant = startOf(pid)
  const startedAtMs = instant === null ? Number.NaN : Date.parse(instant)
  return Number.isNaN(startedAtMs) || startedAtMs <= recordedAtMs + START_CLOCK_SLACK_MS
}

export function openWindows(gone: number | undefined, startOf: StartOf = getProcessStartInstant): OpenWindow[] {
  return recordedWindows().filter(window => window.pid !== gone && isProcessAlive(window.pid) && startedBy(window.pid, window.recordedAtMs, startOf))
}

export function recordedWindow(pid: number | undefined): OpenWindow | undefined {
  return recordedWindows().find(window => window.pid === pid)
}

const repositoryOrFolder = (folder: string): string => findCanonicalGitRoot(folder) ?? folder

function onItsProject(window: OpenWindow, workspaceDir: string): boolean {
  const windows = repositoryOrFolder(window.folder)
  const sessions = repositoryOrFolder(workspaceDir)
  try {
    return getProjectDir(windows) === getProjectDir(sessions)
  } catch (error) {
    passedOver(error)
    return windows === sessions
  }
}

export function aWindowIsOn(workspaceDir: string, windows: readonly OpenWindow[]): boolean {
  return windows.some(window => onItsProject(window, workspaceDir))
}

type Held = Pick<ConcourseWorkerRecordV1, 'workspaceId' | 'attachedBy' | 'focusedBy' | 'focusedAlso' | 'phoneHold'>

export function heldByThePhone(rec: Pick<ConcourseWorkerRecordV1, 'phoneHold'>): boolean {
  return rec.phoneHold !== undefined && rec.phoneHold.letGo === undefined && workerPidAlive(rec.phoneHold)
}

type Working = Pick<ConcourseWorkerRecordV1, 'lastDeliveryAt' | 'lastTurnSettledAt' | 'activity'>

export function runsWork(rec: Working, facts: Pick<SessionFactsV1, 'busy' | 'work'> | null): boolean {
  if (turnInFlightOf(rec) || (rec.activity !== undefined && rec.activity.state !== 'idle')) return true
  return facts !== null && (facts.busy || (facts.work ?? []).some(workRowRuns))
}

export function restsWithNothingDue(
  rec: Working & Pick<ConcourseWorkerRecordV1, 'schedules' | 'heldFires'>,
  facts: Pick<SessionFactsV1, 'busy' | 'queue' | 'work' | 'notices'> | null,
  asksStanding: number,
): boolean {
  if (runsWork(rec, facts) || facts === null || facts.queue.length > 0) return false
  if ((rec.schedules?.length ?? 0) > 0 || (rec.heldFires?.length ?? 0) > 0 || asksStanding > 0) return false
  return !(facts.notices ?? []).some(notice => notice.state === 'unread' || notice.state === 'nudged')
}

export function sessionRests(rec: Parameters<typeof restsWithNothingDue>[0] & Pick<ConcourseWorkerRecordV1, 'sessionId'>): boolean {
  return restsWithNothingDue(rec, readSessionFacts(rec.sessionId), readSessionAsks(rec.sessionId)?.asks.length ?? 0)
}

export function sessionRunsWork(rec: Working & Pick<ConcourseWorkerRecordV1, 'sessionId'>): boolean {
  return runsWork(rec, readSessionFacts(rec.sessionId))
}

export type WorkNow = 'runs' | 'nothing' | 'unanswered'

export async function workOfASessionNow(rec: Working & Pick<ConcourseWorkerRecordV1, 'sessionId' | 'pid' | 'procStart'>, session: Pick<RunnerDoor, 'request' | 'closed'> | undefined, withinMs: number): Promise<WorkNow> {
  if (sessionRunsWork(rec)) return 'runs'
  if (session === undefined || session.closed) return workerPidAlive(rec) ? 'unanswered' : 'nothing'
  try {
    const answered = await withDeadline(session.request(SESSION_VERBS.sessionFacts.runner.name, {}), withinMs, () => null)
    const told = answered === null ? null : sessionFactsFromWire(answered)
    if (told === null) return 'unanswered'
    return (told.work ?? []).some(workRowRuns) ? 'runs' : 'nothing'
  } catch (error) {
    passedOver(error)
    return 'unanswered'
  }
}

export function heldByAWindow(rec: Held, windows: readonly OpenWindow[], gone: number | undefined): boolean {
  if (heldByThePhone(rec)) return true
  if (aWindowIsOn(rec.workspaceId, windows)) return true
  return terminalStampsOf(rec).some(stamp => {
    const pid = stampedTerminalPid(stamp)
    return pid !== undefined && pid !== gone && isProcessAlive(pid)
  })
}

export function heldByThatWindow(rec: Held, window: OpenWindow | undefined): boolean {
  if (window === undefined) return true
  return onItsProject(window, rec.workspaceId) || terminalStampsOf(rec).some(stamp => stampedTerminalPid(stamp) === window.pid)
}

export function workingWhereNoWindowStays(gone: number, read: { startOf?: StartOf; interrupted?: string } = {}): number {
  const leaving = recordedWindow(gone)
  const windows = openWindows(gone, read.startOf)
  return Object.values(readSessionWorkers()).filter(rec => rec.sessionId !== read.interrupted && rec.endedAt === undefined && rec.parkedAt === undefined && rec.stoppedAt === undefined && turnInFlightOf(rec) && heldByThatWindow(rec, leaving) && !heldByAWindow(rec, windows, gone)).length
}
