import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearControlKey, mintControlKey } from '../../src/daemon/control/controlSocket.ts'
import { withAuthScope } from '../../src/platform/environment/envUtils.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { plainTextStorage } from '../../src/platform/secure-storage/plainTextStorage.ts'
import { durableAtomicPublish, durableAtomicPublishSync, DurablePublishError, isDurableTempName } from '../../src/platform/substrate/durablePublish.ts'
import { startGateDaemon, stopGateDaemon } from '../lib/controlGateDaemon.ts'
import { fileProtection, ownerOnlyFile, readWriteFile } from '../lib/ownerOnly.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const scratch = mkdtempSync(join(tmpdir(), 'owner-publish-'))
const path = join(scratch, "owner's file.json")
const mode = 0o600
const temps = () => readdirSync(scratch).filter(isDurableTempName)
const text = () => readFileSync(path, 'utf8')
let failures = 0
function check(label: string, ok: boolean): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
}

function aclOf(file: string, read: string): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PSMODULEPATH'))
  const script = `$ErrorActionPreference='Stop'; $a=Get-Acl -LiteralPath $env:PUBLISHED_FILE; ${read}`
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...env, PUBLISHED_FILE: file }, encoding: 'utf8', windowsHide: true }).trim()
}

function rightsHold(file: string, protection: ReturnType<typeof fileProtection>): boolean {
  if (protection === 'no-acls') return readWriteFile(file)
  if (!ownerOnlyFile(file)) return false
  if (protection === 'mode') return true
  return aclOf(file, `$granted=@($a.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]) | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.FileSystemRights -eq 'FullControl' } | ForEach-Object { $_.IdentityReference.Value })
$a.AreAccessRulesProtected -and ($granted -contains [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) -and ($granted -contains 'S-1-5-18') -and ($granted -contains 'S-1-5-32-544')`) === 'True'
}

