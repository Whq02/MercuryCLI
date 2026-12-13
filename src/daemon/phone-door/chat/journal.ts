import { closeSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { fsyncEnabled } from '../../../platform/substrate/durablePublish.js'

const NEWLINE = 0x0a
const LOOK_BACK_BYTES = 4096

export type JournalFile = { readonly id: string; readonly at: string }

export function journalFileOf(file: string): JournalFile | null {
  try {
    return { id: String(statSync(file, { bigint: true }).ino), at: realpathSync.native(file) }
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return null
  }
}

export function beginJournal(file: string, firstLine: (made: JournalFile) => string): boolean {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  let fd: number
  try {
    fd = openSync(file, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  try {
    writeSync(fd, `${firstLine({ id: String(fstatSync(fd, { bigint: true }).ino), at: realpathSync.native(file) })}\n`)
    if (fsyncEnabled()) fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  return true
}

export function wholeLinesOf(file: string): string[] {
  let bytes: Buffer
  try {
    bytes = readFileSync(file)
  } catch (error) {
    if (isENOENT(error)) return []
    throw error
  }
  return bytes.toString('utf8', 0, bytes.lastIndexOf(NEWLINE) + 1).split('\n').filter(line => line !== '')
}

function endOfWholeLines(fd: number, size: number): number {
  const chunk = Buffer.alloc(LOOK_BACK_BYTES)
  for (let end = size; end > 0; ) {
    const start = Math.max(0, end - chunk.length)
    const read = readSync(fd, chunk, 0, end - start, start)
    const at = chunk.subarray(0, read).lastIndexOf(NEWLINE)
    if (at >= 0) return start + at + 1
    end = start
  }
  return 0
}

function cutLineLeftShort(file: string): void {
  let fd: number
  try {
    fd = openSync(file, 'r+')
  } catch (error) {
    if (isENOENT(error)) return
    throw error
  }
  try {
    const { size } = fstatSync(fd)
    const whole = endOfWholeLines(fd, size)
    if (whole < size) ftruncateSync(fd, whole)
  } finally {
    closeSync(fd)
  }
}

export function addWholeLine(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  cutLineLeftShort(file)
  const fd = openSync(file, 'a', 0o600)
  try {
    writeSync(fd, `${line}\n`)
    if (fsyncEnabled()) fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
