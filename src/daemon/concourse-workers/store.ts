import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { daemonHomeStands, publishInDaemonHome } from '../control/daemonHome.js'
import { observeSessionStates } from '../session-seat/sessionStateHooks.js'
import { daemonDir } from '../control/controlSocket.js'
import { type ConcourseWorkerRecordV1, sessionActivityOf, turnInFlightOf } from './record.js'
import { canonicalWorkspaceId } from './admission.js'
import { withDaemonStoreLock } from './storeLock.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { isTransientHeldFileCode, rideOutHeldFile } from '../../platform/host-os/files.js'
import { DurablePublishError, prepareDurablePublish } from '../../platform/substrate/durablePublish.js'
import { defineStore } from '../../platform/substrate/fileStore.js'
import { statFingerprint } from '../../platform/substrate/startupMenu.js'

interface ConcourseWorkerFileV1 {
  version: 1
  workers: Record<string, ConcourseWorkerRecordV1>
}

export function concourseWorkersPath(dir: string = daemonDir()): string {
  return join(dir, 'concourse-workers.json')
}

export function readSessionWorkers(dir?: string): Record<string, ConcourseWorkerRecordV1> {
  const snapshot = readSessionWorkersSnapshot(dir)
  return snapshot.state === 'known' ? snapshot.workers : {}
}

export type SessionWorkersSnapshot =
  | { state: 'known'; workers: Record<string, ConcourseWorkerRecordV1> }
  | { state: 'unavailable' }

function freezeWorkersDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value as Record<string, unknown>)) {
    freezeWorkersDeep(child)
  }
  return value
}

const EMPTY_SESSION_WORKERS: SessionWorkersSnapshot = freezeWorkersDeep({ state: 'known', workers: {} })

const UNAVAILABLE_SESSION_WORKERS: SessionWorkersSnapshot = freezeWorkersDeep({ state: 'unavailable' })

const workersSnapshotMemo = new Map<string, { fp: string; snapshot: SessionWorkersSnapshot; rows?: string; stampedAt?: bigint }>()

function readMutableSessionWorkersFromDisk(
  path: string,
): { kind: 'known'; workers: Record<string, ConcourseWorkerRecordV1> } | { kind: 'absent' } | { kind: 'unavailable'; why: string } | { kind: 'unusable'; why: string } {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as ConcourseWorkerFileV1
    if (!raw || raw.version !== 1 || typeof raw.workers !== 'object' || raw.workers === null || Array.isArray(raw.workers) || Object.values(raw.workers).some(rec => typeof rec !== 'object' || rec === null)) {
      return { kind: 'unusable', why: 'it is not a version 1 session file' }
    }
    const canonical = new Map<string, string>()
    for (const rec of Object.values(raw.workers)) {
      const legacy = rec as ConcourseWorkerRecordV1 & { workerId?: string }
      if (legacy.runnerId === undefined && typeof legacy.workerId === 'string') {
        legacy.runnerId = legacy.workerId
      }
      delete legacy.workerId
      if (typeof rec.workspaceId !== 'string') continue
      const known = canonical.get(rec.workspaceId) ?? canonicalWorkspaceId(rec.workspaceId)
      canonical.set(rec.workspaceId, known)
      rec.workspaceId = known
    }
    return { kind: 'known', workers: raw.workers }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' }
    if (error instanceof SyntaxError) return { kind: 'unusable', why: 'it is not valid JSON' }
    return { kind: 'unavailable', why: code ?? (error instanceof Error ? error.message : String(error)) }
  }
}

export function readSessionWorkersSnapshot(dir?: string): SessionWorkersSnapshot {
  const path = concourseWorkersPath(dir)
  const fp = statFingerprint(path)
  if (fp === null) {
    workersSnapshotMemo.delete(path)
    return UNAVAILABLE_SESSION_WORKERS
  }
  const hit = workersSnapshotMemo.get(path)
  if (hit !== undefined && hit.fp === fp) return hit.snapshot
  if (fp === 'absent') {
    workersSnapshotMemo.set(path, { fp: 'absent', snapshot: EMPTY_SESSION_WORKERS })
    return EMPTY_SESSION_WORKERS
  }
  const parsed = readMutableSessionWorkersFromDisk(path)
  if (parsed.kind === 'absent') {
    workersSnapshotMemo.delete(path)
    return EMPTY_SESSION_WORKERS
  }
  if (parsed.kind === 'unavailable' || parsed.kind === 'unusable') {
    workersSnapshotMemo.delete(path)
    return UNAVAILABLE_SESSION_WORKERS
  }
  const snapshot: SessionWorkersSnapshot = freezeWorkersDeep({ state: 'known', workers: parsed.workers })
  workersSnapshotMemo.set(path, { fp, snapshot })
  return snapshot
}

