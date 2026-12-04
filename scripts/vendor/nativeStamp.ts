import { spawnSync } from 'node:child_process'
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'

const MARK = Buffer.from('MERCURY_NATIVE_STAMP:')
const ROOM = 64

function slotsOf(bytes: Buffer): number[] {
  const at: number[] = []
  for (let found = bytes.indexOf(MARK); found !== -1; found = bytes.indexOf(MARK, found + 1)) at.push(found)
  return at
}

export function readNativeStamp(file: string): string | null {
  const bytes = readFileSync(file)
  const slots = slotsOf(bytes)
  if (slots.length !== 1) return null
  const body = bytes.subarray(slots[0]! + MARK.length, slots[0]! + MARK.length + ROOM)
  const end = body.indexOf(0)
  return body.subarray(0, end === -1 ? body.length : end).toString('utf8')
}

type Stamped = { ok: true } | { ok: false; why: string }

export function stampNativeFile(file: string, version: string, platform: string = process.platform): Stamped {
  const words = Buffer.from(version, 'utf8')
  if (words.length === 0 || words.length >= ROOM || words.includes(0)) {
    return { ok: false, why: `the stamp ${JSON.stringify(version)} does not fit: it is 1 to ${ROOM - 1} bytes with no NUL` }
  }
  const bytes = readFileSync(file)
  const slots = slotsOf(bytes)
  if (slots.length !== 1) {
    return { ok: false, why: `${file} holds ${slots.length} stamp slots where one is expected — it was not built from native/crates/napi, rebuild it: bun run scripts/vendor/build-native.ts` }
  }
  const body = Buffer.alloc(ROOM)
  words.copy(body)
  body.copy(bytes, slots[0]! + MARK.length)
  if (platform !== 'darwin') {
    writeFileSync(file, bytes)
    return { ok: true }
  }
  if (process.platform !== 'darwin') {
    return { ok: false, why: `${file} is a macOS library and this host is ${process.platform}: a stamped macOS library is signed again, which only macOS can do — stamp it on a Mac` }
  }
  const draft = `${file}.stamp-${process.pid}`
  writeFileSync(draft, bytes, { mode: statSync(file).mode })
  const signed = spawnSync('codesign', ['--force', '--sign', '-', draft], { encoding: 'utf8' })
  if (signed.error || signed.status !== 0) {
    rmSync(draft, { force: true })
    return { ok: false, why: `codesign could not sign ${file} again after the stamp (${signed.error?.message ?? signed.stderr.trim().split('\n').pop() ?? `exit ${String(signed.status)}`}); the file is left as it was` }
  }
  renameSync(draft, file)
  return { ok: true }
}
