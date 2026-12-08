import { getSessionId, onSessionSwitch } from '../../boot/process-state/processState.js'
import { getProcessStartTokensAsync } from '../../daemon/control/ownerWatch.js'
import type { LeaseHolder } from '../../engine/run-owner/ownerContext.js'
import { sleep } from '../../platform/async/sleep.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { procStartToken } from '../../platform/processes/processLiveness.js'
import { holderAlive } from '../../platform/substrate/pidLock.js'
import {
  advanceLeaseGeneration,
  checkedLeaseStorage,
  closeLeaseDatabase,
  deleteExactHolderRows,
  deleteHolderRows,
  distinctHolders,
  firstConflict,
  hasUnreadHolders,
  holderOf,
  holderWhere,
  holderWords,
  leaseGenerationOf,
  leaseStoreFaultOf,
  migrateLeaseSchema,
  openLeaseDatabase,
  parseLease,
  readHoldersFromRecords,
  setLeaseStoreAside,
  type HolderRow,
  type LeaseDatabase,
  type ProjectLease,
  type SqlValue,
} from './leaseDb.js'
import { MAIN_AGENT, crewmateKey, holderKey, projectLeaseHolder, sameHolder, validateHolder } from './leaseHolders.js'
import { commonDirectory } from './leaseKeys.js'
import { canonicalProjectLeasePath, primaryStoreRoute, type StoreRoute } from './leaseRoutes.js'

interface LeaseHolderSummary {
  holder: LeaseHolder
  count: number
  under: string
}

interface ProjectLeaseListing {
  total: number
  holders: LeaseHolderSummary[]
  leases?: ProjectLease[]
}

type ProjectLeaseTakeResult =
  | { ok: true; held: number; under: string; leases: ProjectLease[]; generation: number }
  | { ok: false; conflict: ProjectLease; message: string }

type ProjectLeaseReleaseResult = { ok: true; released: number; paths: string[] }

type ProjectLeaseTransferResult =
  | { ok: true; paths: string[]; from: LeaseHolder; to: LeaseHolder; generation: number }
  | { ok: false; message: string }

type LaunchLeaseGrant =
  | { ok: true; strict: boolean; leases: ProjectLease[] }
  | { ok: false; message: string; conflict: ProjectLease }

type SummaryRow = HolderRow & { count: number; first: string; last: string }
type LaneLifetime = { ended: boolean; running: boolean; strict: boolean; untilSettled: boolean; run: symbol }
type Change<T> = (db: LeaseDatabase, tokens: ReadonlyMap<number, string | null>) => T
type Sealed<T> = (result: T, generation: number) => T
type Asked<T> = { requester?: LeaseHolder; sealed?: Sealed<T>; absent?: () => T }

export const LEASE_DETAIL_LIMIT = 100

const STORE_BUSY_MS = 5000
const STORE_WRITE_WAIT_MS = 30_000
const STORE_WRITE_STEP_MS = 24
const ENDED_LIFETIMES_KEPT = 256
const owned = new Map<string, { route: StoreRoute; holder: LeaseHolder; since: number; heard: Set<string> }>()
const ended = new Map<string, string>()
const crewmateLifetimes = new Map<string, LaneLifetime>()
let closing = false
let hooksInstalled = false
let sessionRevision = 0
let writeWaitForTests: number | null = null

export function setLeaseStoreWaitForTests(waitMs: number | null): void {
  writeWaitForTests = waitMs
}

export function leaseHolderEndedHere(root: string, holder: LeaseHolder): boolean {
  return ended.has(holderKey(root, holder)) || crewmateLifetimes.get(crewmateKey(holder))?.ended === true
}

export function leaseHolderStrictHere(holder: LeaseHolder): boolean {
  return crewmateLifetimes.get(crewmateKey(holder))?.strict === true
}

export function leaseHolderSince(root: string, holder: LeaseHolder): number | undefined {
  return owned.get(holderKey(root, holder))?.since
}

export function leaseHolderHears(root: string, holder: LeaseHolder, notice: string): boolean {
  const heard = owned.get(holderKey(root, holder))?.heard
  if (heard === undefined || heard.has(notice)) return false
  heard.add(notice)
  return true
}

export function leaseHolderIdleHere(holder: LeaseHolder): boolean {
  const lifetime = crewmateLifetimes.get(crewmateKey(holder))
  return lifetime !== undefined && !lifetime.running && !lifetime.ended
}

