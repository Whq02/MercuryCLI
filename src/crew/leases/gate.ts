import { lstatSync } from 'node:fs'
import * as path from 'node:path'
import type { LeaseHolder } from '../../engine/run-owner/ownerContext.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { getStartingCwd } from '../../platform/files/cwd.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import {
  advanceLeaseGeneration,
  checkedLeaseStorage,
  closeLeaseDatabase,
  deleteHolderRows,
  foreignLeasesCovering,
  foreignLeasesInside,
  hasUnreadHolders,
  leaseGenerationOf,
  migrateLeaseSchema,
  openLeaseDatabase,
  ownCovering,
  ownLeasePaths,
  readHoldersFromRecords,
  statementCaching,
  type LeaseDatabase,
  type ProjectLease,
} from './leaseDb.js'
import { MAIN_AGENT, actingLeaseHolder, actingLeaseScope, crewmateKey, holderName, otherProcessHolderAlive, validateHolder } from './leaseHolders.js'
import { WHOLE_TREE, coveringDirectories } from './leaseKeys.js'
import { checkoutOf, leaseTargetsOf, primaryStoreRoute, storeRoutesOf, type LeaseTarget, type StoreRoute } from './leaseRoutes.js'
import { leaseHolderEndedHere, leaseHolderIdleHere, leaseHolderStrictHere } from './store.js'

export interface LeaseRefusal {
  kind: 'held' | 'unowned' | 'outside_workspace' | 'store_unreadable'
  target: string
  leasedPath?: string
  holder?: LeaseHolder
  remedy: string
  message: string
}

export class LeaseRefusedError extends Error {
  readonly refusal: LeaseRefusal
  constructor(refusal: LeaseRefusal) {
    super(refusal.message)
    this.name = 'LeaseRefusedError'
    this.refusal = refusal
  }
}

interface GateHandle {
  file: string
  db: LeaseDatabase
  ino: number
  dev: number
  version: number
  empty: boolean | undefined
  free: Set<string>
  pinned: number
  usedAt: number
}

interface Fence {
  root: string
  top: string
}

const GATE_BUSY_MS = 200
const HANDLE_IDLE_MS = 5000
const DEAD_PAGE = 32
const FREE_LIMIT = 512
const SHOWN_OWN_LEASES = 6
const handles = new Map<string, GateHandle>()
let sweeper: ReturnType<typeof startInterval> | undefined
let closedAtExit = false

function closeHandle(handle: GateHandle): void {
  handles.delete(handle.file)
  closeLeaseDatabase(handle.db)
  if (handles.size === 0 && sweeper !== undefined) {
    stopInterval(sweeper)
    sweeper = undefined
  }
}

function sweepIdleHandles(): void {
  const now = Date.now()
  for (const handle of [...handles.values()]) if (handle.pinned === 0 && now - handle.usedAt > HANDLE_IDLE_MS) closeHandle(handle)
}

function closeHandlesAtExit(): void {
  if (closedAtExit) return
  closedAtExit = true
  registerCleanup(async () => {
    for (const handle of [...handles.values()]) if (handle.pinned === 0) closeHandle(handle)
  })
}

function openHandle(route: StoreRoute, ino: number, dev: number): GateHandle | null {
  if (!checkedLeaseStorage(route.file, false)) return null
  const raw = openLeaseDatabase(route.file, false, GATE_BUSY_MS)
  try {
    migrateLeaseSchema(raw)
  } catch (error) {
    closeLeaseDatabase(raw)
    throw error
  }
  const handle: GateHandle = { file: route.file, db: statementCaching(raw), ino, dev, version: -1, empty: undefined, free: new Set(), pinned: 0, usedAt: Date.now() }
  handles.set(route.file, handle)
  closeHandlesAtExit()
  if (sweeper === undefined) {
    sweeper = startInterval(sweepIdleHandles, HANDLE_IDLE_MS)
    sweeper.unref()
  }
  return handle
}

function handleFor(route: StoreRoute): GateHandle | null {
  const known = handles.get(route.file)
  if (known !== undefined && known.pinned > 0) return known
  const entry = lstatSync(route.file, { throwIfNoEntry: false })
  if (entry === undefined) {
    if (known !== undefined) closeHandle(known)
    return null
  }
  if (known !== undefined) {
    if (known.ino === entry.ino && known.dev === entry.dev) {
      known.usedAt = Date.now()
      return known
    }
    closeHandle(known)
  }
  return openHandle(route, entry.ino, entry.dev)
}