export function concourseDeltaPath(dir: string = daemonDir()): string {
  return join(dir, 'concourse-delta.json')
}

export interface ConcourseDeltaStampV1 {
  version: 1
  revision: number
  pid: number
  at: number
  rows?: string
}

function decodeConcourseDelta(raw: unknown): ConcourseDeltaStampV1 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const stamp = raw as Partial<ConcourseDeltaStampV1>
  if (stamp.version !== 1 || typeof stamp.revision !== 'number' || typeof stamp.pid !== 'number') return null
  return stamp as ConcourseDeltaStampV1
}

const concourseDeltaStore = defineStore<ConcourseDeltaStampV1, [dir?: string]>({
  name: 'concourse-delta',
  path: (dir?: string) => concourseDeltaPath(dir),
  schemaVersion: 1,
  decode: decodeConcourseDelta,
  empty: () => ({ version: 1, revision: 0, pid: 0, at: 0 }),
  onReadFailure: 'empty',
})

export function subscribeConcourseDelta(cb: () => void, dir?: string): () => void {
  return concourseDeltaStore(dir).subscribe(() => cb(), { immediate: false })
}

let concourseDeltaRevision = 0

function sessionRowsDigest(workers: Record<string, ConcourseWorkerRecordV1>): string {
  const rows = Object.values(workers).map(rec => [rec.runnerId, rec.sessionId, rec.endedAt, rec.attachedAt, rec.pid, rec.procStart, rec.pausedAt, rec.parkIntent, rec.parkedAt, rec.stoppedAt, rec.schedules, rec.heldFires])
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 24)
}

function deltaContents(workers: Record<string, ConcourseWorkerRecordV1>): string {
  return `${JSON.stringify({ version: 1, revision: ++concourseDeltaRevision, pid: process.pid, at: Date.now(), rows: sessionRowsDigest(workers) } satisfies ConcourseDeltaStampV1)}\n`
}

function stampConcourseDelta(workers: Record<string, ConcourseWorkerRecordV1>, dir?: string): void {
  try {
    if (!daemonHomeStands('the delta stamp', dir)) return
    publishInDaemonHome('the delta stamp', concourseDeltaPath(dir), deltaContents(workers), { dir })
  } catch (error) {
    passedOver(error)
  }
}

function writtenAt(path: string): bigint | null {
  try {
    return statSync(path, { bigint: true }).mtimeNs
  } catch (error) {
    passedOver(error)
    return null
  }
}

