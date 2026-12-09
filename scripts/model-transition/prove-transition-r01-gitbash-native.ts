#!/usr/bin/env bun
import { mkdtempSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist, builtRun } from '../lib/builtProduct.ts'
import { removeScratch } from '../lib/removeScratch.ts'

let failures = 0
function check(label: string, cond: boolean, detail: string): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail}`}`)
}

const scratch = mkdtempSync(join(tmpdir(), 'gitbash-pin-'))
const pack = join(dirname(builtDist()), 'vendor', 'bash', `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`)
symlinkSync(pack, join(scratch, 'bash'), 'junction')
const pinned = join(scratch, 'bash', (JSON.parse(readFileSync(join(pack, '.vendor-manifest.json'), 'utf8')) as { binary: string }).binary)
const missing = join(scratch, 'no-bash-here')
const health = (pin: string) => builtRun(['health', '--json'], { env: { MERCURY_WINDOWS_SHELL_ROAD: 'locate', MERCURY_GIT_BASH_PATH: pin }, timeoutMs: 60_000 })

try {
  const [found, absent] = await Promise.all([health(pinned), health(missing)])
  const row = ((JSON.parse(found.stdout || '{}') as { readiness?: Array<{ id: string; state: string; detail: string }> }).readiness ?? []).find(r => r.id === 'tool:shell')
  check(
    'a MERCURY_GIT_BASH_PATH that names a bash 5 is the shell the Bash tool runs under, and the health row says the pin chose it',
    found.status === 0 && row?.state === 'ready' && row.detail.includes(`at ${pinned} — named by MERCURY_GIT_BASH_PATH; the Bash tool runs under it`),
    `exit ${found.status}, row ${JSON.stringify(row)}, stderr ${found.stderr.slice(-300)} — the pin is read by findGitBashPath in src/platform/files/windowsPaths.ts and named in the shell row by src/platform/shell/windowsShellRoad.ts`,
  )
  check(
    'a MERCURY_GIT_BASH_PATH that names nothing stops the run at once and says where it looked',
    absent.status === 1 && absent.stderr.includes(`unable to find MERCURY_GIT_BASH_PATH at ${missing} — the path does not exist.`),
    `exit ${absent.status}, stderr ${absent.stderr.slice(-300)} — findGitBashPath in src/platform/files/windowsPaths.ts must refuse a pin that names no file`,
  )
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\n ✅ THE GIT-BASH PIN HOLDS ON THE BUILT PRODUCT' : `\n ❌ ${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
