import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isENOENT } from '../../platform/errors/errors.js'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'

export type DoorRecord = { readonly on: boolean; readonly id: string; readonly appTakenAt: string | null; readonly releases: number; readonly agreedAt: string | null }

const RECORD = 'door.json'
const APP = 'app'
const APP_PAGE = 'index.html'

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
  return { on: read.on, id: read.id, appTakenAt: read.appTakenAt, releases: read.releases ?? 0, agreedAt: read.agreedAt ?? null }
}

export function writeDoorRecord(folder: string, change: Partial<Pick<DoorRecord, 'on' | 'appTakenAt' | 'releases' | 'agreedAt'>>): DoorRecord {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const record = { on: false, id: randomUUID(), appTakenAt: null, releases: 0, agreedAt: null, ...readDoorRecord(folder), ...change }
  publishAtomicSync(doorRecordPath(folder), `${JSON.stringify(record)}\n`, { mode: 0o600 })
  return record
}

export function takeApp(folder: string, from: string): string | null {
  if (!existsSync(join(from, APP_PAGE))) return `${from} holds no ${APP_PAGE}: point phone.app at the folder of the phone app's built files.`
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const served = servedAppIn(folder)
  const taking = `${served}.taking`
  const leaving = `${served}.leaving`
  rmSync(taking, { recursive: true, force: true })
  rmSync(leaving, { recursive: true, force: true })
  cpSync(from, taking, { recursive: true, dereference: true })
  if (existsSync(served)) renameSync(served, leaving)
  renameSync(taking, served)
  rmSync(leaving, { recursive: true, force: true })
  return null
}
