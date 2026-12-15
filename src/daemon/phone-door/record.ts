import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { familyHomes, firstProfileHome } from '../../platform/profiles/profiles.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { acquirePidLockWithRetry, PidLockBusyError } from '../../platform/substrate/pidLock.js'

export type DoorHost = { readonly home: string; readonly pid: number; readonly sock: string }
export type DoorRecord = { readonly on: boolean; readonly offRequested?: true; readonly id: string; readonly appTakenAt: string | null; readonly releases: number; readonly agreedAt: string | null; readonly port: number | null; readonly app: string | null; readonly host: DoorHost | null }

const RECORD = 'door.json'
const LOCK = 'host.lock'
const REVS = 'revs.json'
export const REVS_RESERVED_AHEAD = 10 * 60_000
const APP = 'app'
const COMPARED_AT_ONCE = 64 * 1024
export const APP_PAGE = 'index.html'
export const SET_UP_PAGE = 'install.html'

export function familyDoorFolder(): string {
  return join(firstProfileHome(), 'phone-door')
}

export function doorRecordPath(folder: string): string {
  return join(folder, RECORD)
}

declare const held: unique symbol
export type HeldDoorLock = { readonly folder: string; readonly release: () => Promise<unknown>; readonly [held]: true }

export const OPENING_ELSEWHERE = 'Another Mercury daemon of this computer is opening the phone’s door right now: type /phone off again in a moment.'

export async function familyDoorLock(folder: string): Promise<HeldDoorLock | null> {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  try {
    const { release } = await acquirePidLockWithRetry(join(folder, LOCK), randomUUID(), { liveness: 'assume-alive', retries: 40, maxTimeoutMs: 250 })
    return { folder, release } as HeldDoorLock
  } catch (error) {
    if (error instanceof PidLockBusyError) return null
    throw error
  }
}

export async function underFamilyDoorLock<T>(folder: string, run: (held: HeldDoorLock) => T | Promise<T>): Promise<{ readonly done: T } | null> {
  const held = await familyDoorLock(folder)
  if (held === null) return null
  try {
    return { done: await run(held) }
  } finally {
    await held.release()
  }
}

export function familyWithoutThisHome(): readonly { readonly id: number; readonly name: string }[] | null {
  const homes = familyHomes()
  return homes.some(home => home.offTheList) ? homes.filter(home => !home.offTheList).sort((one, other) => one.id - other.id) : null
}

export function notOnTheListWords(members: readonly { readonly id: number; readonly name: string }[]): string {
  const named = members.map(row => (row.name === `Profile ${row.id}` ? `profile ${row.id}` : `profile ${row.id} (${row.name})`))
  const whose = named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
  return `This profile is not on the list of profiles, so the phone’s door is not its to open: it is the door of ${whose}, and /phone off typed here still turns it off.`
}

export function agreedOn(folder: string): boolean {
  const record = readDoorRecord(folder)
  return record?.on === true && record.agreedAt !== null
}

export function servedAppIn(folder: string): string {
  return join(folder, APP)
}

function isDoorHost(value: unknown): value is DoorHost {
  const host = value as Partial<DoorHost> | null
  return typeof host === 'object' && host !== null && typeof host.home === 'string' && host.home !== '' && Number.isInteger(host.pid) && host.pid! > 0 && typeof host.sock === 'string' && host.sock !== ''
}

