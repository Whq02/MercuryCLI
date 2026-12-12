import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isENOENT } from '../../platform/errors/errors.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'

export type DoorRecord = { readonly on: boolean; readonly offRequested?: true; readonly id: string; readonly appTakenAt: string | null; readonly releases: number; readonly agreedAt: string | null }

const RECORD = 'door.json'
const APP = 'app'
export const APP_PAGE = 'index.html'
export const SET_UP_PAGE = 'install.html'

export function doorFolderIn(daemonDir: string): string {
  return join(daemonDir, 'phone-door')
}

export function doorRecordPath(folder: string): string {
  return join(folder, RECORD)
}

export function agreedOn(folder: string): boolean {
  const record = readDoorRecord(folder)
  return record?.on === true && record.agreedAt !== null
}

export function servedAppIn(folder: string): string {
  return join(folder, APP)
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
    (read.agreedAt !== undefined && read.agreedAt !== null && typeof read.agreedAt !== 'string')
  ) {
    throw new Error(`${doorRecordPath(folder)} does not read as Mercury wrote it`)
  }
  return { on: read.on, ...(read.offRequested === true && !read.on && read.agreedAt ? { offRequested: true } : {}), id: read.id, appTakenAt: read.appTakenAt, releases: read.releases ?? 0, agreedAt: read.agreedAt ?? null }
}

type DoorChange = Partial<Pick<DoorRecord, 'appTakenAt' | 'releases' | 'agreedAt'>> & { on?: boolean | 'off-requested' }

export function writeDoorRecord(folder: string, change: DoorChange): DoorRecord {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const { on, ...rest } = change
  const record: DoorRecord = { on: false, id: randomUUID(), appTakenAt: null, releases: 0, agreedAt: null, ...readDoorRecord(folder), ...rest,
    ...(on === undefined ? {} : { on: on === true, offRequested: on === 'off-requested' ? true : undefined }),
  }
  publishAtomicSync(doorRecordPath(folder), `${JSON.stringify(record)}\n`, { mode: 0o600 })
  return record
}

function missingPage(dir: string): string | undefined {
  return [APP_PAGE, SET_UP_PAGE].find(name => !statSync(join(dir, name), { throwIfNoEntry: false })?.isFile())
}

export function recoverApp(folder: string): boolean {
  const served = servedAppIn(folder)
  if (existsSync(served)) return !missingPage(served)
  for (const candidate of [`${served}.leaving`, `${served}.taking`]) {
    if (missingPage(candidate)) continue
    renameSync(candidate, served)
    return true
  }
  return false
}

export function takeApp(folder: string, from: string): string | null {
  const missing = missingPage(from)
  if (missing) return `${from} holds no ${missing}: point phone.app at the folder of the phone app's built files.`
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const served = servedAppIn(folder)
  const taking = `${served}.taking`
  const leaving = `${served}.leaving`
  recoverApp(folder)
  rmSync(taking, { recursive: true, force: true })
  rmSync(leaving, { recursive: true, force: true })
  try {
    const entry = join(from, APP_PAGE)
    cpSync(from, taking, { recursive: true, dereference: true, filter: path => path !== entry })
    cpSync(entry, join(taking, APP_PAGE), { dereference: true })
    const lost = missingPage(taking)
    if (lost) throw new Error(`${lost} disappeared during the copy`)
    if (existsSync(served)) renameSync(served, leaving)
    renameSync(taking, served)
  } catch (error) {
    if (!existsSync(served) && existsSync(leaving)) renameSync(leaving, served)
    throw error
  } finally {
    rmSync(taking, { recursive: true, force: true })
  }
  rmSync(leaving, { recursive: true, force: true })
  return null
}
