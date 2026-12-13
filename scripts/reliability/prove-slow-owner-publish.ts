import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { durableAtomicPublish, durableAtomicPublishSync, DurablePublishError, isDurableTempName } from '../../src/platform/substrate/durablePublish.ts'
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
} finally {
  removeScratch(scratch)
}
console.log(failures === 0 ? 'prove-slow-owner-publish: ALL LAWS HOLD' : `prove-slow-owner-publish: ${failures} FAILURE(S)`)
process.exitCode = failures === 0 ? 0 : 1