export function readDoorRecord(folder: string): DoorRecord | null {
  let text: string
  try {
    text = readFileSync(doorRecordPath(folder), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return null
    throw error
  }
  const read = JSON.parse(text) as Partial<DoorRecord> | null
  if (
    read === null ||
    typeof read !== 'object' ||
    typeof read.on !== 'boolean' ||
    typeof read.id !== 'string' ||
    read.id === '' ||
    (read.appTakenAt !== null && typeof read.appTakenAt !== 'string') ||
    (read.releases !== undefined && !Number.isSafeInteger(read.releases)) ||
    (read.agreedAt !== undefined && read.agreedAt !== null && typeof read.agreedAt !== 'string') ||
    (read.port !== undefined && read.port !== null && !(Number.isInteger(read.port) && read.port > 0 && read.port < 65536)) ||
    (read.app !== undefined && read.app !== null && typeof read.app !== 'string') ||
    (read.host !== undefined && read.host !== null && !isDoorHost(read.host))
  ) {
    throw new Error(`${doorRecordPath(folder)} does not read as Mercury wrote it`)
  }
  return { on: read.on, ...(read.offRequested === true && !read.on && read.agreedAt ? { offRequested: true } : {}), id: read.id, appTakenAt: read.appTakenAt, releases: read.releases ?? 0, agreedAt: read.agreedAt ?? null, port: read.port ?? null, app: read.app ?? null, host: read.host ?? null }
}

type DoorChange = Partial<Pick<DoorRecord, 'appTakenAt' | 'releases' | 'agreedAt' | 'port' | 'app' | 'host'>> & { on?: boolean | 'off-requested' }

export function writeDoorRecord({ folder }: HeldDoorLock, change: DoorChange): DoorRecord {
  const { on, ...rest } = change
  const before = readDoorRecord(folder)
  const record: DoorRecord = { on: false, id: randomUUID(), appTakenAt: null, releases: 0, agreedAt: null, port: null, app: null, host: null, ...before, ...rest,
    ...(on === undefined ? {} : { on: on === true, offRequested: on === 'off-requested' ? true : undefined }),
  }
  const text = JSON.stringify(record)
  if (before === null || !isDeepStrictEqual(JSON.parse(text), JSON.parse(JSON.stringify(before)))) publishAtomicSync(doorRecordPath(folder), `${text}\n`, { mode: 0o600 })
  return record
}

function revsReservedIn(folder: string): number {
  try {
    const through = (JSON.parse(readFileSync(join(folder, REVS), 'utf8')) as { through?: unknown }).through
    return Number.isSafeInteger(through) && (through as number) > 0 ? (through as number) : 0
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return 0
  }
}

function reserveRevs({ folder }: HeldDoorLock, from: number): number {
  const through = Math.max(revsReservedIn(folder), from + REVS_RESERVED_AHEAD)
  publishAtomicSync(join(folder, REVS), `${JSON.stringify({ through })}\n`, { mode: 0o600 })
  return through
}

export type Revs = { begin(): { readonly floor: number; readonly through: number }; reserve(from: number): Promise<number | null> }

export function familyRevs(held: HeldDoorLock): Revs {
  return {
    begin: () => {
      const floor = revsReservedIn(held.folder)
      return { floor, through: reserveRevs(held, Math.max(Date.now(), floor)) }
    },
    reserve: from => underFamilyDoorLock(held.folder, lock => reserveRevs(lock, from)).then(reserved => reserved?.done ?? null),
  }
}

function missingPage(dir: string): string | undefined {
  return [APP_PAGE, SET_UP_PAGE].find(name => !statSync(join(dir, name), { throwIfNoEntry: false })?.isFile())
}

function moveCopy(from: string, to: string): void {
  const at = lstatSync(from)
  if (at.isDirectory() && (at.mode & 0o200) === 0) chmodSync(from, 0o700)
  renameSync(from, to)
}

function matchesSource(folder: string, candidate: string, from: string): boolean {
  try {
    const door = realpathSync.native(folder)
    const source = realpathSync.native(from)
    if (liesIn(source, door)) return false
    return sameFolder(source, candidate, { door, taking: realpathSync.native(candidate) }, [])
  } catch (error) {
    passedOver(error)
    return false
  }
}

export function recoverApp(folder: string, interrupted?: { readonly from: string }): boolean {
  const served = servedAppIn(folder)
  if (existsSync(served)) return interrupted === undefined && !missingPage(served)
  for (const candidate of [`${served}.leaving`, `${served}.taking`]) {
    if (missingPage(candidate)) continue
    if (interrupted && !matchesSource(folder, candidate, interrupted.from)) continue
    moveCopy(candidate, served)
    return true
  }
  return false
}

function copyFile(from: string, to: string): void {
  copyFileSync(from, to)
  chmodSync(to, 0o600)
}

function liesIn(inner: string, outer: string): boolean {
  const from = relative(outer, inner)
  return from === '' || (from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from))
}

type CopyInto = { readonly door: string; readonly taking: string }

function entered(from: string, into: CopyInto, above: readonly string[]): readonly string[] {
  const real = realpathSync.native(from)
  if (above.includes(real)) throw new Error(`${from} leads back to ${real}, a folder it lies in`)
  if (liesIn(real, into.taking) || liesIn(into.door, real)) throw new Error(`${from} leads into the folder the phone’s door keeps its own copy of the app in`)
  return [...above, real]
}