function releaseEverywhere(holder: LeaseHolder, what: string): Promise<void> {
  return Promise.all([...owned]
    .filter(([, entry]) => sameHolder(entry.holder, holder))
    .map(([key, entry]) => releaseHeldBy(entry.route, holder).then(() => {
      if (owned.get(key) === entry) owned.delete(key)
    }).catch(error => {
      logForDebugging(`project lease cleanup could not release ${what}: ${String(error)}`)
    }))).then(() => undefined)
}

function forgetEndedLifetimes(): void {
  let endedCount = 0
  for (const lifetime of crewmateLifetimes.values()) if (lifetime.ended) endedCount++
  for (const [key, lifetime] of crewmateLifetimes) {
    if (endedCount <= ENDED_LIFETIMES_KEPT) return
    if (!lifetime.ended || [...owned.values()].some(entry => crewmateKey(entry.holder) === key)) continue
    crewmateLifetimes.delete(key)
    endedCount--
  }
}

export function beginCrewmateProjectLeases(agentId: string, signal: AbortSignal): () => Promise<void> {
  const holder = projectLeaseHolder(agentId)
  const key = crewmateKey(holder)
  const run = Symbol(agentId)
  const prior = crewmateLifetimes.get(key)
  const lifetime: LaneLifetime = prior !== undefined && !prior.ended ? prior : { ended: false, running: true, strict: false, untilSettled: false, run }
  lifetime.run = run
  lifetime.running = true
  crewmateLifetimes.set(key, lifetime)
  let ending: Promise<void> | undefined
  const finish = (cut: boolean): Promise<void> => {
    signal.removeEventListener('abort', onAbort)
    if (crewmateLifetimes.get(key) !== lifetime || lifetime.run !== run) return Promise.resolve()
    lifetime.running = false
    if (lifetime.untilSettled && !cut && !lifetime.ended) return Promise.resolve()
    lifetime.ended = true
    ending ??= releaseEverywhere(holder, `agent ${agentId}`).then(forgetEndedLifetimes)
    return ending
  }
  const onAbort = (): void => { void finish(true) }
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  return () => finish(false)
}

function totalChanges(db: LeaseDatabase): number {
  return Number(db.prepare('SELECT total_changes() AS changes').get()?.changes ?? 0)
}

function began(db: LeaseDatabase): boolean {
  try {
    db.exec('BEGIN EXCLUSIVE')
    return true
  } catch (error) {
    if (leaseStoreFaultOf(error) === 'busy') return false
    throw error
  }
}

