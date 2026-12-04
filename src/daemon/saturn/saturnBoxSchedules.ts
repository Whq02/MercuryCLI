import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, rmdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { daemonHomeStands, ensureDirInDaemonHome, publishInDaemonHome } from '../control/daemonHome.js'
import { daemonDir } from '../control/controlSocket.js'
import {
  mintUnusedId,
  saturnNextFireMs,
  validateSaturnSubmission,
  SATURN_ID_PATTERN,
  SATURN_SCHEDULE_CAP,
  SATURN_HELD_CAP,
  type HeldFireV1,
  type SaturnScheduleV1,
  type ScheduleOpDepsV1,
  type SaturnScheduleSubmissionV1,
} from './saturn.js'
import { sleepSyncMs as sleepSync } from '../../platform/files/file.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { isDirAbsentOnRmdirError, pathEntryKindSync, rideOutHeldFile } from '../../platform/host-os/files.js'
import { DurablePublishError } from '../../platform/substrate/durablePublish.js'

export interface SaturnBoxFileV1 {
  version: 1
  schedules: SaturnScheduleV1[]
  heldFires: HeldFireV1[]
}

export function saturnBoxSchedulesPath(dir: string = daemonDir()): string {
  return join(dir, 'saturn-box-schedules.json')
}

export function boxScheduleProblem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return 'not an object'
  const row = raw as Record<string, unknown>
  if (row.schema !== 1) return 'schema must be 1'
  if (typeof row.id !== 'string' || !SATURN_ID_PATTERN.test(row.id)) return 'id must be eight hex characters'
  const sub = validateSaturnSubmission({ when: row.when, action: row.action, ...(row.modelKey !== undefined ? { modelKey: row.modelKey } : {}), ...(row.note !== undefined ? { note: row.note } : {}) })
  if (!sub.ok) return sub.reason
  if (sub.submission.action.kind !== 'birth') return "the box tier takes 'birth' schedules only"
  const account = row.account as Record<string, unknown> | undefined
  if (typeof account !== 'object' || account === null) return 'every schedule row requires an account object (family + source)'
  if (
    typeof account.family !== 'string' ||
    (account.source !== 'oauth' && account.source !== 'api-key' && account.source !== 'keyless')
  ) {
    return 'account must carry family + source (oauth | api-key | keyless)'
  }
  if (typeof row.createdAt !== 'number' || typeof row.createdBy !== 'string') return 'createdAt/createdBy stamps are required'
  return null
}

const HELD_REASONS = new Set(['sign-in-expired', 'signed-out', 'unreachable', 'rate-limited', 'account-mismatch', 'parked-queued', 'admission-refused'])

export function boxHeldFireProblem(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return 'not an object'
  const row = raw as Record<string, unknown>
  if (typeof row.scheduleId !== 'string' || !SATURN_ID_PATTERN.test(row.scheduleId)) return 'scheduleId must be eight hex characters'
  if (typeof row.dueAt !== 'number' || !Number.isFinite(row.dueAt)) return 'dueAt must be a finite epoch-ms number'
  if (typeof row.reason !== 'string' || !HELD_REASONS.has(row.reason)) return 'reason is not a typed hold reason'
  if (typeof row.heldAt !== 'number' || !Number.isFinite(row.heldAt)) return 'heldAt must be a finite epoch-ms number'
  const env = row.envelope as Record<string, unknown> | undefined
  if (typeof env !== 'object' || env === null) return 'the frozen envelope is required'
  if (env.kind !== 'birth') return "a box envelope replays 'birth' only (the tier's own constraint)"
  if (typeof env.birth !== 'object' || env.birth === null) return 'a birth envelope must carry its spec'
  return null
}

export function readBoxSchedules(dir?: string, forWrite = false): SaturnBoxFileV1 {
  try {
    const raw = JSON.parse(readFileSync(saturnBoxSchedulesPath(dir), 'utf8')) as Partial<SaturnBoxFileV1>
    if (raw?.version !== 1) return { version: 1, schedules: [], heldFires: [] }
    const schedules: SaturnScheduleV1[] = []
    for (const row of Array.isArray(raw.schedules) ? raw.schedules : []) {
      const problem = boxScheduleProblem(row)
      if (problem === null) schedules.push(row as SaturnScheduleV1)
      else logForDebugging(`[saturn] box schedule skipped — ${String((row as { id?: unknown })?.id ?? '?')}: ${problem}`)
    }
    const heldFires: HeldFireV1[] = []
    for (const row of Array.isArray(raw.heldFires) ? raw.heldFires : []) {
      const problem = boxHeldFireProblem(row)
      if (problem === null) heldFires.push(row as HeldFireV1)
      else logForDebugging(`[saturn] box held fire skipped — ${String((row as { scheduleId?: unknown } | null)?.scheduleId ?? '?')}: ${problem}`)
    }
    return { version: 1, schedules, heldFires }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      if (forWrite) throw error
      logForDebugging(`[saturn] box schedules could not be read: ${error instanceof Error ? error.message : String(error)}`, { level: 'error' })
    }
    return { version: 1, schedules: [], heldFires: [] }
  }
}


