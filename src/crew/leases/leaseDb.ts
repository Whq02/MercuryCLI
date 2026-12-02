import { lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LeaseHolder } from '../../engine/run-owner/ownerContext.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { LEASE_SIDECAR_NAMES, LEASE_STORAGE_NAMES, WHOLE_TREE, coveringDirectories, directoryUpperBound, isDirectoryLease } from './leaseKeys.js'

export interface ProjectLease {
  path: string
  holder: LeaseHolder
  acquiredAt: string
  epoch?: number
}

export type SqlValue = string | number | null
type LeaseRow = Record<string, unknown>
type LeaseStatement = {
  all(...values: SqlValue[]): LeaseRow[]
  get(...values: SqlValue[]): LeaseRow | null | undefined
  run(...values: SqlValue[]): unknown
}
export type LeaseDatabase = {
  exec(sql: string): unknown
  prepare(sql: string): LeaseStatement
  close(): unknown
}

export type HolderRow = { session: string; agent: string; pid: number; proc_start: string | null }
export type LeaseStoreFault = 'damaged' | 'busy' | 'unreadable'
type Conflict = { lease: ProjectLease; message: string }

class LeaseStorageDamaged extends Error {}

const SCHEMA_VERSION = 2
const SQLITE_BUSY = 5
const SQLITE_LOCKED = 6
const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
const HOLDER_COLUMNS: Record<string, string> = { session: 'TEXT', agent: 'TEXT', pid: 'INTEGER', proc_start: 'TEXT' }
const READABLE_HOLDER = "json_valid(record) AND json_type(record, '$.holder.sessionId') = 'text' AND json_extract(record, '$.holder.sessionId') <> '' AND json_type(record, '$.holder.agentId') = 'text' AND json_extract(record, '$.holder.agentId') <> '' AND json_type(record, '$.holder.pid') = 'integer' AND json_extract(record, '$.holder.pid') > 1"
const requireRuntime = createRequire(import.meta.url)

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code
}

export function checkedLeaseStorage(file: string, create: boolean): boolean {
  const dir = path.dirname(file)
  try {
    const st = lstatSync(dir)
    if ((st.isSymbolicLink() || !st.isDirectory()) && !create) return false
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('project .mercury must be a real directory')
  } catch (error) {
    if (errnoOf(error) !== 'ENOENT') throw error
    if (!create) return false
    mkdirSync(dir, { mode: 0o700, recursive: true })
    const made = lstatSync(dir)
    if (made.isSymbolicLink() || !made.isDirectory()) throw new Error('project lease directory was redirected')
  }
  let present = false
  for (const name of LEASE_STORAGE_NAMES) {
    const candidate = path.join(dir, name)
    try {
      const st = lstatSync(candidate)
      if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) throw new LeaseStorageDamaged('project lease storage must be a regular file with one link')
      if (candidate === file) present = true
    } catch (error) {
      if (errnoOf(error) !== 'ENOENT') throw error
    }
  }
  if (!present && create) for (const name of LEASE_SIDECAR_NAMES) rmSync(path.join(dir, name), { force: true })
  return present
}

type RuntimeStatement = LeaseStatement & { finalize?: () => void }
type RuntimeDatabase = { exec(sql: string): unknown; prepare(sql: string): RuntimeStatement; close(): unknown }

function finalizingStatements(raw: RuntimeDatabase): LeaseDatabase {
  const open = new Set<RuntimeStatement>()
  return {
    exec: sql => raw.exec(sql),
    prepare: sql => {
      const statement = raw.prepare(sql)
      open.add(statement)
      return statement
    },
    close: () => {
      for (const statement of open) statement.finalize?.()
      open.clear()
      return raw.close()
    },
  }
}

export function openLeaseDatabase(file: string, create: boolean, busyMs: number): LeaseDatabase {
  const sqlite = process.versions.bun ? requireRuntime('bun:sqlite') : requireRuntime('node:sqlite')
  const url = pathToFileURL(file)
  url.search = '?mode=rw'
  const db = finalizingStatements(process.versions.bun
    ? new sqlite.Database(file, { readwrite: true, create })
    : new sqlite.DatabaseSync(create ? file : url.href))
  try {
    db.exec(`PRAGMA busy_timeout = ${busyMs}; PRAGMA journal_mode = DELETE; PRAGMA temp_store = MEMORY`)
  } catch (error) {
    closeLeaseDatabase(db)
    throw error
  }
  return db
}

