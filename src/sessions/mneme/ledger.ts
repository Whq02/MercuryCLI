import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, type Stats } from 'node:fs'
import { uptime } from 'node:os'
import { dirname, join } from 'node:path'
import { LRUCache } from 'lru-cache'
import { daemonDir } from '../../daemon/control/controlSocket.js'
import { getProcessStartToken, isProcessAlive } from '../../daemon/control/ownerWatch.js'
import { parseProcessStartToken } from '../../daemon/process-sweep/processSweep.js'
import { askWorkerPidStarts, workerPidAlive } from '../../daemon/concourse-workers/workerIdentity.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { lineagePath, mnemeProjectKeyFor } from './paths.js'
import { clearMnemeUnread, recordMnemeUnread } from './mnemeUnread.js'
import type { LedgerEntry, LiveSession } from './types.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { syncStartTokenSupported } from '../../platform/host-os/processes.js'

const LEDGER_FILES_CAP = 300
export const HANDOFF_TEXT_CAP = 8000

export function ledgerClock(): string {
  return new Date(Date.now()).toISOString()
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

function asEntry(raw: unknown): LedgerEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const row = raw as Record<string, unknown>
  if (typeof row.ordinal !== 'number' || !Number.isInteger(row.ordinal) || row.ordinal < 1) return null
  if (typeof row.sessionId !== 'string' || row.sessionId === '') return null
  if (typeof row.startedAt !== 'string') return null
  if (!Array.isArray(row.engines)) return null
  const engines: LedgerEntry['engines'] = []
  for (const engine of row.engines) {
    if (typeof engine !== 'object' || engine === null) return null
    const { model, at } = engine as Record<string, unknown>
    if (typeof model !== 'string' || typeof at !== 'string') return null
    engines.push({ model, at })
  }
  let handoff: LedgerEntry['handoff'] = null
  if (row.handoff !== null && row.handoff !== undefined) {
    if (typeof row.handoff !== 'object') return null
    const { text, at, workedAfter } = row.handoff as Record<string, unknown>
    if (typeof text !== 'string' || typeof at !== 'string') return null
    handoff = { text, at, ...(workedAfter === true ? { workedAfter } : {}) }
  }
  return {
    ordinal: row.ordinal,
    sessionId: row.sessionId,
    startedAt: row.startedAt,
    endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
    ...(row.askedAt === null || typeof row.askedAt === 'string' ? { askedAt: row.askedAt } : {}),
    engines,
    rulings: isStringList(row.rulings) ? row.rulings : [],
    retained: isStringList(row.retained) ? row.retained : [],
    corrected: isStringList(row.corrected) ? row.corrected : [],
    files: isStringList(row.files) ? row.files : [],
    outcome: typeof row.outcome === 'string' ? row.outcome : null,
    handoff,
    ...(typeof row.pid === 'number' && Number.isInteger(row.pid) && row.pid > 0 ? { pid: row.pid } : {}),
    ...(typeof row.pidAt === 'string' && Number.isFinite(Date.parse(row.pidAt)) ? { pidAt: row.pidAt } : {}),
  }
}

const PID_CLAIM_GRACE_MS = 5 * 60 * 1000

function rowProcessAlive(entry: LedgerEntry): boolean | null {
  if (entry.pid === undefined) return null
  if (!isProcessAlive(entry.pid)) return false
  if (entry.pidAt === undefined || !syncStartTokenSupported()) return true
  const token = getProcessStartToken(entry.pid)
  if (token === null) return true
  if (token === '') return false
  const started = parseProcessStartToken(token)
  const claimed = Date.parse(entry.pidAt)
  if (!Number.isFinite(started) || !Number.isFinite(claimed)) return true
  return started <= claimed + PID_CLAIM_GRACE_MS
}

interface LedgerFile {
  entries: LedgerEntry[]
  skipped: number
}

interface LedgerRead {
  stamp: string
  bySession: Map<string, LedgerEntry>
  skipped: number
}

const ledgerReads = new LRUCache<string, LedgerRead>({ max: 4 })

const stampOf = (stat: Stats): string => `${stat.ino}:${stat.mtimeMs}:${stat.size}`

function parseLedger(fd: number): LedgerRead {
  const raw = readFileSync(fd)
  const stat = fstatSync(fd)
  const bySession = new Map<string, LedgerEntry>()
  let skipped = 0
  for (const line of raw.toString('utf8').split('\n')) {
    if (line.trim() === '') continue
    let entry: LedgerEntry | null = null
    try {
      entry = asEntry(JSON.parse(line))
    } catch {
      entry = null
    }
    if (entry === null) {
      skipped++
      continue
    }
    bySession.delete(entry.sessionId)
    bySession.set(entry.sessionId, entry)
  }
  return { stamp: stat.size === raw.length ? stampOf(stat) : '', bySession, skipped }
}

