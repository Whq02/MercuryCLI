import { lstatSync } from 'node:fs'
import * as path from 'node:path'
import type { LeaseHolder, LeaseScope } from '../../engine/run-owner/ownerContext.js'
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
  foreignNamesIn,
  hasForeignLease,
  hasUnreadHolders,
  leaseNoticesOf,
  leaseStoreFaultOf,
  migrateLeaseSchema,
  openLeaseDatabase,
  ownCovering,
  ownLeasePaths,
  readHoldersFromRecords,
  setLeaseStoreAside,
  statementCaching,
  type LeaseDatabase,
  type LeaseNotice,
  type LeaseStoreFault,
  type ProjectLease,
} from './leaseDb.js'
import { MAIN_AGENT, actingLeaseHolder, actingLeaseScope, asActingLeaseHolder, crewmateKey, holderName, otherProcessHolderAlive, validateHolder } from './leaseHolders.js'
import { WHOLE_TREE, coveringDirectories } from './leaseKeys.js'
import { checkoutOf, forgetPathFacts, leaseTargetsOf, pathsNamedIn, primaryStoreRoute, realLeasePath, storeRoutesOf, type LeaseTarget, type StoreRoute } from './leaseRoutes.js'
import { leaseHolderEndedHere, leaseHolderHears, leaseHolderIdleHere, leaseHolderSince, leaseHolderStrictHere } from './store.js'

export interface LeaseRefusal {
  kind: 'held' | 'unowned' | 'outside_workspace' | 'leases_lost' | 'store_busy' | 'store_unreadable'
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
  notices: LeaseNotice[] | undefined
  free: Set<string>
  pinned: number
}

interface Fence {
  root: string
  top: string
}

type Reach = 'written' | 'named' | 'added'