export function closeLeaseDatabase(db: LeaseDatabase): void {
  try {
    db.close()
  } catch (error) {
    logForDebugging(`project lease store did not close cleanly: ${String(error)}`)
  }
}

function sqliteResultOf(error: unknown): number | undefined {
  const known = error as { code?: unknown; errcode?: unknown; errno?: unknown } | null
  if (known?.code === 'ERR_SQLITE_ERROR' && typeof known.errcode === 'number') return known.errcode & 0xff
  if (typeof known?.code === 'string' && known.code.startsWith('SQLITE_') && typeof known.errno === 'number') return known.errno & 0xff
  return undefined
}

export function leaseStoreFaultOf(error: unknown): LeaseStoreFault {
  if (error instanceof LeaseStorageDamaged) return 'damaged'
  const result = sqliteResultOf(error)
  if (result === SQLITE_NOTADB || result === SQLITE_CORRUPT) return 'damaged'
  return result === SQLITE_BUSY || result === SQLITE_LOCKED ? 'busy' : 'unreadable'
}

function tellTheLead(words: string): void {
  void Promise.all([import('../../daemon/runner/messageQueueManager.js'), import('../../engine/message-shapes/text.js')]).then(([queue, text]) => {
    queue.enqueuePendingNotification({ value: text.wrapInSystemReminder(words), mode: 'task-notification', priority: 'next', isMeta: true })
  }).catch(error => logForDebugging(`project lease store: the lead could not be told that it was set aside: ${String(error)}`))
}

export function setLeaseStoreAside(file: string, why: unknown, busyMs: number): void {
  const reason = why instanceof Error ? why.message : String(why)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const slug = reason.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
  const named = `${file}.set-aside-${stamp}-${slug}`
  let aside = named
  for (let copy = 2; lstatSync(aside, { throwIfNoEntry: false }) !== undefined; copy++) aside = `${named}-${copy}`
  try {
    renameSync(file, aside)
  } catch (error) {
    if (errnoOf(error) === 'ENOENT') return
    throw error
  }
  for (const name of LEASE_SIDECAR_NAMES) {
    const sidecar = path.join(path.dirname(file), name)
    try {
      renameSync(sidecar, `${aside}${name.slice(path.basename(file).length)}`)
    } catch (error) {
      if (errnoOf(error) !== 'ENOENT') logForDebugging(`project lease store: ${sidecar} stayed beside the set-aside store: ${String(error)}`)
    }
  }
  const words = `The lease store ${file} could not be read (${reason}) and was set aside as ${path.basename(aside)}. Every lease it held is gone, in every worktree of this repository: each agent takes its leases again with lease_take before it writes.`
  const fresh = openLeaseDatabase(file, true, busyMs)
  try {
    migrateLeaseSchema(fresh)
    noteLeaseStoreSetAside(fresh, words)
  } finally {
    closeLeaseDatabase(fresh)
  }
  logForDebugging(`project lease store: ${words}`, { level: 'error' })
  tellTheLead(words)
}

function schemaVersion(db: LeaseDatabase): number {
  return Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
}