function forgetVerdicts(handle: GateHandle): void {
  handle.empty = undefined
  handle.free.clear()
}

function writeThrough(handle: GateHandle, change: () => void): boolean {
  if (handle.pinned > 0) {
    change()
    advanceLeaseGeneration(handle.db)
    forgetVerdicts(handle)
    return true
  }
  try {
    handle.db.exec('BEGIN IMMEDIATE')
  } catch (error) {
    logForDebugging(`lease gate: ${handle.file} is busy, so this write to it waits for the next operation: ${String(error)}`)
    return false
  }
  try {
    change()
    advanceLeaseGeneration(handle.db)
    handle.db.exec('COMMIT')
  } catch (error) {
    handle.db.exec('ROLLBACK')
    throw error
  } finally {
    forgetVerdicts(handle)
  }
  return true
}

function refreshed(handle: GateHandle): GateHandle {
  const version = Number(handle.db.prepare('PRAGMA data_version').get()?.data_version ?? 0)
  if (version === handle.version) return handle
  handle.version = version
  forgetVerdicts(handle)
  if (hasUnreadHolders(handle.db)) writeThrough(handle, () => readHoldersFromRecords(handle.db))
  return handle
}

function storeIsEmpty(handle: GateHandle): boolean {
  handle.empty ??= handle.db.prepare('SELECT 1 AS found FROM leases LIMIT 1').get() == null
  return handle.empty
}

function holderLive(route: StoreRoute, holder: LeaseHolder): boolean {
  if (holder.pid !== process.pid) return otherProcessHolderAlive(holder)
  return !leaseHolderEndedHere(route.root, holder)
}

function reap(handle: GateHandle, dead: readonly LeaseHolder[]): void {
  if (dead.length === 0) return
  try {
    writeThrough(handle, () => {
      for (const holder of dead) deleteHolderRows(handle.db, holder)
    })
  } catch (error) {
    logForDebugging(`lease gate: the leases of ${dead.length} ended holder(s) in ${handle.file} stay until the next operation: ${String(error)}`)
  }
}

function liveForeignLease(handle: GateHandle, route: StoreRoute, target: string, holder: LeaseHolder): ProjectLease | null {
  const verdicts = new Map<string, boolean>()
  const dead: LeaseHolder[] = []
  const live = (lease: ProjectLease): boolean => {
    const key = `${crewmateKey(lease.holder)}\0${lease.holder.procStart ?? ''}`
    let alive = verdicts.get(key)
    if (alive === undefined) {
      alive = holderLive(route, lease.holder)
      verdicts.set(key, alive)
      if (!alive) dead.push(lease.holder)
    }
    return alive
  }
  let found = foreignLeasesCovering(handle.db, target, holder).find(live) ?? null
  for (let offset = 0; found === null; offset += DEAD_PAGE) {
    const page = foreignLeasesInside(handle.db, target, holder, DEAD_PAGE, offset)
    found = page.find(live) ?? null
    if (page.length < DEAD_PAGE) break
  }
  reap(handle, dead)
  return found
}

function sameAgentWords(holder: LeaseHolder, acting: LeaseHolder): string {
  if (holder.pid !== process.pid || holder.sessionId !== acting.sessionId) {
    return `It belongs to another Mercury session: wait until that session releases it, or ask whoever runs it to release it or hand it over (lease_transfer); lease_list shows every holder.`
  }
  const who = holderName(holder)
  if (leaseHolderIdleHere(holder)) return `${who} has finished its run and holds the path until its work is folded: wait for the fold, or ask the lead on the crew board to release it (lease_release with agentId ${holder.agentId}); lease_list shows every holder.`
  return `Ask ${who} on the crew board to release it or hand it over (lease_transfer), or wait until the lease ends; lease_list shows every holder.`
}

function heldRefusal(target: LeaseTarget, lease: ProjectLease, acting: LeaseHolder): LeaseRefusal {
  const where = lease.path === target.rel
    ? 'it is'
    : coveringDirectories(target.rel).includes(lease.path)
      ? `it is under ${lease.path},`
      : target.rel === WHOLE_TREE || lease.path.startsWith(target.rel)
        ? `${lease.path} lies inside it and is`
        : `${lease.path} is the same path and is`
  const remedy = sameAgentWords(lease.holder, acting)
  const shown = target.rel === WHOLE_TREE ? target.route.top : target.rel
  return {
    kind: 'held',
    target: target.rel,
    leasedPath: lease.path,
    holder: lease.holder,
    remedy,
    message: `Writing ${shown} is refused: ${where} leased by ${holderName(lease.holder)} (session ${lease.holder.sessionId}, pid ${lease.holder.pid}). ${remedy}`,
  }
}

