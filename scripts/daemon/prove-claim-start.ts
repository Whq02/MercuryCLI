#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { NATIVE_EXPORTS } from '../../src/platform/native/exports.ts'
import { nativePlatform, readNativeManifest } from '../../src/platform/native/pack.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { NATIVE_PACK_DIR_FLAG, nativeStandInPack, writeNativeManifest } from '../lib/nativePackFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { hostRunner } from '../lib/runnerHost.ts'

const WINDOWS = process.platform === 'win32'
const DIST = builtDist()
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'claim-start-')))
const HOME = join(ROOT, 'home')
const CWD = join(ROOT, 'project')
const PROBES = join(ROOT, 'probes')
const FIRST = randomUUID(), SECOND = randomUUID()
const MODEL = 'claude-opus-4-8'
const clock = { token: 'Monday, November 30, 2026 12:00:00 AM', instant: '2026-11-30T00:00:00.1234560Z' }
const standIn = `
for (const name of ${JSON.stringify(NATIVE_EXPORTS.win32.tty)}) exports[name] = () => { throw new Error('no ' + name + ' on the stand-in') }
exports.jobCreate = exports.jobOpen = () => ({ job: 1 })
exports.jobAssign = exports.jobQueryOnly = exports.jobAwaitAlone = () => null
exports.jobsHolding = () => ({ names: [] })
exports.processStart = (pid, legacy) => ({ gone: false, start: legacy ? ${JSON.stringify(clock.token)} : ${JSON.stringify(clock.instant)} })
`
const preload = `
const { appendFileSync } = require('node:fs')
const cp = require('node:child_process')
for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync']) {
  const run = cp[name]
  cp[name] = function(file, args, ...rest) {
    if (/Win32_Process/i.test(String(args)) && /CreationDate/i.test(String(args))) appendFileSync(${JSON.stringify(PROBES)}, name + ' ' + file + '\\n')
    return run.call(this, file, args, ...rest)
  }
}
require('node:module').syncBuiltinESMExports()
if (process.platform !== 'win32') Object.defineProperty(process, 'platform', { value: 'win32' })
`
let failures = 0
function check(label: string, ok: boolean, detail: unknown): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`)
}
function setup(): NodeJS.ProcessEnv {
  for (const dir of [HOME, CWD]) mkdirSync(dir)
  seedFirstRun(HOME, [CWD])
  const file = join(ROOT, 'observe.cjs')
  writeFileSync(file, preload)
  const env: NodeJS.ProcessEnv = {
    HOME, USERPROFILE: HOME, TMP: ROOT, TEMP: ROOT, TMPDIR: ROOT, MERCURY_TMPDIR: ROOT, MERCURY_CONFIG_DIR: HOME,
    MERCURY_DAEMON_DIR: join(HOME, 'daemon'), MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none',
    TERM: 'dumb', ANTHROPIC_API_KEY: FIXTURE_API_KEY, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    NODE_OPTIONS: `--require="${file.replaceAll('\\', '/')}"`,
  }
  if (WINDOWS) {
    for (const key of ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'ProgramData', 'PATHEXT']) env[key] = process.env[key]
  } else {
    const pack = nativeStandInPack({ tty: standIn }, join(ROOT, 'stand-in'))
    writeNativeManifest(pack, { ...readNativeManifest(pack)!, platform: nativePlatform('win32') })
    env[NATIVE_PACK_DIR_FLAG] = pack
    env.SystemRoot = join(ROOT, 'windows')
    const shell = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    mkdirSync(dirname(shell), { recursive: true })
    writeFileSync(shell, `#!/bin/sh\nexit 1\n`, { mode: 0o700 })
  }
  return env
}
function starts(pids: number[]): Array<typeof clock> {
  if (!WINDOWS) return pids.map(() => clock)
  const script = `$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(${pids.join(',')} | ForEach-Object { $d=(Get-CimInstance Win32_Process -Filter "ProcessId=$_").CreationDate; [pscustomobject]@{token=($d | Out-String).Trim();instant=$d.ToUniversalTime().ToString('o')} })`
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true })) as Array<typeof clock>
}
try {
  const env = setup()
  const options = { dist: DIST, node: nodeBinPath(), cwd: CWD, home: HOME }
  const cold = hostRunner({ ...options, env, argv: ['--model', MODEL, '--session-id', FIRST] })
  const warm = hostRunner({ ...options, env: { ...env, MERCURY_CONCOURSE_WORKER: '1' }, argv: ['--model', MODEL] })
  try {
    await Promise.all([cold.initialize(), warm.initialize()])
    await cold.request('session/facts', {})
    const name = `${FIRST}.jsonl.writer.lock`
    const path = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).find(entry => entry.endsWith(name))
    if (path === undefined) throw new Error(`no writer lock for ${FIRST}: ${cold.stderr()}`)
    const first = join(ROOT, path)
    const second = join(dirname(first), `${SECOND}.jsonl.writer.lock`)
    const [before, after] = starts([cold.child.pid!, warm.child.pid!])
    const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { owner: string; pid: number; procStart?: string }
    const lock = read(first)
    check('a cold runner holds its writer lock with the UTC instant of its own start, to the microsecond', lock.pid === cold.child.pid && !!before?.instant && lock.procStart === before.instant, { lock, before })
    const claim = () => warm.request('session/claim', { session_id: SECOND })
    for (const procStart of [before!.instant, before!.token]) {
      const held = JSON.stringify({ ...lock, procStart })
      writeFileSync(second, held)
      const refusal = await claim().then(() => '', error => String(error))
      check(`the ${procStart === before!.token ? 'previous build’s local time' : 'UTC instant'} of a live writer keeps its lock`, refusal.includes('already open') && readFileSync(second, 'utf8') === held, { refusal, before })
    }
    writeFileSync(second, JSON.stringify({ ...lock, procStart: '2000-01-01T00:00:00.0000000Z' }))
    const claimed = await claim().then(answer => answer.session_id, error => String(error))
    const next = read(second)
    check('a warm claim replaces a lock of a different process formerly at the same pid and stamps its own start', claimed === SECOND && next.pid === warm.child.pid && next.procStart === after?.instant && !!next.procStart, { claimed, next, after })
    check('neither the claim nor checking another writer starts PowerShell to read a process start', !existsSync(PROBES), existsSync(PROBES) ? readFileSync(PROBES, 'utf8') : '')
  } catch (error) {
    console.error({ cold: cold.stderr().slice(-800), warm: warm.stderr().slice(-800) })
    throw error
  } finally { await Promise.all([cold.stop(), warm.stop()]) }
} finally { removeScratch(ROOT) }
process.exitCode = failures ? 1 : 0