const READ_BUSY_MS = 3000
const DEAD_PAGE = 32
const FREE_LIMIT = 512
const SHOWN_OWN_LEASES = 6
const HELD_NAMES = 256
const NAME_IN_QUOTES = /(['"`])([^'"`\\/\r\n]+)\1/g
const handles = new Map<string, GateHandle>()
let closedAtExit = false
let callsInFlight = 0

function closeHandle(handle: GateHandle): void {
  handles.delete(handle.file)
  closeLeaseDatabase(handle.db)
}

function closeUnheldHandles(): void {
  for (const handle of [...handles.values()]) if (handle.pinned === 0) closeHandle(handle)
}

function callEnded(): void {
  callsInFlight--
  if (callsInFlight === 0) closeUnheldHandles()
}

export function withActingLeaseHolder<T>(agentId: string | undefined, work: () => T, acting: { seat?: string; requireOwned?: boolean; scratchpad?: () => string } = {}): T {
  callsInFlight++
  let result: T
  try {
    result = asActingLeaseHolder(agentId, work, acting)
  } catch (error) {
    callEnded()
    throw error
  }
  if (result instanceof Promise) return result.finally(callEnded) as T
  callEnded()
  return result
}

function closeHandlesAtExit(): void {
  if (closedAtExit) return
  closedAtExit = true
  registerCleanup(async () => {
    for (const handle of [...handles.values()]) if (handle.pinned === 0) closeHandle(handle)
  })
}

function openHandle(route: StoreRoute): GateHandle | null {
  if (!checkedLeaseStorage(route.file, false)) return null
  const entry = lstatSync(route.file)
  const raw = openLeaseDatabase(route.file, false, READ_BUSY_MS)
  try {
    migrateLeaseSchema(raw)
  } catch (error) {
    closeLeaseDatabase(raw)
    throw error
  }
  const handle: GateHandle = { file: route.file, db: statementCaching(raw), ino: entry.ino, dev: entry.dev, version: -1, empty: undefined, notices: undefined, free: new Set(), pinned: 0 }
  handles.set(route.file, handle)
  closeHandlesAtExit()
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
    if (known.ino === entry.ino && known.dev === entry.dev) return known
    closeHandle(known)
  }
  return openHandle(route)
}

function forgetVerdicts(handle: GateHandle): void {
  handle.empty = undefined
  handle.notices = undefined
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

function liveForeignLease(handle: GateHandle, route: StoreRoute, target: string, holder: LeaseHolder, reach: Reach): ProjectLease | null {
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
  for (let offset = 0; found === null && reach === 'written'; offset += DEAD_PAGE) {
    const page = foreignLeasesInside(handle.db, target, holder, DEAD_PAGE, offset)
    found = page.find(live) ?? null
    if (page.length < DEAD_PAGE) break
  }
  reap(handle, dead)
  return found
}

function remedyFor(holder: LeaseHolder, acting: LeaseHolder): string {
  if (holder.pid !== process.pid || holder.sessionId !== acting.sessionId) {
    return 'It belongs to another Mercury session: wait until that session releases it, or ask whoever runs it to release it or hand it over (lease_transfer); lease_list shows every holder.'
  }
  const who = holderName(holder)
  if (leaseHolderIdleHere(holder)) return `${who} has finished its run and holds the path until its work is folded: wait for the fold, or ask the lead on the crew board to release it (lease_release with agentId ${holder.agentId}); lease_list shows every holder.`
  return `Ask ${who} on the crew board to release it or hand it over (lease_transfer), or wait until the lease ends; lease_list shows every holder.`
}

function refusedWords(reach: Reach, shown: string): string {
  if (reach === 'named') return `This command is refused: it names ${shown} and nothing shows that it only reads it;`
  return reach === 'added' ? `Saving a new file into ${shown} is refused:` : `Writing ${shown} is refused:`
}

const READ_INSTEAD = ' To read it, use Read or a read-only command such as cat, grep or diff.'

function heldRefusal(target: LeaseTarget, lease: ProjectLease, acting: LeaseHolder, reach: Reach): LeaseRefusal {
  const where = lease.path === target.rel
    ? 'it is'
    : coveringDirectories(target.rel).includes(lease.path)
      ? `it is under ${lease.path},`
      : target.rel === WHOLE_TREE || lease.path.startsWith(target.rel)
        ? `${lease.path} lies inside it and is`
        : `${lease.path} is the same path and is`
  const remedy = remedyFor(lease.holder, acting)
  const shown = target.rel === WHOLE_TREE ? target.route.top : target.rel
  return {
    kind: 'held',
    target: target.rel,
    leasedPath: lease.path,
    holder: lease.holder,
    remedy,
    message: `${refusedWords(reach, shown)} ${where} leased by ${holderName(lease.holder)} (session ${lease.holder.sessionId}, pid ${lease.holder.pid}). ${remedy}${reach === 'named' ? READ_INSTEAD : ''}`,
  }
}

function storeRefusal(target: LeaseTarget, lease: ProjectLease | null, reach: Reach): LeaseRefusal {
  const remedy = 'Only the lease tools write it: lease_release gives up a lease of your own, and lease_list shows every holder.'
  const holds = lease === null ? '' : `, and it holds ${lease.path} for ${holderName(lease.holder)} (session ${lease.holder.sessionId}, pid ${lease.holder.pid})`
  return {
    kind: lease === null ? 'unowned' : 'held',
    target: target.rel,
    ...(lease === null ? {} : { leasedPath: lease.path, holder: lease.holder }),
    remedy,
    message: `${refusedWords(reach, target.rel)} it ${target.storage === 'home' ? 'holds' : 'is'} the lease store of this repository${holds}. ${remedy}`,
  }
}

function unownedRefusal(handle: GateHandle | null, target: LeaseTarget, acting: LeaseHolder, reach: Reach): LeaseRefusal {
  const own = handle === null ? [] : ownLeasePaths(handle.db, acting, SHOWN_OWN_LEASES + 1)
  const holds = own.length === 0 ? 'it holds none' : `it holds ${own.slice(0, SHOWN_OWN_LEASES).join(', ')}${own.length > SHOWN_OWN_LEASES ? ' and more' : ''}`
  const remedy = 'Take the path with lease_take, or ask its holder on the crew board to hand it over (lease_transfer); lease_list shows every holder.'
  return {
    kind: 'unowned',
    target: target.rel,
    remedy,
    message: `${refusedWords(reach, target.rel)} this agent writes inside the repository only where it holds a lease, and no lease of its own covers ${target.rel} (${holds}). ${remedy}`,
  }
}

function fenceRefusal(absolute: string, routes: readonly StoreRoute[], fence: Fence, reach: Reach): LeaseRefusal | null {
  const nearest = routes.find(route => route.git && route.root === fence.root)
  if (nearest === undefined || nearest.top === fence.top) return null
  const target = leaseTargetsOf(absolute).find(candidate => candidate.route === nearest)
  if (target === undefined) return null
  const inside = target.rel === WHOLE_TREE ? fence.top : path.join(fence.top, target.rel)
  const remedy = `Write ${inside} instead: work lands in the other checkout when this lane is folded.`
  return {
    kind: 'outside_workspace',
    target: target.rel,
    remedy,
    message: `${refusedWords(reach, absolute)} this lane works in its own worktree ${fence.top}, and ${nearest.top} is another checkout of the same repository. ${remedy}${reach === 'named' ? READ_INSTEAD : ''}`,
  }
}

function faultRefusal(absolute: string, route: StoreRoute, fault: LeaseStoreFault, error: unknown): LeaseRefusal {
  const reason = error instanceof Error ? error.message : String(error)
  if (fault === 'busy') {
    const remedy = 'This passes by itself: write again.'
    return {
      kind: 'store_busy',
      target: absolute,
      remedy,
      message: `Writing ${absolute} is held back: the lease store ${route.file} stayed locked by another process for ${READ_BUSY_MS / 1000} seconds, so nothing shows yet whether another agent holds this path. ${remedy}`,
    }
  }
  const remedy = `Make ${route.file} readable and writable for this user, or remove it, then write again.`
  return {
    kind: 'store_unreadable',
    target: absolute,
    remedy,
    message: `Writing ${absolute} is refused: the lease store ${route.file} cannot be opened (${reason}), so nothing shows whether another agent holds this path. ${remedy}`,
  }
}

function untoldNotice(handle: GateHandle, route: StoreRoute, holder: LeaseHolder): LeaseNotice | null {
  handle.notices ??= leaseNoticesOf(handle.db)
  if (handle.notices.length === 0) return null
  const since = leaseHolderSince(route.root, holder)
  if (since === undefined) return null
  for (const notice of handle.notices) {
    if (Date.parse(notice.at) >= since && leaseHolderHears(route.root, holder, notice.at)) return notice
  }
  return null
}

function lostRefusal(target: LeaseTarget, notice: LeaseNotice): LeaseRefusal {
  const remedy = 'Take your leases again with lease_take, then write again.'
  return { kind: 'leases_lost', target: target.rel, remedy, message: `Writing ${target.rel} is held back once: ${notice.words} ${remedy}` }
}

function insideScratchpad(absolute: string, scratchpad: (() => string) | undefined): boolean {
  if (scratchpad === undefined) return false
  let home: string
  try {
    home = realLeasePath(scratchpad())
  } catch (error) {
    logForDebugging(`lease gate: this agent's scratchpad could not be told, so ${absolute} is read as outside it: ${String(error)}`)
    return false
  }
  const rel = path.relative(home, realLeasePath(absolute))
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function routeVerdict(route: StoreRoute, holder: LeaseHolder, strictHere: boolean, targets: () => LeaseTarget[], reach: Reach): LeaseRefusal | null {
  const handle = handleFor(route)
  if (handle !== null) refreshed(handle)
  if (handle === null && !strictHere) return null
  const target = targets().find(candidate => candidate.route === route)
  if (target === undefined) return null
  if (handle !== null) {
    const notice = untoldNotice(handle, route, holder)
    if (notice !== null) return lostRefusal(target, notice)
    if (target.storage !== undefined) {
      if (target.storage === 'home' && reach === 'named') return null
      const lease = storeIsEmpty(handle) ? null : liveForeignLease(handle, route, WHOLE_TREE, holder, 'written')
      return lease !== null || strictHere ? storeRefusal(target, lease, reach) : null
    }
    if (!storeIsEmpty(handle)) {
      const key = `${crewmateKey(holder)}\0${holder.procStart ?? ''}\0${reach}\0${target.rel}`
      if (!handle.free.has(key)) {
        const lease = liveForeignLease(handle, route, target.rel, holder, reach)
        if (lease !== null) return heldRefusal(target, lease, holder, reach)
        if (handle.free.size > FREE_LIMIT) handle.free.clear()
        handle.free.add(key)
      }
    }
  }
  return strictHere && (handle === null || ownCovering(handle.db, target.rel, holder) === null) ? unownedRefusal(handle, target, holder, reach) : null
}

function verdictFor(absolute: string, holder: LeaseHolder, owned: { home: string; scratchpad?: () => string } | null, fence: Fence | null, reach: Reach): LeaseRefusal | null {
  const routes = storeRoutesOf(absolute)
  if (fence !== null) {
    const escaped = fenceRefusal(absolute, routes, fence, reach)
    if (escaped !== null) return escaped
  }
  const home = owned !== null && routes.some(route => route.root === owned.home) && !insideScratchpad(absolute, owned.scratchpad) ? owned.home : null
  let known: LeaseTarget[] | undefined
  const targets = (): LeaseTarget[] => known ??= leaseTargetsOf(absolute)
  for (const route of routes) {
    for (let mended = false; ; mended = true) {
      try {
        const refusal = routeVerdict(route, holder, route.root === home, targets, reach)
        if (refusal !== null) return refusal
        break
      } catch (error) {
        const fault = leaseStoreFaultOf(error)
        const open = handles.get(route.file)
        if (open !== undefined && (open.pinned === 0 || fault === 'damaged')) closeHandle(open)
        if (fault !== 'damaged' || mended) return faultRefusal(absolute, route, fault, error)
        try {
          setLeaseStoreAside(route.file, error, READ_BUSY_MS)
        } catch (failure) {
          return faultRefusal(absolute, route, 'unreadable', failure)
        }
      }
    }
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

function refusalAmong(root: string, targetPaths: readonly string[], named: LeaseHolder | undefined, reach: Reach): LeaseRefusal | null {
  const holder = named ?? actingLeaseHolder()
  validateHolder(holder)
  const scope = named === undefined ? actingLeaseScope() : undefined
  const strict = reach !== 'named' && (leaseHolderStrictHere(holder) || scope?.requireOwned === true)
  const home = strict ? homeOf(named === undefined ? getStartingCwd() : root) : null
  const owned = home === null ? null : { home, scratchpad: scope?.scratchpad }
  const fence = named === undefined ? fenceOf(holder) : null
  for (const target of targetPaths) {
    const refusal = verdictFor(absoluteTarget(root, target), holder, owned, fence, reach)
    if (refusal !== null) return refusal
  }
  return null
}

export function leaseFenceRefusalFor(directories: readonly string[]): LeaseRefusal | null {
  const fence = fenceOf(actingLeaseHolder())
  if (fence === null) return null
  for (const directory of directories) {
    const absolute = absoluteTarget(getStartingCwd(), directory)
    const escaped = fenceRefusal(absolute, storeRoutesOf(absolute), fence, 'written')
    if (escaped !== null) return escaped
  }
  return null
}

export function leaseLaneWorktree(): string | null {
  return fenceOf(actingLeaseHolder())?.top ?? null
}

export function shellCommandsShown(): NonNullable<LeaseScope['shellShown']> | undefined {
  return actingLeaseScope()?.shellShown
}

function atTheGate<T>(check: () => T): T {
  try {
    return check()
  } finally {
    if (callsInFlight === 0) closeUnheldHandles()
  }
}

export function leasesMayBind(directory: string): boolean {
  const absolute = absoluteTarget(getStartingCwd(), directory)
  return atTheGate(() => {
    const holder = actingLeaseHolder()
    for (const route of storeRoutesOf(absolute)) {
      try {
        const handle = handleFor(route)
        if (handle !== null && hasForeignLease(refreshed(handle).db, holder)) return true
      } catch (error) {
        logForDebugging(`lease gate: ${route.file} could not be read, so its leases are taken to bind: ${String(error)}`)
        return true
      }
    }
    return actingLeaseScope()?.requireOwned === true || leaseHolderStrictHere(holder)
  })
}

export function leaseNoticeFor(root: string, holder: LeaseHolder): string | null {
  const route = primaryStoreRoute(root)
  return atTheGate(() => {
    try {
      const handle = handleFor(route)
      return handle === null ? null : untoldNotice(refreshed(handle), route, holder)?.words ?? null
    } catch (error) {
      logForDebugging(`lease gate: ${route.file} could not be read for its notices: ${String(error)}`)
      return null
    }
  })
}

export function leaseStoreFacts(directory: string): { file: string; leases: number; holders: number } | null {
  return atTheGate(() => {
    try {
      const route = primaryStoreRoute(directory)
      const handle = handleFor(route)
      if (handle === null) return null
      const counted = refreshed(handle).db.prepare('SELECT COUNT(*) AS leases, COUNT(DISTINCT session || char(0) || agent || char(0) || pid) AS holders FROM leases').get()
      return { file: route.file, leases: Number(counted?.leases ?? 0), holders: Number(counted?.holders ?? 0) }
    } catch (error) {
      logForDebugging(`lease gate: the leases of ${directory} could not be counted: ${String(error)}`)
      return null
    }
  })
}

export function leaseRefusalFor(root: string, targetPaths: readonly string[], holder?: LeaseHolder): LeaseRefusal | null {
  return atTheGate(() => refusalAmong(root, targetPaths, holder, 'written'))
}

export function leaseRefusalForNamed(root: string, namedPaths: readonly string[]): LeaseRefusal | null {
  return atTheGate(() => refusalAmong(root, namedPaths, undefined, 'named'))
}

export function leaseRefusalForNewFilesIn(root: string, folders: readonly string[]): LeaseRefusal | null {
  return atTheGate(() => refusalAmong(root, folders.map(folder => `${folder}${path.sep}`), undefined, 'added'))
}

function namesOthersHoldIn(directory: string, holder: LeaseHolder): Set<string> {
  const names = new Set<string>()
  for (const target of leaseTargetsOf(`${path.resolve(directory)}${path.sep}`)) {
    if (target.storage !== undefined) continue
    try {
      const handle = handleFor(target.route)
      if (handle === null || storeIsEmpty(refreshed(handle))) continue
      for (const name of foreignNamesIn(handle.db, target.rel, holder, HELD_NAMES)) names.add(name.toLowerCase())
    } catch (error) {
      logForDebugging(`lease gate: ${target.route.file} could not be read for the names other agents lease in ${directory}: ${String(error)}`)
    }
  }
  return names
}

export function leasePathsNamedIn(text: string, root: string): string[] {
  const named = pathsNamedIn(text, root)
  const held = atTheGate(() => namesOthersHoldIn(root, actingLeaseHolder()))
  if (held.size === 0) return named
  for (const found of text.matchAll(NAME_IN_QUOTES)) if (held.has(found[2]!.normalize('NFC').toLowerCase())) named.push(path.resolve(root, found[2]!))
  return named
}

export function leaseRefusalForProgram(root: string, text: string, written: readonly string[]): LeaseRefusal | null {
  return leaseRefusalFor(root, written) ?? leaseRefusalForNamed(root, leasePathsNamedIn(text, root))
}

export function assertLeaseAllowsWrite(root: string, targetPaths: readonly string[], currentHolder?: LeaseHolder): void {
  const refusal = leaseRefusalFor(root, targetPaths, currentHolder)
  if (refusal !== null) throw new LeaseRefusedError(refusal)
}

function pin(handle: GateHandle): void {
  if (handle.pinned === 0) handle.db.exec('BEGIN IMMEDIATE')
  handle.pinned++
}

function holdStores(stores: ReadonlyMap<string, { route: StoreRoute; target: string }>, pinned: GateHandle[]): boolean {
  let every = true
  for (const file of [...stores.keys()].sort()) {
    if (pinned.some(handle => handle.file === file)) continue
    const { route, target } = stores.get(file)!
    try {
      const handle = handleFor(route)
      if (handle === null) continue
      pin(handle)
      pinned.push(handle)
    } catch (error) {
      if (leaseStoreFaultOf(error) === 'busy') throw new LeaseRefusedError(faultRefusal(target, route, 'busy', error))
      logForDebugging(`lease gate: ${file} could not be held for this write, so the check that follows mends it or refuses: ${String(error)}`)
      every = false
    }
  }
  return every
}

function unpin(handle: GateHandle): void {
  handle.pinned--
  if (handle.pinned > 0 || handles.get(handle.file) !== handle) return
  try {
    handle.db.exec('COMMIT')
  } catch (error) {
    logForDebugging(`lease gate: ${handle.file} was not released cleanly: ${String(error)}`)
    closeHandle(handle)
  }
}

export function writeUnderLease<T>(targetPaths: readonly string[], write: () => T, holder?: LeaseHolder): T {
  const pinned: GateHandle[] = []
  return atTheGate(() => {
    try {
      const root = getStartingCwd()
      const stores = new Map<string, { route: StoreRoute; target: string }>()
      for (const target of targetPaths) {
        const absolute = absoluteTarget(root, target)
        forgetPathFacts(absolute)
        for (const route of storeRoutesOf(absolute)) if (!stores.has(route.file)) stores.set(route.file, { route, target: absolute })
      }
      for (let again = false; ; again = true) {
        const held = holdStores(stores, pinned)
        const refusal = refusalAmong(root, targetPaths, holder, 'written')
        if (refusal !== null) throw new LeaseRefusedError(refusal)
        const standing = pinned.filter(handle => handles.get(handle.file) === handle)
        const setAside = standing.length < pinned.length
        if (setAside) pinned.splice(0, pinned.length, ...standing)
        if ((held && !setAside) || again) break
      }
      return write()
    } finally {
      for (const handle of pinned.reverse()) unpin(handle)
    }
  })
}

export function freshLeasePaths(): void {
  forgetPathFacts()
}