function ledgerOf(projectKey: string): LedgerRead | null {
  const path = lineagePath(projectKey)
  let read: LedgerRead
  try {
    const known = ledgerReads.get(path)
    if (known !== undefined && known.stamp === stampOf(statSync(path))) {
      read = known
    } else {
      const fd = openSync(path, 'r')
      try {
        read = parseLedger(fd)
      } finally {
        closeSync(fd)
      }
      ledgerReads.set(path, read)
    }
  } catch (error) {
    ledgerReads.delete(path)
    if (isENOENT(error)) {
      clearMnemeUnread(path)
    } else {
      recordMnemeUnread(path, error)
      logForDebugging(`lineage ledger unreadable at ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
    passedOver(error)
    return null
  }
  clearMnemeUnread(path)
  if (read.skipped > 0) logForDebugging(`lineage ledger for ${projectKey}: ${read.skipped} unreadable line(s) skipped`)
  return read
}

function readLedgerFile(projectKey: string): LedgerFile {
  const read = ledgerOf(projectKey)
  if (read === null) return { entries: [], skipped: 0 }
  const entries = [...read.bySession.values()]
  entries.sort((a, b) => a.ordinal - b.ordinal)
  return { entries, skipped: read.skipped }
}

export function readLedger(projectKey: string): LedgerEntry[] {
  return readLedgerFile(projectKey).entries
}

export function ledgerEntryOf(projectKey: string, sessionId: string): LedgerEntry | null {
  return ledgerOf(projectKey)?.bySession.get(sessionId) ?? null
}

function appendLine(projectKey: string, entry: LedgerEntry): void {
  const path = lineagePath(projectKey)
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'a+')
  try {
    const before = fstatSync(fd)
    const size = before.size
    const last = Buffer.alloc(1)
    const separator = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10 ? '\n' : ''
    const line = `${separator}${JSON.stringify(entry)}\n`
    appendFileSync(fd, line, 'utf8')
    const known = ledgerReads.get(path)
    if (known === undefined || known.stamp !== stampOf(before)) return
    const after = fstatSync(fd)
    if (after.size !== size + Buffer.byteLength(line)) return
    known.bySession.delete(entry.sessionId)
    known.bySession.set(entry.sessionId, entry)
    known.stamp = stampOf(after)
  } finally {
    closeSync(fd)
  }
}

function update(projectKey: string, sessionId: string, change: (entry: LedgerEntry, now: string) => LedgerEntry | null): LedgerEntry | null {
  const current = ledgerEntryOf(projectKey, sessionId)
  if (current === null) return null
  const next = change(current, ledgerClock())
  if (next === null) return current
  try {
    appendLine(projectKey, next)
  } catch (error) {
    logForDebugging(`lineage ledger write failed for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    return current
  }
  return next
}

export function openEntry(projectKey: string, session: { sessionId: string; model: string }): LedgerEntry {
  const existing = ledgerEntryOf(projectKey, session.sessionId)
  const now = ledgerClock()
  const entry: LedgerEntry =
    existing !== null
      ? {
          ...existing,
          endedAt: null,
          outcome: null,
          engines:
            existing.engines[existing.engines.length - 1]?.model === session.model
              ? existing.engines
              : [...existing.engines, { model: session.model, at: now }],
          pid: process.pid,
          pidAt: now,
        }
      : {
          ordinal: readLedger(projectKey).length + 1,
          sessionId: session.sessionId,
          startedAt: now,
          endedAt: null,
          askedAt: null,
          engines: [{ model: session.model, at: now }],
          rulings: [],
          retained: [],
          corrected: [],
          files: [],
          outcome: null,
          handoff: null,
          pid: process.pid,
          pidAt: now,
        }
  appendLine(projectKey, entry)
  return entry
}

export function recordEngine(projectKey: string, sessionId: string, model: string): LedgerEntry | null {
  return update(projectKey, sessionId, (entry, now) => {
    if (entry.engines[entry.engines.length - 1]?.model === model) return null
    return { ...entry, engines: [...entry.engines, { model, at: now }] }
  })
}

export function recordRuling(projectKey: string, sessionId: string, rulingId: string): LedgerEntry | null {
  return update(projectKey, sessionId, entry => (entry.rulings.includes(rulingId) ? null : { ...entry, rulings: [...entry.rulings, rulingId] }))
}

export function recordFact(projectKey: string, sessionId: string, factId: string, kind: 'retained' | 'corrected'): LedgerEntry | null {
  return update(projectKey, sessionId, entry => {
    const list = entry[kind]
    if (list.includes(factId)) return null
    return { ...entry, [kind]: [...list, factId] }
  })
}

export function recordFile(projectKey: string, sessionId: string, path: string): LedgerEntry | null {
  return update(projectKey, sessionId, entry => {
    if (entry.files.includes(path) || entry.files.length >= LEDGER_FILES_CAP) return null
    return { ...entry, files: [...entry.files, path] }
  })
}

export function recordAsked(projectKey: string, sessionId: string): LedgerEntry | null {
  return update(projectKey, sessionId, (entry, now) => {
    const first = entry.askedAt === null
    const afterItsNote = entry.handoff !== null && entry.handoff.workedAfter !== true
    if (!first && !afterItsNote) return null
    return { ...entry, ...(first ? { askedAt: now } : {}), ...(entry.handoff !== null && afterItsNote ? { handoff: { ...entry.handoff, workedAfter: true } } : {}) }
  })
}

const clipHandoff = (text: string): string => (text.length > HANDOFF_TEXT_CAP ? text.slice(0, HANDOFF_TEXT_CAP) : text)

export function recordHandoff(projectKey: string, sessionId: string, text: string): LedgerEntry | null {
  if (text.trim() === '') return ledgerEntryOf(projectKey, sessionId)
  return update(projectKey, sessionId, (entry, now) => ({ ...entry, handoff: { text: clipHandoff(text), at: now } }))
}

export function closeEntry(projectKey: string, sessionId: string, close: { outcome: string; handoff?: string }): LedgerEntry | null {
  return update(projectKey, sessionId, (entry, now) => {
    const text = close.handoff ?? ''
    return {
      ...entry,
      endedAt: now,
      outcome: close.outcome,
      handoff: text.trim() !== '' ? { text: clipHandoff(text), at: now } : entry.handoff,
    }
  })
}

export const INTERRUPTED_OUTCOME = 'interrupted'

export function lastThatAsked(entries: readonly LedgerEntry[], sessionId: string | undefined): LedgerEntry | null {
  const own = entries.find(entry => entry.sessionId === sessionId)
  return entries.findLast(entry => entry.sessionId !== sessionId && (own === undefined || entry.ordinal < own.ordinal) && entry.askedAt !== null) ?? null
}

export function noteGivenBy(last: LedgerEntry | null): LedgerEntry['handoff'] {
  return last !== null && last.handoff !== null && last.handoff.workedAfter !== true ? last.handoff : null
}

export function reconcileInterruptedEntries(projectKey: string, currentSessionId: string, cutAt: (sessionId: string) => string | null): LedgerEntry[] {
  const liveList = readLiveSessions(projectKey)
  if (liveList === null) return []
  const live = new Set(liveList.map(session => session.sessionId))
  const bootAt = Date.now() - uptime() * 1000
  const reconciled: LedgerEntry[] = []
  for (const entry of readLedger(projectKey)) {
    if (entry.endedAt !== null || entry.sessionId === currentSessionId || live.has(entry.sessionId)) continue
    const alive = rowProcessAlive(entry)
    if (alive === true) continue
    const at = cutAt(entry.sessionId)
    if (at === null) continue
    if (alive === null && !(Date.parse(at) < bootAt)) continue
    const next = update(projectKey, entry.sessionId, current => (current.endedAt !== null ? null : { ...current, endedAt: at, outcome: INTERRUPTED_OUTCOME }))
    if (next !== null && next.outcome === INTERRUPTED_OUTCOME && next.endedAt === at) reconciled.push(next)
  }
  return reconciled
}

interface WorkerRow {
  sessionId?: unknown
  workspaceId?: unknown
  pid?: unknown
  procStart?: unknown
  spawnedAt?: unknown
  endedAt?: unknown
  attachedAt?: unknown
  title?: unknown
}

function sessionWorkersFile(): string {
  return join(daemonDir(), 'concourse-workers.json')
}

function readLiveSessions(projectKey: string, onError?: (error: unknown) => void): LiveSession[] | null {
  let raw: string
  try {
    raw = readFileSync(sessionWorkersFile(), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return []
    onError?.(error)
    logForDebugging(`lineage liveSessions read failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  let workers: Record<string, WorkerRow>
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; workers?: unknown }
    if (parsed?.version !== 1 || typeof parsed.workers !== 'object' || parsed.workers === null) return null
    workers = parsed.workers as Record<string, WorkerRow>
  } catch (error) {
    onError?.(error)
    logForDebugging(`lineage liveSessions parse failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
  const here: Array<{ sessionId: string; startedAt: string; pid: number; procStart?: string }> = []
  for (const row of Object.values(workers)) {
    if (typeof row.sessionId !== 'string' || typeof row.workspaceId !== 'string') continue
    if (row.endedAt !== undefined || row.attachedAt !== undefined) continue
    if (typeof row.pid !== 'number' || !isProcessAlive(row.pid)) continue
    if (mnemeProjectKeyFor(row.workspaceId) !== projectKey) continue
    const startedAt = typeof row.spawnedAt === 'number' ? new Date(row.spawnedAt).toISOString() : ''
    here.push({ sessionId: row.sessionId, startedAt, pid: row.pid, ...(typeof row.procStart === 'string' ? { procStart: row.procStart } : {}) })
  }
  askWorkerPidStarts(here)
  const out: LiveSession[] = []
  for (const row of here) {
    if (workerPidAlive(row)) out.push({ sessionId: row.sessionId, startedAt: row.startedAt })
  }
  out.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  return out
}

export function hostedTitleOf(sessionId: string): string | null {
  try {
    const workers = (JSON.parse(readFileSync(sessionWorkersFile(), 'utf8')) as { workers?: Record<string, WorkerRow> }).workers ?? {}
    const title = Object.values(workers).findLast(row => row.sessionId === sessionId)?.title
    return typeof title === 'string' && title.trim() !== '' ? title : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function liveSessions(projectKey: string): LiveSession[] {
  return readLiveSessions(projectKey, passedOver) ?? []
}