const BOX_LOCK_WAIT_MS = 500
const BOX_LOCK_STALE_MS = 10_000
const BOX_LOCK_POLL_MS = 10

export function saturnBoxLockPath(dir?: string): string {
  return `${saturnBoxSchedulesPath(dir)}.lock`
}


function withBoxLock<T>(dir: string | undefined, body: () => T): T {
  const lock = saturnBoxLockPath(dir)
  const deadline = Date.now() + BOX_LOCK_WAIT_MS
  for (;;) {
    try {
      mkdirSync(lock)
      break
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        if (!ensureDirInDaemonHome('the box lock', dirname(lock), dir)) return body()
        continue
      }
      if (code !== 'EEXIST') throw e
      let stale = false
      try {
        stale = Date.now() - statSync(lock).mtimeMs > BOX_LOCK_STALE_MS
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        passedOver(error)
        continue
      }
      if (stale || Date.now() >= deadline) {
        logForDebugging(`[saturn] box lock broken ${stale ? '(stale holder)' : '(bounded wait exhausted)'} — proceeding`)
        const kind = pathEntryKindSync(lock)
        try {
          rmdirSync(lock)
        } catch (error) {
          if (!isDirAbsentOnRmdirError(error, kind)) throw error
          passedOver(error)
        }
        continue
      }
      sleepSync(BOX_LOCK_POLL_MS)
    }
  }
  try {
    return body()
  } finally {
    try {
      rmdirSync(lock)
    } catch (error) {
      passedOver(error)
    }
  }
}

function publishBox(file: SaturnBoxFileV1, dir?: string): void {
  if (!daemonHomeStands('the box schedules', dir)) return
  publishInDaemonHome('the box schedules', saturnBoxSchedulesPath(dir), JSON.stringify(file, null, 2), { dir })
}

const isDurablePublishError = (error: unknown): boolean => error instanceof DurablePublishError

function updateBoxOrHold<T>(
  dir: string | undefined,
  mutate: (file: SaturnBoxFileV1) => { changed: boolean; value: T },
): T {
  const pending: { current: { has: true; value: T } | { has: false } } = { current: { has: false } }
  const attempt = (): T =>
    withBoxLock(dir, () => {
      const file = readBoxSchedules(dir, true)
      const res = mutate(file)
      pending.current = { has: true, value: res.value }
      if (res.changed) publishBox(file, dir)
      return res.value
    })
  try {
    return attempt()
  } catch (error) {
    if (!isDurablePublishError(error) || !pending.current.has) throw error
    const value = pending.current.value
    void rideOutHeldFile(attempt, isDurablePublishError, { error }).catch(lost => {
      console.error(`[daemon] ${saturnBoxSchedulesPath(dir)}: a change to the box schedules was held in memory and never saved: ${errorMessage(lost)}`)
    })
    return value
  }
}

export function markBoxScheduleFired(scheduleId: string, firedAt: number, dir?: string): 'marked' | 'missing' {
  return updateBoxOrHold(dir, file => {
    const row = file.schedules.find(s => s.id === scheduleId)
    if (!row) return { changed: false, value: 'missing' }
    row.lastFiredAt = firedAt
    return { changed: true, value: 'marked' }
  })
}

export function spendBoxOneShot(scheduleId: string, dir?: string): 'spent' | 'kept' | 'missing' {
  return updateBoxOrHold(dir, file => {
    const row = file.schedules.find(s => s.id === scheduleId)
    if (!row) return { changed: false, value: 'missing' }
    if (row.when.kind !== 'at') return { changed: false, value: 'kept' }
    file.schedules = file.schedules.filter(s => s.id !== scheduleId)
    return { changed: true, value: 'spent' }
  })
}

export function holdBoxFire(held: HeldFireV1, dir?: string, requireSchedule = false): 'held' | 'already-held' | 'cap' | 'missing' {
  return updateBoxOrHold(dir, file => {
    if (requireSchedule && !file.schedules.some(s => s.id === held.scheduleId)) return { changed: false, value: 'missing' }
    if (file.heldFires.some(h => h.scheduleId === held.scheduleId && h.dueAt === held.dueAt)) return { changed: false, value: 'already-held' }
    if (file.heldFires.length >= SATURN_HELD_CAP) return { changed: false, value: 'cap' }
    file.heldFires = [...file.heldFires, held]
    return { changed: true, value: 'held' }
  })
}


export type BoxWriteOutcome = { ok: true; id: string } | { ok: false; reason: string }