function unownedRefusal(handle: GateHandle | null, target: LeaseTarget, acting: LeaseHolder): LeaseRefusal {
  const own = handle === null ? [] : ownLeasePaths(handle.db, acting, SHOWN_OWN_LEASES + 1)
  const holds = own.length === 0 ? 'it holds none' : `it holds ${own.slice(0, SHOWN_OWN_LEASES).join(', ')}${own.length > SHOWN_OWN_LEASES ? ' and more' : ''}`
  const remedy = 'Take the path with lease_take, or ask its holder on the crew board to hand it over (lease_transfer); lease_list shows every holder.'
  return {
    kind: 'unowned',
    target: target.rel,
    remedy,
    message: `Writing ${target.rel} is refused: this agent writes inside the repository only where it holds a lease, and no lease of its own covers ${target.rel} (${holds}). ${remedy}`,
  }
}

function fenceRefusal(absolute: string, routes: readonly StoreRoute[], fence: Fence): LeaseRefusal | null {
  const nearest = routes.find(route => route.git)
  if (nearest === undefined || nearest.root !== fence.root || nearest.top === fence.top) return null
  const target = leaseTargetsOf(absolute).find(candidate => candidate.route === nearest)
  if (target === undefined) return null
  const inside = target.rel === WHOLE_TREE ? fence.top : path.join(fence.top, target.rel)
  const remedy = `Write ${inside} instead: work lands in the other checkout when this lane is folded.`
  return {
    kind: 'outside_workspace',
    target: target.rel,
    remedy,
    message: `Writing ${absolute} is refused: this lane works in its own worktree ${fence.top}, and ${nearest.top} is another checkout of the same repository. ${remedy}`,
  }
}

function unreadableRefusal(absolute: string, route: StoreRoute, error: unknown): LeaseRefusal {
  const remedy = `Repair or remove ${route.file}, then write again.`
  return {
    kind: 'store_unreadable',
    target: absolute,
    remedy,
    message: `Writing ${absolute} is refused: the lease store ${route.file} cannot be read (${error instanceof Error ? error.message : String(error)}), so nothing shows whether another agent holds this path. ${remedy}`,
  }
}