export function migrateLeaseSchema(db: LeaseDatabase): void {
  if (schemaVersion(db) >= SCHEMA_VERSION) return
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('CREATE TABLE IF NOT EXISTS leases (path TEXT PRIMARY KEY, record TEXT NOT NULL)')
    const present = new Set(db.prepare('PRAGMA table_info(leases)').all().map(row => String(row.name)))
    for (const [column, type] of Object.entries(HOLDER_COLUMNS)) if (!present.has(column)) db.exec(`ALTER TABLE leases ADD COLUMN ${column} ${type}`)
    db.exec('CREATE INDEX IF NOT EXISTS leases_holder_path ON leases (session, agent, pid, proc_start, path)')
    db.exec('CREATE TABLE IF NOT EXISTS lease_state (id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL)')
    db.exec('INSERT OR IGNORE INTO lease_state (id, generation) VALUES (1, 0)')
    db.exec('CREATE TABLE IF NOT EXISTS lease_notices (at TEXT PRIMARY KEY, words TEXT NOT NULL)')
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function hasUnreadHolders(db: LeaseDatabase): boolean {
  return db.prepare('SELECT 1 AS found FROM leases WHERE session IS NULL LIMIT 1').get() != null
}

export function readHoldersFromRecords(db: LeaseDatabase): void {
  db.exec(`UPDATE leases SET session = json_extract(record, '$.holder.sessionId'), agent = json_extract(record, '$.holder.agentId'), pid = json_extract(record, '$.holder.pid'), proc_start = json_extract(record, '$.holder.procStart') WHERE session IS NULL AND ${READABLE_HOLDER}`)
  db.exec('DELETE FROM leases WHERE session IS NULL')
}

export interface LeaseNotice {
  at: string
  words: string
}

const NOTICES_KEPT = 4

export function leaseNoticesOf(db: LeaseDatabase): LeaseNotice[] {
  return db.prepare(`SELECT at, words FROM lease_notices ORDER BY at DESC LIMIT ${NOTICES_KEPT}`).all().map(row => ({ at: String(row.at), words: String(row.words) }))
}

function noteLeaseStoreSetAside(db: LeaseDatabase, words: string): void {
  db.prepare('INSERT OR REPLACE INTO lease_notices (at, words) VALUES (?, ?)').run(new Date().toISOString(), words)
}

export function leaseGenerationOf(db: LeaseDatabase): number {
  return Number(db.prepare('SELECT generation FROM lease_state WHERE id = 1').get()?.generation ?? 0)
}

export function advanceLeaseGeneration(db: LeaseDatabase): number {
  db.exec('UPDATE lease_state SET generation = generation + 1 WHERE id = 1')
  return leaseGenerationOf(db)
}

export function holderOf(row: HolderRow): LeaseHolder {
  return { sessionId: row.session, agentId: row.agent, pid: row.pid, ...(row.proc_start ? { procStart: row.proc_start } : {}) }
}

export function distinctHolders(db: LeaseDatabase): HolderRow[] {
  return db.prepare('SELECT session, agent, pid, proc_start FROM leases GROUP BY session, agent, pid, proc_start').all() as HolderRow[]
}

export function holderWhere(holder: LeaseHolder): { sql: string; values: SqlValue[] } {
  const procStart = holder.procStart ?? null
  return { sql: '(session = ? AND agent = ? AND pid = ? AND (proc_start IS NULL OR ? IS NULL OR proc_start = ?))', values: [holder.sessionId, holder.agentId, holder.pid, procStart, procStart] }
}

export function deleteHolderRows(db: LeaseDatabase, holder: LeaseHolder): number {
  const where = holderWhere(holder)
  const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM leases WHERE ${where.sql}`).get(...where.values)?.count ?? 0)
  if (count > 0) db.prepare(`DELETE FROM leases WHERE ${where.sql}`).run(...where.values)
  return count
}

export function deleteExactHolderRows(db: LeaseDatabase, row: HolderRow): void {
  db.prepare('DELETE FROM leases WHERE session = ? AND agent = ? AND pid = ? AND proc_start IS ?').run(row.session, row.agent, row.pid, row.proc_start)
}

export function parseLease(row: LeaseRow): ProjectLease {
  return JSON.parse(String(row.record)) as ProjectLease
}

export function holderWords(holder: LeaseHolder): string {
  return `session ${holder.sessionId}, agent ${holder.agentId} (pid ${holder.pid})`
}

function probesOf(resolved: readonly string[]): { exact: string[]; ranges: [string, string][]; whole: boolean } {
  const exact = new Set<string>()
  const ranges: [string, string][] = []
  let whole = false
  for (const lease of resolved) {
    if (lease === WHOLE_TREE) {
      whole = true
      continue
    }
    exact.add(lease)
    exact.add(isDirectoryLease(lease) ? lease.slice(0, -1) : `${lease}/`)
    for (const dir of coveringDirectories(lease)) exact.add(dir)
    if (isDirectoryLease(lease)) ranges.push([lease, directoryUpperBound(lease)])
  }
  return { exact: [...exact], ranges, whole }
}

export function firstConflict(db: LeaseDatabase, resolved: readonly string[], holder: LeaseHolder): Conflict | null {
  const { exact, ranges, whole } = probesOf(resolved)
  const own = holderWhere(holder)
  const describe = (row: LeaseRow): Conflict => {
    const lease = parseLease(row)
    const covered = resolved.find(wanted => wanted !== lease.path && coveringDirectories(wanted).includes(lease.path))
    const subject = covered ? `${covered} is under ${lease.path},` : `${lease.path} is`
    return { lease, message: `${subject} leased by ${holderWords(lease.holder)}` }
  }
  if (whole) {
    const any = db.prepare(`SELECT path, record FROM leases WHERE NOT ${own.sql} ORDER BY path LIMIT 1`).get(...own.values)
    return any ? describe(any) : null
  }
  const direct = db.prepare(`SELECT path, record FROM leases WHERE path IN (SELECT value FROM json_each(?)) AND NOT ${own.sql} ORDER BY path LIMIT 1`).get(JSON.stringify(exact), ...own.values)
  if (direct) return describe(direct)
  if (ranges.length === 0) return null
  const under = db.prepare(`SELECT l.path AS path, l.record AS record FROM json_each(?) AS d JOIN leases AS l ON l.path >= json_extract(d.value, '$[0]') AND l.path < json_extract(d.value, '$[1]') WHERE NOT ${own.sql} ORDER BY l.path LIMIT 1`).get(JSON.stringify(ranges), ...own.values)
  return under ? describe(under) : null
}

export function foreignLeasesCovering(db: LeaseDatabase, target: string, holder: LeaseHolder): ProjectLease[] {
  if (target === WHOLE_TREE) return []
  const own = holderWhere(holder)
  return db.prepare(`SELECT record FROM leases WHERE path IN (SELECT value FROM json_each(?)) AND NOT ${own.sql} ORDER BY path`).all(JSON.stringify(probesOf([target]).exact), ...own.values).map(parseLease)
}

export function foreignLeasesInside(db: LeaseDatabase, target: string, holder: LeaseHolder, limit: number, offset: number): ProjectLease[] {
  if (!isDirectoryLease(target)) return []
  const own = holderWhere(holder)
  if (target === WHOLE_TREE) return db.prepare(`SELECT record FROM leases WHERE NOT ${own.sql} ORDER BY path LIMIT ? OFFSET ?`).all(...own.values, limit, offset).map(parseLease)
  return db.prepare(`SELECT record FROM leases WHERE path >= ? AND path < ? AND NOT ${own.sql} ORDER BY path LIMIT ? OFFSET ?`).all(target, directoryUpperBound(target), ...own.values, limit, offset).map(parseLease)
}

export function hasForeignLease(db: LeaseDatabase, holder: LeaseHolder): boolean {
  const own = holderWhere(holder)
  return db.prepare(`SELECT 1 AS found FROM leases WHERE NOT ${own.sql} LIMIT 1`).get(...own.values) != null
}

export function foreignNamesIn(db: LeaseDatabase, directory: string, holder: LeaseHolder, limit: number): string[] {
  const own = holderWhere(holder)
  const direct = "instr(rtrim(substr(path, length(?) + 1), '/'), '/') = 0"
  const rows = directory === WHOLE_TREE
    ? db.prepare(`SELECT path FROM leases WHERE ${direct} AND NOT ${own.sql} LIMIT ?`).all(directory, ...own.values, limit)
    : db.prepare(`SELECT path FROM leases WHERE path >= ? AND path < ? AND ${direct} AND NOT ${own.sql} LIMIT ?`).all(directory, directoryUpperBound(directory), directory, ...own.values, limit)
  return rows.map(row => String(row.path).slice(directory.length).replace(/\/$/, '')).filter(name => name !== '')
}

export function statementCaching(db: LeaseDatabase): LeaseDatabase {
  const statements = new Map<string, LeaseStatement>()
  return {
    exec: sql => db.exec(sql),
    close: () => db.close(),
    prepare: sql => {
      const known = statements.get(sql)
      if (known !== undefined) return known
      const made = db.prepare(sql)
      statements.set(sql, made)
      return made
    },
  }
}

export function ownCovering(db: LeaseDatabase, target: string, holder: LeaseHolder): string | null {
  const own = holderWhere(holder)
  const covering = target === WHOLE_TREE ? [] : [target, ...coveringDirectories(target)]
  const row = db.prepare(`SELECT path FROM leases WHERE path IN (SELECT value FROM json_each(?)) AND ${own.sql} ORDER BY path LIMIT 1`).get(JSON.stringify(covering), ...own.values)
  return row ? String(row.path) : null
}

export function ownLeasePaths(db: LeaseDatabase, holder: LeaseHolder, limit: number): string[] {
  const own = holderWhere(holder)
  return db.prepare(`SELECT path FROM leases WHERE ${own.sql} ORDER BY path LIMIT ${limit}`).all(...own.values).map(row => String(row.path))
}