export function addBoxSchedule(
  submission: SaturnScheduleSubmissionV1 | unknown,
  by: string,
  deps: ScheduleOpDepsV1,
  dir?: string,
): BoxWriteOutcome {
  const validated = validateSaturnSubmission(submission)
  if (!validated.ok) return { ok: false, reason: `schedule refused — ${validated.reason}` }
  const sub = validated.submission
  if (sub.action.kind !== 'birth') {
    return { ok: false, reason: "schedule refused — the box tier takes 'birth' schedules only (a fire belongs to a session)" }
  }
  if (sub.modelKey !== undefined && sub.modelKey !== sub.action.birth.modelKey) {
    return { ok: false, reason: 'schedule refused — modelKey must match birth.modelKey (the account preflights the model the birth runs)' }
  }
  const modelKey = sub.action.birth.modelKey
  const derived = deps.deriveAccount(modelKey)
  if (!derived.ok) return { ok: false, reason: `schedule refused — ${derived.reason}` }
  const signOuts = deps.signOutsOf?.(modelKey)
  const action = signOuts !== undefined ? { kind: 'birth' as const, birth: { ...sub.action.birth, modelSignOuts: signOuts } } : sub.action
  const preflightAtWrite = deps.preflight ? deps.preflight(derived.account, saturnNextFireMs(sub.when, Date.now())) : undefined
  const minted: { current: SaturnScheduleV1 | null } = { current: null }
  const retryInsert = (): void => {
    const target = minted.current
    if (target === null) return
    withBoxLock(dir, () => {
      const file = readBoxSchedules(dir, true)
      if (file.schedules.some(s => s.id === target.id)) return
      file.schedules = [...file.schedules, target]
      publishBox(file, dir)
    })
  }
  try {
    return withBoxLock(dir, () => {
      let file: SaturnBoxFileV1
      try {
        file = readBoxSchedules(dir, true)
      } catch (error) {
        return { ok: false, reason: `schedule refused — ${error instanceof Error ? error.message : String(error)}` }
      }
      if (file.schedules.length >= SATURN_SCHEDULE_CAP) {
        return { ok: false, reason: `schedule refused — the box already holds ${SATURN_SCHEDULE_CAP} schedules` }
      }
      const id = mintUnusedId(deps.mintId ?? (() => randomUUID().slice(0, 8)), file.schedules)
      if (id === null) return { ok: false, reason: 'schedule refused — could not mint an unused id' }
      const schedule: SaturnScheduleV1 = {
        schema: 1,
        id,
        when: sub.when,
        action,
        account: derived.account,
        modelKey,
        createdAt: Date.now(),
        createdBy: by,
      }
      if (sub.effort !== undefined) schedule.effort = sub.effort
      if (sub.note !== undefined) schedule.note = sub.note
      if (preflightAtWrite !== undefined) schedule.preflightAtWrite = preflightAtWrite
      const problem = boxScheduleProblem(schedule)
      if (problem !== null) return { ok: false, reason: `schedule refused — ${problem}` }
      minted.current = schedule
      file.schedules = [...file.schedules, schedule]
      publishBox(file, dir)
      return { ok: true, id }
    })
  } catch (error) {
    if (!isDurablePublishError(error) || minted.current === null) throw error
    const id = minted.current.id
    void rideOutHeldFile(retryInsert, isDurablePublishError, { error }).catch(lost => {
      console.error(`[daemon] ${saturnBoxSchedulesPath(dir)}: a new box schedule (${id}) was held in memory and never saved: ${errorMessage(lost)}`)
    })
    return { ok: true, id }
  }
}

export function removeBoxSchedule(scheduleId: string, dir?: string): 'removed' | 'missing' {
  return updateBoxOrHold(dir, file => {
    if (!file.schedules.some(s => s.id === scheduleId) && !file.heldFires.some(h => h.scheduleId === scheduleId)) return { changed: false, value: 'missing' }
    file.schedules = file.schedules.filter(s => s.id !== scheduleId)
    file.heldFires = file.heldFires.filter(h => h.scheduleId !== scheduleId)
    return { changed: true, value: 'removed' }
  })
}

export function setBoxSchedulePaused(scheduleId: string, paused: boolean, dir?: string): 'applied' | 'noop' | 'missing' {
  return updateBoxOrHold(dir, file => {
    const row = file.schedules.find(s => s.id === scheduleId)
    if (row === undefined) return { changed: false, value: 'missing' }
    if ((row.paused === true) === paused) return { changed: false, value: 'noop' }
    if (paused) row.paused = true
    else delete row.paused
    return { changed: true, value: 'applied' }
  })
}

export function refreshBoxScheduleAccount(scheduleId: string, account: SaturnScheduleV1['account'], dir?: string): void {
  updateBoxOrHold(dir, file => {
    const row = file.schedules.find(s => s.id === scheduleId)
    if (row === undefined) return { changed: false, value: undefined }
    row.account = account
    return { changed: true, value: undefined }
  })
}

export function takeBoxHeldFires(keys: Array<{ scheduleId: string; dueAt: number }>, dir?: string): HeldFireV1[] {
  if (keys.length === 0) return []
  const wanted = new Set(keys.map(k => `${k.scheduleId}@${k.dueAt}`))
  return updateBoxOrHold(dir, file => {
    const taken: HeldFireV1[] = []
    const keep: HeldFireV1[] = []
    for (const h of file.heldFires) {
      if (wanted.has(`${h.scheduleId}@${h.dueAt}`)) taken.push(h)
      else keep.push(h)
    }
    if (taken.length === 0) return { changed: false, value: [] }
    file.heldFires = keep
    return { changed: true, value: taken }
  })
}