function stampedRows(dir?: string): string | null {
  try {
    const rows = decodeConcourseDelta(JSON.parse(readFileSync(concourseDeltaPath(dir), 'utf8')))?.rows
    return typeof rows === 'string' ? rows : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function readSessionRowsSnapshot(dir?: string): SessionWorkersSnapshot {
  const path = concourseWorkersPath(dir)
  const stampedAt = writtenAt(concourseDeltaPath(dir))
  const recordsAt = writtenAt(path)
  if (stampedAt === null || recordsAt === null || stampedAt < recordsAt) return readSessionWorkersSnapshot(dir)
  const held = workersSnapshotMemo.get(path)
  if (held?.rows !== undefined && held.stampedAt === stampedAt) return held.snapshot
  const rows = stampedRows(dir)
  if (rows !== null && held?.rows === rows) {
    held.stampedAt = stampedAt
    return held.snapshot
  }
  const snapshot = readSessionWorkersSnapshot(dir)
  const fresh = workersSnapshotMemo.get(path)
  if (rows !== null && fresh?.snapshot === snapshot) {
    fresh.rows = rows
    fresh.stampedAt = stampedAt
  }
  return snapshot
}

function workersContents(workers: Record<string, ConcourseWorkerRecordV1>): string {
  return `${JSON.stringify({ version: 1, workers } satisfies ConcourseWorkerFileV1, null, 1)}\n`
}
function publishConcourseWorkers(workers: Record<string, ConcourseWorkerRecordV1>, dir?: string): void {
  for (const rec of Object.values(workers)) {
    if (rec.activity === undefined) rec.activity = sessionActivityOf(turnInFlightOf(rec), undefined, 0, rec.lastTurnSettledAt ?? null)
    if (rec.endedAt !== undefined || rec.stoppedAt !== undefined || rec.parkedAt !== undefined || (rec.crash !== undefined && !rec.crash.respawning)) {
      rec.activity = sessionActivityOf(false, [], 0, rec.activity.lastTurnAt)
    }
  }
  if (!daemonHomeStands('the session records', dir)) return
  const path = concourseWorkersPath(dir)
  const text = workersContents(workers)
  if (publishInDaemonHome('the session records', path, text, { dir }) === 'published') sessionRecordsLastPublished.set(path, text)
  stampConcourseDelta(workers, dir)
}

const sessionRecordsLastPublished = new Map<string, string>()

type TurnTime = { readonly runner: ConcourseWorkerRecordV1; readonly at: number }
type Times = Map<string, TurnTime>
const activityWrites = new Map<string, { pending: Times; landed: Promise<void> }>()

function applyTime(rec: ConcourseWorkerRecordV1 | undefined, { runner, at }: TurnTime): boolean {
  if (!rec || rec.sessionId !== runner.sessionId || rec.spawnedAt !== runner.spawnedAt || rec.pid !== runner.pid || rec.procStart !== runner.procStart) return false
  if (rec.endedAt !== undefined || rec.parkedAt !== undefined || rec.stoppedAt !== undefined || rec.activity?.state !== 'working') return false
  if (rec.lastDeliveryAt !== runner.lastDeliveryAt || rec.lastTurnSettledAt !== runner.lastTurnSettledAt || (rec.activity.lastTurnAt !== null && rec.activity.lastTurnAt >= at)) return false
  rec.activity.lastTurnAt = at
  return true
}

function applyTimes(workers: ConcourseWorkerFileV1['workers'], times: Times): boolean {
  let changed = false
  for (const [short, time] of times) if (applyTime(workers[short], time)) changed = true
  return changed
}

async function publishTimes(path: string, batch: Times, dir?: string): Promise<'done' | 'changed'> {
  const before = statFingerprint(path)
  if (before === null || before === 'absent' || !daemonHomeStands('the session records', dir)) return 'done'
  const fresh = readMutableSessionWorkersFromDisk(path)
  if (fresh.kind !== 'known' || !applyTimes(fresh.workers, batch)) return 'done'
  const text = workersContents(fresh.workers)
  const options = { mode: 0o600, parent: 'must-stand' } as const
  const records = await prepareDurablePublish(path, text, options)
  try {
    if (statFingerprint(path) !== before) return 'changed'
    const stamp = await prepareDurablePublish(concourseDeltaPath(dir), deltaContents(fresh.workers), options).catch(passedOver)
    try {
      const current = withDaemonStoreLock('the session records', path, dir, ({ homeGone, assertStillHeld }) => {
        if (homeGone || statFingerprint(path) !== before) return false
        assertStillHeld()
        records.publish()
        sessionRecordsLastPublished.set(path, text)
        try { stamp?.publish() } catch (error) { passedOver(error) }
        return true
      })
      if (!current) return 'changed'
      observeSessionStates(fresh.workers)
      return 'done'
    } finally {
      stamp?.discard()
    }
  } finally {
    records.discard()
  }
}

async function writeActivityTimes(path: string, pending: Times, dir?: string): Promise<void> {
  try {
    while (pending.size > 0) {
      const batch = new Map(pending)
      try {
        if (await publishTimes(path, batch, dir) === 'changed') continue
      } catch (error) {
        passedOver(error)
      }
      for (const [short, time] of batch) if (pending.get(short) === time) pending.delete(short)
    }
  } finally {
    activityWrites.delete(path)
  }
}

export function noteWorkingTime(runner: ConcourseWorkerRecordV1, at: number, dir?: string): void {
  const path = concourseWorkersPath(dir)
  const time = { runner, at }
  if (sessionRecordsInFlight?.path === path) {
    applyTime(sessionRecordsInFlight.workers[runner.runnerId], time)
    return
  }
  let write = activityWrites.get(path)
  if (!write) {
    const pending: Times = new Map()
    write = { pending, landed: Promise.resolve().then(() => writeActivityTimes(path, pending, dir)) }
    activityWrites.set(path, write)
  }
  write.pending.set(runner.runnerId, time)
}

export async function drainActivityTimes(): Promise<void> {
  while (activityWrites.size > 0) await Promise.all([...activityWrites.values()].map(write => write.landed))
}

const unstampedRunnerPids = new Map<string, Map<string, { pid: number; procStart?: string }>>()

export function rememberUnstampedRunnerPid(runnerId: string, fields: { pid?: number; procStart?: string }, dir?: string): void {
  if (fields.pid === undefined) return
  const path = concourseWorkersPath(dir)
  const pending = unstampedRunnerPids.get(path) ?? new Map<string, { pid: number; procStart?: string }>()
  pending.set(runnerId, { pid: fields.pid, ...(fields.procStart !== undefined ? { procStart: fields.procStart } : {}) })
  unstampedRunnerPids.set(path, pending)
}

function stampRememberedRunnerPids(path: string, workers: Record<string, ConcourseWorkerRecordV1>): void {
  const pending = unstampedRunnerPids.get(path)
  if (pending === undefined) return
  const { workerPidAlive } = require('./workerIdentity.js') as typeof import('./workerIdentity.js')
  for (const [runnerId, fields] of pending) {
    const rec = workers[runnerId]
    if (rec === undefined || rec.endedAt !== undefined || !workerPidAlive(fields)) continue
    rec.pid = fields.pid
    if (fields.procStart !== undefined) rec.procStart = fields.procStart
    else delete rec.procStart
    rec.lastLiveAt = Date.now()
  }
}

function liveSessionRecordsLastPublished(path: string): Record<string, ConcourseWorkerRecordV1> {
  const text = sessionRecordsLastPublished.get(path)
  if (text === undefined) return {}
  const { workerPidAlive } = require('./workerIdentity.js') as typeof import('./workerIdentity.js')
  const held = (JSON.parse(text) as ConcourseWorkerFileV1).workers
  stampRememberedRunnerPids(path, held)
  const live: Record<string, ConcourseWorkerRecordV1> = {}
  for (const [runnerId, rec] of Object.entries(held)) {
    if (rec.endedAt === undefined && (rec.attachedAt !== undefined || workerPidAlive(rec))) live[runnerId] = rec
  }
  return live
}

let sessionRecordsInFlight: { path: string; workers: Record<string, ConcourseWorkerRecordV1> } | null = null

const sessionRecordsUnread = new Map<string, { why: string; refused: number }>()

class SessionRecordsUnread extends Error {
  constructor(message: string, readonly why: string) {
    super(message)
  }
}

function sessionRecordsRefusal(path: string, why: string): Error {
  const unread = sessionRecordsUnread.get(path)
  if (unread === undefined || unread.why !== why) {
    console.error(`[daemon] ${path}: the session records are there and could not be read (${why}), so changes to them are refused and the file is left as it stands — make it readable, or move it away and the next change writes a new one`)
  }
  sessionRecordsUnread.set(path, { why, refused: (unread?.refused ?? 0) + 1 })
  return new SessionRecordsUnread(`the session records at ${path} were not updated: the file is there and could not be read (${why}); nothing was written`, why)
}

export function unreadSessionRecordsRefusal(dir?: string): Error | null {
  const path = concourseWorkersPath(dir)
  const fresh = readMutableSessionWorkersFromDisk(path)
  return fresh.kind === 'unavailable' ? sessionRecordsRefusal(path, fresh.why) : null
}

const sessionRecordsUnwritten = new Set<string>()

export function unwrittenSessionRecordsRefusal(dir?: string): Error | null {
  const path = concourseWorkersPath(dir)
  const fresh = readMutableSessionWorkersFromDisk(path)
  if (fresh.kind === 'unavailable') return sessionRecordsRefusal(path, fresh.why)
  if (fresh.kind !== 'unusable' && !sessionRecordsUnwritten.has(path)) return null
  try {
    updateConcourseWorkers(() => {}, dir)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

function keepUnusedSessionRecordsAside(path: string, why: string): Record<string, ConcourseWorkerRecordV1> {
  const { keepDamagedFileAsideSync } = require('../../platform/substrate/storeRecovery.js') as typeof import('../../platform/substrate/storeRecovery.js')
  let aside: string
  try {
    aside = keepDamagedFileAsideSync({ store: 'concourse-workers', path, reason: why, by: 'rename', asideAt: stamp => `${path}.corrupt.${stamp}` })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))
    throw new Error(`the session records at ${path} were not updated: the file could not be used (${why}) and could not be kept aside (${code}); nothing was written`)
  }
  const live = liveSessionRecordsLastPublished(path)
  const held = Object.keys(live)
  console.error(
    held.length === 0
      ? `[daemon] ${path}: the session records could not be used (${why}); the file is kept aside at ${aside} as it stood, and the new file starts with no session, no live session's record being held in memory; what the file held is in the kept file only`
      : `[daemon] ${path}: the session records could not be used (${why}); the file is kept aside at ${aside} as it stood, and the new file starts from the records held in memory of the ${held.length} live session(s) (${held.join(', ')}); what the file held of any other session is in the kept file only`,
  )
  return live
}

function noteSessionRecordsRead(path: string): void {
  const unread = sessionRecordsUnread.get(path)
  if (unread === undefined) return
  sessionRecordsUnread.delete(path)
  console.error(`[daemon] ${path}: the session records read again; changes to them were refused ${unread.refused} time(s) meanwhile`)
}

export function updateConcourseWorkers(
  mutate: (workers: Record<string, ConcourseWorkerRecordV1>) => void,
  dir?: string,
): Record<string, ConcourseWorkerRecordV1> {
  const path = concourseWorkersPath(dir)
  if (sessionRecordsInFlight !== null && sessionRecordsInFlight.path === path) {
    mutate(sessionRecordsInFlight.workers)
    return sessionRecordsInFlight.workers
  }
  sessionRecordsUnwritten.add(path)
  const workers = withDaemonStoreLock('the session records', path, dir, ({ assertStillHeld }) => {
    const fresh = readMutableSessionWorkersFromDisk(path)
    if (fresh.kind === 'unavailable') throw sessionRecordsRefusal(path, fresh.why)
    const next = fresh.kind === 'known' ? fresh.workers : fresh.kind === 'unusable' ? keepUnusedSessionRecordsAside(path, fresh.why) : {}
    if (fresh.kind === 'known') stampRememberedRunnerPids(path, next)
    noteSessionRecordsRead(path)
    const pending = activityWrites.get(path)?.pending
    if (pending) applyTimes(next, pending)
    const outer = sessionRecordsInFlight
    sessionRecordsInFlight = { path, workers: next }
    try {
      mutate(next)
    } finally {
      sessionRecordsInFlight = outer
    }
    assertStillHeld()
    publishConcourseWorkers(next, dir)
    pending?.clear()
    return next
  })
  sessionRecordsUnwritten.delete(path)
  unstampedRunnerPids.delete(path)
  observeSessionStates(workers)
  return workers
}

const isDurablePublishError = (error: unknown): boolean => error instanceof DurablePublishError

const isHeldRecordsFile = (error: unknown): boolean => isDurablePublishError(error) || (error instanceof SessionRecordsUnread && isTransientHeldFileCode(error.why))

export async function updateConcourseWorkersRidingOut(
  mutate: (workers: Record<string, ConcourseWorkerRecordV1>) => void,
  dir?: string,
): Promise<void> {
  await rideOutHeldFile(() => updateConcourseWorkers(mutate, dir), isHeldRecordsFile)
}

export async function unwrittenSessionRecordsRefusalRidingOut(dir?: string): Promise<Error | null> {
  try {
    await rideOutHeldFile(() => {
      const refusal = unwrittenSessionRecordsRefusal(dir)
      if (refusal !== null) throw refusal
    }, isHeldRecordsFile)
    return null
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

export function updateConcourseWorkersOrHold(
  mutate: (workers: Record<string, ConcourseWorkerRecordV1>) => void,
  dir?: string,
): void {
  try {
    updateConcourseWorkers(mutate, dir)
  } catch (error) {
    if (!isDurablePublishError(error)) throw error
    void rideOutHeldFile(() => updateConcourseWorkers(mutate, dir), isDurablePublishError, { error }).catch(lost => {
      console.error(`[daemon] ${concourseWorkersPath(dir)}: a change to the session records was held in memory and never saved, so the records keep what they said before it: ${errorMessage(lost)}`)
    })
  }
}