try {
  const protection = fileProtection(scratch)
  const expected = protection === 'no-acls' ? 'readable and writable on a volume that reports no persistent ACLs' : 'private'
  const rights = (file: string) => protection === 'acl' ? aclOf(file, "$a.GetSecurityDescriptorSddlForm('Access')") : protection === 'mode' ? statSync(file).mode : readWriteFile(file)
  let protectedBeforeWrite = false
  function* pieces(): Iterable<Uint8Array> {
    const [name] = temps()
    if (name) {
      const file = join(scratch, name)
      protectedBeforeWrite = statSync(file).size === 0 && rightsHold(file, protection)
    }
    yield Buffer.from('first')
  }
  durableAtomicPublishSync(path, pieces(), { mode })
  check(`the temporary file is ${expected} before the first byte is offered`, protectedBeforeWrite)
  check(`synchronous publication keeps the file ${expected} and its bytes intact`, rightsHold(path, protection) && text() === 'first')
  await durableAtomicPublish(path, 'second', { mode })
  check(`asynchronous replacement keeps the file ${expected} with its new bytes`, rightsHold(path, protection) && text() === 'second')
  function* broken(): Iterable<Uint8Array> {
    yield Buffer.from('unfinished')
    throw new Error('the producer stopped')
  }
  let failedAtWrite = false
  try { durableAtomicPublishSync(path, broken(), { mode }) } catch (error) {
    failedAtWrite = error instanceof DurablePublishError && error.phase === 'write' && error.tempCleanup === 'removed'
  }
  check('a failed write leaves the former bytes alone and no temporary file behind', failedAtWrite && text() === 'second' && temps().length === 0)
  const other = join(scratch, 'other')
  writeFileSync(other, '', { mode: 0o644 })
  const ordinary = rights(other)
  durableAtomicPublishSync(path, 'ordinary', { mode: 0o644 })
  check('other modes still use ordinary file creation', rights(path) === ordinary && text() === 'ordinary')

  const home = join(scratch, 'home')
  const dir = join(home, 'daemon')
  const key = join(dir, 'control.key')
  const fault = { MERCURY_DAEMON_DIR: dir, MERCURY_FAULT_INJECT: 'write@control.key:throw' }
  mkdirSync(dir, { recursive: true })
  const refusedMint = async (): Promise<boolean> => {
    try { await withFrozenEnv(fault, mintControlKey) } catch (error) {
      return error instanceof DurablePublishError && error.phase === 'write' && error.tempCleanup === 'removed'
    }
    return false
  }
  check('a failed first control key write leaves no file behind', await refusedMint() && readdirSync(dir).length === 0)
  writeFileSync(key, 'previous')
  check('a failed control key replacement leaves the previous bytes and no temporary file', await refusedMint() && readFileSync(key, 'utf8') === 'previous' && !readdirSync(dir).some(isDurableTempName))
  const daemon = await startGateDaemon(scratch, { MERCURY_BOOT_PREFLIGHT: '0' }, home)
  try {
    check(`ordinary daemon startup replaces the previous key with a fresh key that is ${expected}`, /^[0-9a-f]{64}$/.test(daemon.key) && readFileSync(key, 'utf8') === daemon.key && rightsHold(key, protection))
    await withFrozenEnv({ MERCURY_DAEMON_DIR: dir }, clearControlKey)
    check('a different process cannot clear the running daemon’s key', readFileSync(key, 'utf8') === daemon.key)
  } finally {
    await stopGateDaemon(daemon)
  }

  withAuthScope(scratch, () => {
    const file = join(scratch, '.credentials.json')
    const before = JSON.stringify({ trustedDeviceToken: 'previous-fixture' })
    const next = { trustedDeviceToken: 'next-fixture' }
    const intact = () => readFileSync(file, 'utf8') === before && temps().length === 0
    writeFileSync(file, before)
    let staged = false
    const failing = { ...next, toJSON() {
      const [name] = temps()
      if (name) {
        const temp = join(scratch, name)
        staged = statSync(temp).size === 0 && rightsHold(temp, protection)
      }
      throw Object.assign(new Error('fixture producer stopped'), { code: 'EIO' })
    } }
    const failed = plainTextStorage.prepare!(failing)
    check(`the credentials stage is ${expected} before its first byte and a failed preparation leaves only the original`, staged && !failed.ok && failed.code === 'EIO' && intact())
    const discarded = plainTextStorage.prepare!(next)
    if (discarded.ok) discarded.discard()
    check('discarding a prepared replacement keeps the original bytes and removes the stage', discarded.ok && intact())
    const refused = plainTextStorage.prepare!(next)
    const rolledBack = refused.ok && !withFrozenEnv({ MERCURY_FAULT_INJECT: 'rename@.credentials.json:throw' }, refused.commit).success
    check('a refused credential rename leaves the original bytes and no stage', rolledBack && intact())
    const prepared = plainTextStorage.prepare!(next)
    const stillOriginal = readFileSync(file, 'utf8') === before
    const committed = prepared.ok && prepared.commit().success
    if (prepared.ok) prepared.discard()
    check(`the prepared credentials replace the original at commit only and are ${expected}`, stillOriginal && committed && readFileSync(file, 'utf8') === JSON.stringify(next) && rightsHold(file, protection) && temps().length === 0)
    const damaged = Buffer.from([0xff, 0, 0x7b])
    const quarantines = () => readdirSync(scratch).filter(name => name.startsWith('.credentials.json.corrupt.'))
    plainTextStorage.delete()
    writeFileSync(file, damaged)
    const withoutCopy = withFrozenEnv({ MERCURY_FAULT_INJECT: 'write@.credentials.json.corrupt.:throw' }, () => plainTextStorage.update(next))
    check('a failed backup leaves no partial copy and the requested credential update still completes', withoutCopy.success && quarantines().length === 0 && temps().length === 0 && readFileSync(file, 'utf8') === JSON.stringify(next))
    plainTextStorage.delete()
    writeFileSync(file, damaged)
    const restored = plainTextStorage.update(next)
    const copies = quarantines()
    const copy = join(scratch, copies[0] ?? '')
    check(`the quarantine copy is ${expected} and preserves the original bytes exactly`, restored.success && copies.length === 1 && readFileSync(copy).equals(damaged) && rightsHold(copy, protection) && readFileSync(file, 'utf8') === JSON.stringify(next))
    check('removing credentials is idempotent and leaves the quarantine copy alone', plainTextStorage.delete() && plainTextStorage.delete() && !existsSync(file) && existsSync(copy) && temps().length === 0)
  })
} finally {
  removeScratch(scratch)
}
console.log(failures === 0 ? 'prove-slow-owner-publish: ALL LAWS HOLD' : `prove-slow-owner-publish: ${failures} FAILURE(S)`)
process.exitCode = failures === 0 ? 0 : 1
