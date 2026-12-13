#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process'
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
const jobs = `
for (const name of ${JSON.stringify(NATIVE_EXPORTS.win32.tty)}) exports[name] = () => { throw new Error('no ' + name + ' on the stand-in') }
exports.jobCreate = exports.jobOpen = () => ({ job: 1 })
exports.jobAssign = exports.jobQueryOnly = exports.jobAwaitAlone = () => null
exports.jobsHolding = () => ({ names: [] })
delete exports.processStart
`
const OWN = join(ROOT, 'own')
const ANSWER = join(ROOT, 'answer')
const standIn = `${jobs}
const { appendFileSync, existsSync, readFileSync } = require('node:fs')
exports.processStart = (pid, legacy) => {
  if (pid === process.pid) appendFileSync(${JSON.stringify(OWN)}, pid + '\\n')
  if (pid === ${process.pid} && existsSync(${JSON.stringify(ANSWER)})) {
    const answer = JSON.parse(readFileSync(${JSON.stringify(ANSWER)}, 'utf8'))
    if (answer === 'throw') throw new Error('the system could not read the process')
    return answer
  }
  return { gone: false, start: legacy ? ${JSON.stringify(clock.token)} : ${JSON.stringify(clock.instant.slice(0, -2) + '9Z')} }
}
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
function fixturePack(name: string, tty: string): string {
  const pack = nativeStandInPack({ tty }, join(ROOT, name))
  writeNativeManifest(pack, { ...readNativeManifest(pack)!, platform: nativePlatform('win32') })
  return pack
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
    env[NATIVE_PACK_DIR_FLAG] = fixturePack('stand-in', standIn)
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
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { owner: string; pid: number; procStart?: string }

async function withUnreadableStarts(env: NodeJS.ProcessEnv, directory: string): Promise<void> {
  const options = { dist: DIST, node: nodeBinPath(), cwd: CWD, home: HOME, argv: ['--model', MODEL] }
  const unknown = randomUUID(), counted = randomUUID()
  const older = hostRunner({ ...options, env: { ...env, [NATIVE_PACK_DIR_FLAG]: fixturePack('old', jobs) }, argv: [...options.argv, '--session-id', unknown] })
  const observed = hostRunner({ ...options, env: { ...env, [NATIVE_PACK_DIR_FLAG]: fixturePack('observed', standIn), MERCURY_CONCOURSE_WORKER: '1' } })
  try {
    await Promise.all([older.initialize(), observed.initialize()])
    await older.request('session/facts', {})
    const lock = read(join(directory, `${unknown}.jsonl.writer.lock`))
    check('a job-capable pack without the clock still starts a runner and the lock leaves its start unknown', lock.pid === older.child.pid && !('procStart' in lock), lock)
    const reads = () => readFileSync(OWN, 'utf8').split('\n').filter(pid => pid === String(observed.child.pid)).length
    const early = reads()
    const file = join(directory, `${counted}.jsonl.writer.lock`)
    const held = JSON.stringify({ owner: randomUUID(), pid: process.pid, procStart: clock.instant, acquiredAt: Date.now() })
    writeFileSync(file, held)
    const claim = () => observed.request('session/claim', { session_id: counted }).then(answer => answer.session_id, error => String(error))
    for (const answer of ['throw', { gone: false, reason: 'access denied' }, { gone: false }, { gone: false, start: 'malformed' }]) {
      writeFileSync(ANSWER, JSON.stringify(answer))
      const result = await claim()
      check(`an unreadable start never displaces the live writer: ${JSON.stringify(answer)}`, result.includes('already open') && readFileSync(file, 'utf8') === held, result)
    }
    writeFileSync(ANSWER, JSON.stringify({ gone: false, start: '2026-11-30T00:00:00.1234570Z' }))
    const result = await claim()
    const own = read(file)
    check('the next claim checks that pid afresh and distinguishes a change of one microsecond', result === counted && own.pid === observed.child.pid && own.procStart === clock.instant, { result, own })
    check('the runner asked once for its own start before any claim; not one claim asked for it again', early === 1 && reads() === early, { early, total: reads() })
  } finally { await Promise.all([observed.stop(), older.stop()]) }
}

try {
  const env = setup()
  const options = { dist: DIST, node: nodeBinPath(), cwd: CWD, home: HOME }
  const listing = spawnSync(options.node, [DIST, 'sessions', 'list'], { cwd: CWD, env: { ...env, PATH: process.env.PATH, [NATIVE_PACK_DIR_FLAG]: join(ROOT, 'no-pack') }, encoding: 'utf8', windowsHide: true })
  check('a command that starts no session can run without any native pack', listing.status === 0 && listing.stdout.includes('No saved sessions'), { code: listing.status, out: listing.stdout, err: listing.stderr })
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
    await withUnreadableStarts(env, dirname(first))
    check('neither the claim nor checking another writer starts PowerShell to read a process start', !existsSync(PROBES), existsSync(PROBES) ? readFileSync(PROBES, 'utf8') : '')
  } catch (error) {
    console.error({ cold: cold.stderr().slice(-800), warm: warm.stderr().slice(-800) })
    throw error
  } finally { await Promise.all([cold.stop(), warm.stop()]) }
} finally { removeScratch(ROOT) }
process.exitCode = failures ? 1 : 0