function insideScratchpad(absolute: string, scratchpad: (() => string) | undefined): boolean {
  if (scratchpad === undefined) return false
  const rel = path.relative(scratchpad(), absolute)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function verdictFor(absolute: string, holder: LeaseHolder, owned: { home: string; scratchpad?: () => string } | null, fence: Fence | null): LeaseRefusal | null {
  const routes = storeRoutesOf(absolute)
  if (fence !== null) {
    const escaped = fenceRefusal(absolute, routes, fence)
    if (escaped !== null) return escaped
  }
  const home = owned !== null && routes.some(route => route.root === owned.home) && !insideScratchpad(absolute, owned.scratchpad) ? owned.home : null
  let targets: LeaseTarget[] | undefined
  for (const route of routes) {
    let handle: GateHandle | null
    try {
      handle = handleFor(route)
      if (handle !== null) refreshed(handle)
    } catch (error) {
      return unreadableRefusal(absolute, route, error)
    }
    const strictHere = route.root === home
    if (handle === null && !strictHere) continue
    targets ??= leaseTargetsOf(absolute)
    const target = targets.find(candidate => candidate.route === route)
    if (target === undefined) continue
    if (handle !== null && !storeIsEmpty(handle)) {
      const key = `${crewmateKey(holder)}\0${holder.procStart ?? ''}\0${target.rel}`
      if (!handle.free.has(key)) {
        const lease = liveForeignLease(handle, route, target.rel, holder)
        if (lease !== null) return heldRefusal(target, lease, holder)
        if (handle.free.size > FREE_LIMIT) handle.free.clear()
        handle.free.add(key)
      }
    }
    if (strictHere && (handle === null || ownCovering(handle.db, target.rel, holder) === null)) return unownedRefusal(handle, target, holder)
  }
  return null
}

function homeOf(directory: string): string | null {
  const checkout = checkoutOf(directory)
  if (checkout !== null) return checkout.root
  try {
    return primaryStoreRoute(directory).root
  } catch (error) {
    logForDebugging(`lease gate: ${directory} names no project, so strict ownership has nothing to bind: ${String(error)}`)
    return null
  }
}

function fenceOf(holder: LeaseHolder): Fence | null {
  if (holder.agentId === MAIN_AGENT || holder.pid !== process.pid) return null
  const checkout = checkoutOf(getStartingCwd())
  return checkout === null || checkout.root === checkout.top ? null : checkout
}

function absoluteTarget(root: string, target: string): string {
  const absolute = path.resolve(root, target)
  return target.endsWith(path.sep) || target.endsWith(path.posix.sep) ? `${absolute}${path.sep}` : absolute
}

function refusalAmong(root: string, targetPaths: readonly string[], named: LeaseHolder | undefined): LeaseRefusal | null {
  const holder = named ?? actingLeaseHolder()
  validateHolder(holder)
  const scope = named === undefined ? actingLeaseScope() : undefined
  const strict = leaseHolderStrictHere(holder) || scope?.requireOwned === true
  const home = strict ? homeOf(named === undefined ? getStartingCwd() : root) : null
  const owned = home === null ? null : { home, scratchpad: scope?.scratchpad }
  const fence = named === undefined ? fenceOf(holder) : null
  for (const target of targetPaths) {
    const refusal = verdictFor(absoluteTarget(root, target), holder, owned, fence)
    if (refusal !== null) return refusal
  }
  return null
}

export function leaseFenceRefusalFor(directories: readonly string[]): LeaseRefusal | null {
  const fence = fenceOf(actingLeaseHolder())
  if (fence === null) return null
  for (const directory of directories) {
    const absolute = absoluteTarget(getStartingCwd(), directory)
    const escaped = fenceRefusal(absolute, storeRoutesOf(absolute), fence)
    if (escaped !== null) return escaped
  }
  return null
}

export function leasesMayBind(directory: string): boolean {
  const absolute = absoluteTarget(getStartingCwd(), directory)
  for (const route of storeRoutesOf(absolute)) {
    try {
      const handle = handleFor(route)
      if (handle !== null && !storeIsEmpty(refreshed(handle))) return true
    } catch (error) {
      logForDebugging(`lease gate: ${route.file} could not be read, so its leases are taken to bind: ${String(error)}`)
      return true
    }
  }
  return actingLeaseScope()?.requireOwned === true || leaseHolderStrictHere(actingLeaseHolder())
}

export function leaseRefusalFor(root: string, targetPaths: readonly string[], holder?: LeaseHolder): LeaseRefusal | null {
  return refusalAmong(root, targetPaths, holder)
}

export function assertLeaseAllowsWrite(root: string, targetPaths: readonly string[], currentHolder?: LeaseHolder): void {
  const refusal = refusalAmong(root, targetPaths, currentHolder)
  if (refusal !== null) throw new LeaseRefusedError(refusal)
}

function pin(handle: GateHandle): boolean {
  if (handle.pinned > 0) {
    handle.pinned++
    return true
  }
  try {
    handle.db.exec('BEGIN IMMEDIATE')
  } catch (error) {
    logForDebugging(`lease gate: ${handle.file} is busy, so this write is checked without holding it: ${String(error)}`)
    return false
  }
  handle.pinned = 1
  return true
}

function unpin(handle: GateHandle): void {
  handle.pinned--
  if (handle.pinned > 0) return
  try {
    handle.db.exec('COMMIT')
  } catch (error) {
    logForDebugging(`lease gate: ${handle.file} was not released cleanly: ${String(error)}`)
    closeHandle(handle)
  }
}

export function writeUnderLease<T>(targetPaths: readonly string[], write: () => T, holder?: LeaseHolder): T {
  const pinned: GateHandle[] = []
  try {
    const files = new Map<string, StoreRoute>()
    for (const target of targetPaths) for (const route of storeRoutesOf(absoluteTarget(getStartingCwd(), target))) files.set(route.file, route)
    for (const file of [...files.keys()].sort()) {
      let handle: GateHandle | null = null
      try {
        handle = handleFor(files.get(file)!)
      } catch (error) {
        logForDebugging(`lease gate: ${file} could not be opened to hold it: ${String(error)}`)
      }
      if (handle !== null && pin(handle)) pinned.push(handle)
    }
    assertLeaseAllowsWrite(getStartingCwd(), targetPaths, holder)
    return write()
  } finally {
    for (const handle of pinned.reverse()) unpin(handle)
  }
}

export function leaseGeneration(root: string): number {
  const handle = handleFor(primaryStoreRoute(root))
  return handle === null ? 0 : leaseGenerationOf(handle.db)
}