async function written<T>(db: LeaseDatabase, file: string, change: () => T, sealed?: Sealed<T>): Promise<T> {
  const waitMs = writeWaitForTests ?? STORE_WRITE_WAIT_MS
  const until = Date.now() + waitMs
  db.exec(`PRAGMA busy_timeout = ${STORE_WRITE_STEP_MS}`)
  try {
    while (!began(db)) {
      if (Date.now() >= until) throw new Error(`The lease store ${file} stayed locked by another process for ${waitMs / 1000} seconds, so this lease call changed nothing. Make the call again; if it stays locked, a suspended Mercury process is holding it: resume or end that process.`)
      await sleep(1 + Math.floor(Math.random() * STORE_WRITE_STEP_MS))
    }
  } finally {
    db.exec(`PRAGMA busy_timeout = ${STORE_BUSY_MS}`)
  }
  try {
    const before = totalChanges(db)
    const result = change()
    const generation = totalChanges(db) === before ? leaseGenerationOf(db) : advanceLeaseGeneration(db)
    db.exec('COMMIT')
    return sealed ? sealed(result, generation) : result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

async function transaction<T>(route: StoreRoute, change: Change<T>, asked: Asked<T> = {}): Promise<T> {
  for (let mended = false; ; mended = true) {
    try {
      return await inStore(route, change, asked)
    } catch (error) {
      if (mended || leaseStoreFaultOf(error) !== 'damaged') throw error
      setLeaseStoreAside(route.file, error, STORE_BUSY_MS)
    }
  }
}

async function inStore<T>(route: StoreRoute, change: Change<T>, { requester, sealed, absent }: Asked<T>): Promise<T> {
  if (absent !== undefined && !checkedLeaseStorage(route.file, false)) return absent()
  checkedLeaseStorage(route.file, true)
  const db = openLeaseDatabase(route.file, true, STORE_BUSY_MS)
  try {
    migrateLeaseSchema(db)
    if (hasUnreadHolders(db)) await written(db, route.file, () => readHoldersFromRecords(db))
    const tokens = new Map<number, string | null>()
    const holders = distinctHolders(db).map(holderOf)
    if (requester) holders.push(requester)
    const identityKey = (holder: LeaseHolder): string => JSON.stringify([holder.pid, holder.procStart ?? null])
    const observed = new Set(holders.map(identityKey))
    const pending: LeaseHolder[] = []
    for (const holder of holders) {
      const local = tokens.get(holder.pid) ?? procStartToken(holder.pid)
      if (local !== undefined) tokens.set(holder.pid, local)
      else pending.push(holder)
    }
    for (const [pid, token] of await getProcessStartTokensAsync(pending)) tokens.set(pid, token)
    return await written(db, route.file, () => {
      for (const row of distinctHolders(db)) {
        const holder = holderOf(row)
        const token = observed.has(identityKey(holder)) ? tokens.get(holder.pid) ?? null : null
        const alive = holderAlive({ owner: holder.sessionId, pid: holder.pid, procStart: holder.procStart, acquiredAt: 0 }, 'assume-alive', token)
        if (!alive || (holder.pid === process.pid && leaseHolderEndedHere(route.root, holder))) deleteExactHolderRows(db, row)
      }
      return change(db, tokens)
    }, sealed)
  } finally {
    closeLeaseDatabase(db)
  }
}

function releaseHeldBy(route: StoreRoute, holder: LeaseHolder): Promise<number> {
  return transaction(route, db => deleteHolderRows(db, holder), { absent: () => 0 })
}

function emptyHanded(db: LeaseDatabase, route: StoreRoute, among: (holder: LeaseHolder) => boolean): string[] {
  const keys: string[] = []
  for (const [key, entry] of owned) {
    if (entry.route.file !== route.file || !among(entry.holder)) continue
    const own = holderWhere(entry.holder)
    if (db.prepare(`SELECT 1 AS found FROM leases WHERE ${own.sql} LIMIT 1`).get(...own.values) == null) keys.push(key)
  }
  return keys
}

async function granting<T extends { ok: boolean }>(route: StoreRoute, holder: LeaseHolder, grant: () => Promise<T>): Promise<T> {
  const key = holderKey(route.root, holder)
  const known = owned.has(key)
  remember(route, holder)
  let granted = false
  try {
    const result = await grant()
    granted = result.ok
    return result
  } finally {
    if (!granted && !known) owned.delete(key)
  }
}

function remember(route: StoreRoute, holder: LeaseHolder): void {
  if (holder.pid !== process.pid) return
  const key = holderKey(route.root, holder)
  const known = owned.get(key)
  owned.set(key, { route, holder, since: known?.since ?? Date.now(), heard: known?.heard ?? new Set() })
  if (hooksInstalled) return
  hooksInstalled = true
  registerCleanup(async () => {
    closing = true
    await Promise.all([...owned.values()].map(entry => releaseHeldBy(entry.route, entry.holder).catch(error => {
      logForDebugging(`project lease cleanup could not release ${entry.route.root} at exit: ${String(error)}`)
    })))
  })
  onSessionSwitch(id => {
    sessionRevision++
    for (const [key, session] of ended) if (session === id) ended.delete(key)
    for (const [key, entry] of owned) {
      if (entry.holder.sessionId === id) continue
      ended.set(key, entry.holder.sessionId)
      void releaseHeldBy(entry.route, entry.holder).then(() => {
        if (owned.get(key) === entry) owned.delete(key)
      }).catch(error => logForDebugging(`project lease cleanup could not release the ended session: ${String(error)}`))
    }
  })
}

function leaseDetail(db: LeaseDatabase, where: string, values: SqlValue[]): ProjectLease[] {
  return db.prepare(`SELECT record FROM leases${where ? ` WHERE ${where}` : ''} ORDER BY path LIMIT ${LEASE_DETAIL_LIMIT}`).all(...values).map(parseLease)
}

function summaries(db: LeaseDatabase, where: string, values: SqlValue[]): LeaseHolderSummary[] {
  const rows = db.prepare(`SELECT session, agent, pid, proc_start, COUNT(*) AS count, MIN(path) AS first, MAX(path) AS last FROM leases${where ? ` WHERE ${where}` : ''} GROUP BY session, agent, pid, proc_start ORDER BY count DESC, session, agent, pid`).all(...values) as SummaryRow[]
  return rows.map(row => ({ holder: holderOf(row), count: Number(row.count), under: commonDirectory(String(row.first), String(row.last)) }))
}

function refuseAnEndedHolder(route: StoreRoute, identity: LeaseHolder, lifetime: LaneLifetime | undefined, sessionId: string, revision: number, liveToken: string | null): void {
  if (!holderAlive({ owner: identity.sessionId, pid: identity.pid, procStart: identity.procStart, acquiredAt: 0 }, 'assume-alive', liveToken)) throw new Error('the lease holder process has ended')
  if (identity.pid !== process.pid) return
  if (closing || ended.has(holderKey(route.root, identity)) || revision !== sessionRevision || sessionId !== getSessionId()) throw new Error('the lease holder session has ended')
  if (lifetime?.ended || crewmateLifetimes.get(crewmateKey(identity)) !== lifetime) throw new Error('the lease holder agent has ended')
}

export async function takeProjectLeases(projectRoot: string, paths: readonly string[], holder: LeaseHolder = projectLeaseHolder()): Promise<ProjectLeaseTakeResult> {
  validateHolder(holder)
  const route = primaryStoreRoute(projectRoot)
  const resolved = [...new Set(paths.map(file => canonicalProjectLeasePath(projectRoot, file, route)))]
  const identity = { ...holder }
  const lifetime = crewmateLifetimes.get(crewmateKey(identity))
  const sessionId = getSessionId()
  const revision = sessionRevision
  return granting(route, identity, () => transaction<ProjectLeaseTakeResult>(route, (db, tokens) => {
    const liveToken = tokens.get(identity.pid) ?? null
    identity.procStart ??= liveToken || undefined
    refuseAnEndedHolder(route, identity, lifetime, sessionId, revision, liveToken)
    const conflict = firstConflict(db, resolved, identity)
    if (conflict) return { ok: false, conflict: conflict.lease, message: conflict.message }
    const acquiredAt = new Date().toISOString()
    const epoch = leaseGenerationOf(db) + 1
    const insert = db.prepare('INSERT OR IGNORE INTO leases (path, record, session, agent, pid, proc_start) VALUES (?, ?, ?, ?, ?, ?)')
    for (const file of resolved) insert.run(file, JSON.stringify({ path: file, holder: identity, acquiredAt, epoch }), identity.sessionId, identity.agentId, identity.pid, identity.procStart ?? null)
    const own = holderWhere(identity)
    const totals = db.prepare(`SELECT COUNT(*) AS count, MIN(path) AS first, MAX(path) AS last FROM leases WHERE ${own.sql}`).get(...own.values)
    return { ok: true, held: Number(totals?.count ?? 0), under: totals?.first ? commonDirectory(String(totals.first), String(totals.last)) : '', leases: leaseDetail(db, own.sql, own.values), generation: 0 }
  }, { requester: identity, sealed: (result, generation) => result.ok ? { ...result, generation } : result }))
}

export async function releaseProjectLeases(projectRoot: string, holder: LeaseHolder = projectLeaseHolder(), paths?: readonly string[], options: { agentId?: string; all?: boolean } = {}): Promise<ProjectLeaseReleaseResult> {
  validateHolder(holder)
  if (options.all && options.agentId !== undefined) throw new Error('choose agentId or all, not both')
  if (options.agentId !== undefined && !options.agentId.trim()) throw new Error('agentId must name an agent')
  const override = options.all === true || options.agentId !== undefined
  if (override && holder.agentId !== MAIN_AGENT) throw new Error('only the session director can release another agent’s leases')
  const route = primaryStoreRoute(projectRoot)
  const resolved = paths ? [...new Set(paths.map(file => canonicalProjectLeasePath(projectRoot, file, route)))] : null
  const selected = override
    ? (options.all === true ? { sql: '(session = ?)', values: [holder.sessionId] as SqlValue[] } : { sql: '(session = ? AND agent = ?)', values: [holder.sessionId, options.agentId ?? ''] as SqlValue[] })
    : holderWhere(holder)
  const released = (candidate: LeaseHolder): boolean => override
    ? candidate.sessionId === holder.sessionId && (options.all === true || candidate.agentId === options.agentId)
    : sameHolder(candidate, holder)
  let emptied: string[] = []
  const result = await transaction<ProjectLeaseReleaseResult>(route, db => {
    emptied = []
    if (override) {
      const foreign = resolved
        ? db.prepare(`SELECT record FROM leases WHERE path IN (SELECT value FROM json_each(?)) AND NOT ${selected.sql} ORDER BY path LIMIT 1`).get(JSON.stringify(resolved), ...selected.values)
        : options.agentId !== undefined && Number(db.prepare(`SELECT COUNT(*) AS count FROM leases WHERE ${selected.sql}`).get(...selected.values)?.count ?? 0) === 0
          ? db.prepare('SELECT record FROM leases WHERE agent = ? AND session <> ? ORDER BY path LIMIT 1').get(options.agentId, holder.sessionId)
          : null
      if (foreign) {
        const conflict = parseLease(foreign)
        throw new Error(`${conflict.path} is leased by ${holderWords(conflict.holder)}`)
      }
    }
    const where = resolved ? `${selected.sql} AND path IN (SELECT value FROM json_each(?))` : selected.sql
    const values = resolved ? [...selected.values, JSON.stringify(resolved)] : selected.values
    const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM leases WHERE ${where}`).get(...values)?.count ?? 0)
    const shown = count === 0 ? [] : db.prepare(`SELECT path FROM leases WHERE ${where} ORDER BY path LIMIT ${LEASE_DETAIL_LIMIT}`).all(...values).map(row => String(row.path))
    if (count > 0) db.prepare(`DELETE FROM leases WHERE ${where}`).run(...values)
    emptied = emptyHanded(db, route, released)
    return { ok: true, released: count, paths: shown }
  }, { absent: () => ({ ok: true, released: 0, paths: [] }) })
  for (const key of emptied) owned.delete(key)
  return result
}

export async function transferProjectLeases(projectRoot: string, paths: readonly string[], from: LeaseHolder, to: LeaseHolder): Promise<ProjectLeaseTransferResult> {
  validateHolder(from)
  validateHolder(to)
  if (sameHolder(from, to)) throw new Error('a lease is handed to another holder, and these two are the same')
  const route = primaryStoreRoute(projectRoot)
  const resolved = [...new Set(paths.map(file => canonicalProjectLeasePath(projectRoot, file, route)))]
  if (resolved.length === 0) throw new Error('name the leased paths to hand over')
  const receiver = { ...to }
  const lifetime = crewmateLifetimes.get(crewmateKey(receiver))
  if (receiver.pid === process.pid && receiver.agentId !== MAIN_AGENT && lifetime === undefined) return { ok: false, message: `agent ${receiver.agentId} is not running in this session, so it cannot receive a lease` }
  const sessionId = getSessionId()
  const revision = sessionRevision
  let emptied: string[] = []
  const result = await granting(route, receiver, () => transaction<ProjectLeaseTransferResult>(route, (db, tokens) => {
    emptied = []
    const liveToken = tokens.get(receiver.pid) ?? null
    receiver.procStart ??= liveToken || undefined
    try {
      refuseAnEndedHolder(route, receiver, lifetime, sessionId, revision, liveToken)
    } catch (error) {
      return { ok: false, message: `agent ${receiver.agentId} cannot receive a lease: ${(error as Error).message}` }
    }
    const own = holderWhere(from)
    const held = new Set(db.prepare(`SELECT path FROM leases WHERE path IN (SELECT value FROM json_each(?)) AND ${own.sql}`).all(JSON.stringify(resolved), ...own.values).map(row => String(row.path)))
    const missing = resolved.find(file => !held.has(file))
    if (missing !== undefined) {
      const other = db.prepare('SELECT record FROM leases WHERE path = ?').get(missing)
      return { ok: false, message: other ? `${missing} is leased by ${holderWords(parseLease(other).holder)}, not by agent ${from.agentId}` : `${missing} is not leased: agent ${from.agentId} hands over only a path it holds, spelled as lease_list shows it` }
    }
    const acquiredAt = new Date().toISOString()
    const epoch = leaseGenerationOf(db) + 1
    const move = db.prepare('UPDATE leases SET record = ?, session = ?, agent = ?, pid = ?, proc_start = ? WHERE path = ?')
    for (const file of resolved) move.run(JSON.stringify({ path: file, holder: receiver, acquiredAt, epoch }), receiver.sessionId, receiver.agentId, receiver.pid, receiver.procStart ?? null, file)
    emptied = emptyHanded(db, route, candidate => sameHolder(candidate, from))
    return { ok: true, paths: resolved, from, to: receiver, generation: 0 }
  }, { requester: receiver, sealed: (answer, generation) => answer.ok ? { ...answer, generation } : answer, absent: () => ({ ok: false, message: `${resolved[0]} is not leased: agent ${from.agentId} hands over only a path it holds, spelled as lease_list shows it` }) }))
  for (const key of emptied) owned.delete(key)
  return result
}

export async function listProjectLeases(projectRoot: string, filter?: { sessionId: string; agentId: string }): Promise<ProjectLease[]> {
  return transaction<ProjectLease[]>(primaryStoreRoute(projectRoot), db => (filter
    ? db.prepare('SELECT record FROM leases WHERE session = ? AND agent = ? ORDER BY path').all(filter.sessionId, filter.agentId)
    : db.prepare('SELECT record FROM leases ORDER BY path').all()).map(parseLease), { absent: () => [] })
}

export async function describeProjectLeases(projectRoot: string, filter: { sessionId?: string; agentId?: string } = {}): Promise<ProjectLeaseListing> {
  const agentId = filter.agentId?.trim()
  const sessionId = filter.sessionId?.trim() || getSessionId()
  return transaction<ProjectLeaseListing>(primaryStoreRoute(projectRoot), db => {
    const holders = summaries(db, '', [])
    const total = holders.reduce((sum, row) => sum + row.count, 0)
    if (agentId) return { total, holders, leases: leaseDetail(db, 'session = ? AND agent = ?', [sessionId, agentId]) }
    return total <= LEASE_DETAIL_LIMIT ? { total, holders, leases: leaseDetail(db, '', []) } : { total, holders }
  }, { absent: () => ({ total: 0, holders: [], leases: [] }) })
}

export async function projectLeaseRefusal(projectRoot: string, files: readonly string[], holder: LeaseHolder = projectLeaseHolder()): Promise<string | null> {
  validateHolder(holder)
  if (files.length === 0) return null
  const route = primaryStoreRoute(projectRoot)
  const resolved = [...new Set(files.map(file => canonicalProjectLeasePath(projectRoot, file, route)))]
  const conflict = await transaction(route, db => firstConflict(db, resolved, holder), { absent: () => null })
  return conflict ? conflict.message : null
}

export async function grantLaunchLeases(agentId: string, launch: { root: string; leases?: readonly string[]; strict_leases?: boolean; seat?: string; untilSettled?: boolean }): Promise<LaunchLeaseGrant> {
  const holder = projectLeaseHolder(agentId)
  if (launch.seat) holder.seat = launch.seat
  const lifetime = crewmateLifetimes.get(crewmateKey(holder))
  if (lifetime === undefined) throw new Error(`agent ${agentId} has no lease lifetime: beginCrewmateProjectLeases comes first`)
  const wanted = launch.leases ?? []
  const strict = launch.strict_leases ?? wanted.length > 0
  if (lifetime.ended) return { ok: true, strict, leases: [] }
  if (wanted.length === 0) {
    lifetime.strict = strict
    return { ok: true, strict, leases: [] }
  }
  let taken: ProjectLeaseTakeResult
  try {
    taken = await takeProjectLeases(launch.root, wanted, holder)
  } catch (error) {
    if (lifetime.ended) return { ok: true, strict, leases: [] }
    throw error
  }
  if (!taken.ok) {
    const seat = taken.conflict.holder.seat
    return { ok: false, conflict: taken.conflict, message: `the launch's leases were not granted: ${taken.message}${seat ? `, seated as ${seat}` : ''}. Launch with other paths, or have that holder release them or hand them over (lease_release, lease_transfer)` }
  }
  lifetime.strict = strict
  lifetime.untilSettled = launch.untilSettled === true
  return { ok: true, strict, leases: taken.leases }
}

export async function settleLaneLeases(root: string, agentId: string): Promise<void> {
  const holder = projectLeaseHolder(agentId)
  const lifetime = crewmateLifetimes.get(crewmateKey(holder))
  if (lifetime !== undefined) {
    lifetime.untilSettled = false
    if (!lifetime.running) lifetime.ended = true
  }
  await releaseEverywhere(holder, `lane ${agentId}`)
  await releaseHeldBy(primaryStoreRoute(root), holder)
  forgetEndedLifetimes()
}