function copyFolder(from: string, to: string, into: CopyInto, above: readonly string[], leaveOut?: string): void {
  const inside = entered(from, into, above)
  mkdirSync(to, { mode: 0o700 })
  for (const name of readdirSync(from)) {
    if (name === leaveOut) continue
    const source = join(from, name)
    const at = statSync(source)
    if (at.isDirectory()) copyFolder(source, join(to, name), into, inside)
    else if (at.isFile()) copyFile(source, join(to, name))
    else throw new Error(`${source} is neither a file nor a folder`)
  }
}

function sameBytes(one: string, other: string): boolean {
  const [first, second] = [openSync(one, 'r'), openSync(other, 'r')]
  try {
    const [held, beside] = [Buffer.allocUnsafe(COMPARED_AT_ONCE), Buffer.allocUnsafe(COMPARED_AT_ONCE)]
    for (let at = 0; ; ) {
      const read = readSync(first, held, 0, COMPARED_AT_ONCE, at)
      if (read !== readSync(second, beside, 0, COMPARED_AT_ONCE, at)) return false
      if (read === 0) return true
      if (!held.subarray(0, read).equals(beside.subarray(0, read))) return false
      at += read
    }
  } finally {
    closeSync(first)
    closeSync(second)
  }
}

function sameFolder(from: string, copy: string, into: CopyInto, above: readonly string[]): boolean {
  const inside = entered(from, into, above)
  if (!lstatSync(copy, { throwIfNoEntry: false })?.isDirectory()) return false
  const names = readdirSync(from).sort()
  if (!isDeepStrictEqual(names, readdirSync(copy).sort())) return false
  return names.every(name => {
    const source = join(from, name)
    const at = statSync(source)
    const kept = lstatSync(join(copy, name))
    if (at.isDirectory()) return sameFolder(source, join(copy, name), into, inside)
    if (!at.isFile()) throw new Error(`${source} is neither a file nor a folder`)
    return kept.isFile() && kept.size === at.size && sameBytes(source, join(copy, name))
  })
}

function unlockCopy(path: string): void {
  const at = lstatSync(path, { throwIfNoEntry: false })
  if (at?.isDirectory()) {
    chmodSync(path, 0o700)
    for (const name of readdirSync(path)) unlockCopy(join(path, name))
  } else if (at?.isFile()) {
    chmodSync(path, 0o600)
  }
}

function removeCopy(dir: string): void {
  unlockCopy(dir)
  rmSync(dir, { recursive: true, force: true })
}

const POINT_AT_THE_BUILT_FILES = "point phone.app at the folder of the phone app's built files."

export type AppTake = { readonly unfit: string } | { readonly taken: boolean }

export function takeApp(folder: string, from: string): AppTake {
  const missing = missingPage(from)
  if (missing) return { unfit: `${from} holds no ${missing}: ${POINT_AT_THE_BUILT_FILES}` }
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const door = realpathSync.native(folder)
  const source = realpathSync.native(from)
  const served = servedAppIn(door)
  const taking = `${served}.taking`
  const leaving = `${served}.leaving`
  if (liesIn(source, taking) || liesIn(source, leaving)) return { unfit: `${from} is a copy the phone’s door removes before it takes the app: ${POINT_AT_THE_BUILT_FILES}` }
  if (liesIn(door, source)) return { unfit: `${from} holds the folder the phone’s door keeps its own copy of the app in: ${POINT_AT_THE_BUILT_FILES}` }
  recoverApp(folder)
  removeCopy(taking)
  removeCopy(leaving)
  if (sameFolder(from, served, { door, taking }, [])) return { taken: false }
  try {
    copyFolder(from, taking, { door, taking }, [], APP_PAGE)
    copyFile(join(from, APP_PAGE), join(taking, APP_PAGE))
    const lost = missingPage(taking)
    if (lost) throw new Error(`${lost} disappeared during the copy`)
    if (existsSync(served)) moveCopy(served, leaving)
    moveCopy(taking, served)
  } catch (error) {
    try {
      if (!existsSync(served) && existsSync(leaving)) moveCopy(leaving, served)
      removeCopy(taking)
    } catch (untidied) {
      passedOver(untidied)
    }
    throw error
  }
  try {
    removeCopy(leaving)
  } catch (error) {
    passedOver(error)
  }
  return { taken: true }
}
