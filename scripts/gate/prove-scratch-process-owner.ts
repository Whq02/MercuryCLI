#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { getProcessStartInstant, isProcessStartInstant } from '../../src/daemon/control/ownerWatch.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { standInTailscale } from '../lib/standInTailscale.ts'

const { reapDaemonFoldersSync, spawnScratchDaemon } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as {
  reapDaemonFoldersSync: (homes: string[], graceMs: number) => void
  spawnScratchDaemon: typeof spawn
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'scratch-owner-')))
const home = join(scratch, 'first')
const other = home + '-other'
const daemon = join(home, 'daemon')
const work = join(scratch, 'work')
for (const dir of [daemon, other, work]) mkdirSync(dir, { recursive: true })
const script = resolve(import.meta.dir, '..', '..', 'dist', 'mercury.mjs')
const preload = resolve(import.meta.dir, '../lib/proofScratch.cjs')
const run = Object.fromEntries(Object.entries(process.env).filter(([name]) => ['NODE_OPTIONS', 'MERCURY_TMPDIR', 'MERCURY_SUITE_OF_ONE', 'MERCURY_SUITE_RUNNER_PID', 'MERCURY_PROCESS_LEDGER_DIR', 'MERCURY_SUITE_TMPDIR'].includes(name)))
function fixture(at: string, kind: 'ordinary' | 'direct' | 'daemon' | 'runner', options: { resist?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const launch = kind === 'direct' ? spawnScratchDaemon : spawn
  const args = kind === 'daemon' ? ['daemon', 'run', work] : kind === 'runner' ? ['runner'] : []
  const ready = `${options.resist ? "process.on('SIGTERM', () => {});" : ''}process.stdout.write('ready');process.stdin.resume()`
  const child = launch(nodeBinPath(), ['-e', ready, script, ...args], {
    cwd: work,
    env: {
      ...run, ...options.env, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: at, MERCURY_CONFIG_DIR: at, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/false',
      ...standInTailscale(at).env, ...(kind === 'runner' ? { MERCURY_CONCOURSE_WORKER: '1' } : {}),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  const started = Promise.race([once(child.stdout, 'data'), closed.then(([code, signal]) => { throw new Error(`${kind} did not start: ${code ?? signal}`) })])
  const finish = async (expect: 'kept' | 'ended' | 'forced') => {
    child.stdin.end()
    const [code, signal] = await closed
    if ((expect === 'kept') !== (code === 0 && signal === null)) throw new Error(`${kind}: expected ${expect}, got ${code ?? signal}`)
    if (expect === 'forced' && process.platform !== 'win32' && signal !== 'SIGKILL') throw new Error(`the runner resisted TERM but ended with ${code ?? signal}`)
  }
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
  return { pid: child.pid!, started, finish, close }
}
const state = (pid: number, start = getProcessStartInstant(pid)) => writeFileSync(join(daemon, 'daemon.json'), JSON.stringify({ pid, origin: 'transient', controlSock: join(daemon, 'control.sock'), startInstant: start }))
const row = (pid: number) => ({ pid, sessionId: 'session', runnerId: 'runner', procStart: getProcessStartInstant(pid) })
const workers = (rows: Record<string, unknown>) => writeFileSync(join(daemon, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: rows }))
const startProbe = `
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const owner = require(process.argv[1])
const root = process.env.MERCURY_TMPDIR
const ledger = join(root, 'process-ledger')
process.env.MERCURY_PROCESS_LEDGER_DIR = ledger
process.env.MERCURY_SUITE_RUNNER_PID = String(process.pid)
process.env.MERCURY_SUITE_OF_ONE = String(process.pid)
const children = require('node:child_process')
for (const method of ['execFileSync', 'execFile', 'spawnSync', 'spawn']) {
  children[method] = () => {
    process.stderr.write('child started: ' + method + '\\n')
    throw new Error('the preload must not start a child')
  }
}
const real = process.platform === 'win32'
if (!real) Object.defineProperty(process, 'platform', { value: 'win32' })
if (!real || process.argv[4] !== 'present') {
  process.dlopen = module => {
    if (process.argv[4] === 'absent') throw new Error('missing native pack')
    const start = process.argv[4] === 'malformed' ? 'not a timestamp' : '2026-01-02T03:04:05.1234567Z'
    module.exports.tty = { processStart: (pid, legacy) => ({ gone: false, start: pid === process.pid && !legacy ? start : undefined }) }
  }
}
owner.installProofScratch()
const stamp = readFileSync(join(ledger, process.pid + '.entry'), 'utf8').split('\\t')[2]
process.stdout.write(stamp)
const dir = join(process.env.MERCURY_CONFIG_DIR, 'daemon')
writeFileSync(join(dir, 'daemon.json'), JSON.stringify({ pid: process.pid, origin: 'transient', startInstant: process.argv[5] }))
process.stderr.write('reaping\\n')
owner.reapDaemonFoldersSync([dir])
process.exitCode = 37
`
function windowsStarts() {
  const probeHome = join(scratch, 'probe')
  mkdirSync(join(probeHome, 'daemon'), { recursive: true })
  const first = join(scratch, 'first on path')
  mkdirSync(first)
  writeFileSync(join(first, 'pwsh.exe'), 'not executable', { mode: 0o600 })
  const instant = '2026-01-02T03:04:05.1234560Z'
  const probe = (name: string) => {
    const root = join(scratch, `mercury-proof-run.${name}`)
    mkdirSync(root)
    const result = spawnSync(nodeBinPath(), ['-e', startProbe, preload, 'daemon', 'run', name, instant], {
      cwd: work,
      env: {
        PATH: first + delimiter + process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: probeHome, MERCURY_CONFIG_DIR: probeHome,
        TMPDIR: root, TMP: root, TEMP: root, MERCURY_TMPDIR: root, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none',
        BROWSER: '/usr/bin/false', ...standInTailscale(probeHome).env,
      },
      encoding: 'utf8', timeout: 15_000, windowsHide: true,
    })
    if (result.status !== 37) throw new Error(`start probe failed: ${result.error ?? result.stderr}`)
    return { stamp: result.stdout.trim(), error: result.stderr, left: existsSync(root) }
  }
  const found = probe('present')
  const absent = probe('absent')
  const malformed = probe('malformed')
  const failures: string[] = []
  if (process.platform === 'win32' ? !isProcessStartInstant(found.stamp) : found.stamp !== instant) failures.push(`unstartable first pwsh.exe: got ${found.stamp} ${found.error}`)
  else console.log('  [PASS] a first pwsh.exe that exists but cannot run does not hide the Windows process start')
  if ([found, absent, malformed].some(read => read.error.includes('child started:'))) failures.push('the Windows process clock started a child before the session job')
  else console.log('  [PASS] the Windows scratch preload reads the start without starting any child before the session job')
  for (const read of [absent, malformed]) {
    const duringReap = read.error.split(/reaping\r?\n/)[1] ?? ''
    if (read.stamp !== '?' || !duringReap.includes('tty.processStart')) failures.push(`missing or malformed start was not named: ${read.stamp} ${read.error}`)
    else console.log('  [PASS] the reaper refuses an unreadable start and names the native clock even when launch output is unavailable')
  }
  if (found.left || absent.left || malformed.left) failures.push(`failed proof left its ledger root: present=${found.left}, absent=${absent.left}, malformed=${malformed.left}`)
  else console.log('  [PASS] a failed proof leaves no run root for just its process ledger')
  if (failures.length) throw new Error(failures.join('; '))
}
const all: ReturnType<typeof fixture>[] = []
try {
  const sentinel = fixture(other, 'ordinary')
  all.push(sentinel)
  await sentinel.started
  const { pid } = sentinel
  writeFileSync(join(daemon, 'daemon.json'), JSON.stringify({ pid }))
  writeFileSync(join(daemon, 'daemon.lock'), JSON.stringify({ pid }))
  writeFileSync(join(daemon, 'daemon.pid'), String(pid))
  writeFileSync(join(daemon, `hermes-daemon-test.sock.${pid}`), '')
  workers({ example: { pid } })
  reapDaemonFoldersSync([home], 100)
  await sentinel.finish('kept')
  console.log('  [PASS] no marker, unstamped daemon or worker row can claim a process of another scratch')

  const mine = fixture(home, 'direct')
  const neighbour = fixture(other, 'direct')
  all.push(mine, neighbour)
  await Promise.all([mine.started, neighbour.started])
  state(neighbour.pid)
  reapDaemonFoldersSync([home], 100)
  await Promise.all([mine.finish('ended'), neighbour.finish('kept')])
  console.log('  [PASS] replacing the daemon record cannot move the launch or prevent cleanup of the actual child')

  const sibling = fixture(other, 'daemon')
  const ordinary = fixture(home, 'ordinary')
  const ended = fixture(home, 'runner')
  const reused = fixture(home, 'runner')
  all.push(sibling, ordinary, ended, reused)
  await Promise.all([sibling.started, ordinary.started, ended.started, reused.started])
  state(sibling.pid)
  workers({ ordinary: row(ordinary.pid), ended: { ...row(ended.pid), endedAt: Date.now() }, reused: { ...row(reused.pid), procStart: new Date(0).toISOString() } })
  reapDaemonFoldersSync([daemon], 100)
  await Promise.all([sibling, ordinary, ended, reused].map(child => child.finish('kept')))
  console.log('  [PASS] even in this run the wrong home, an ordinary process, an ended worker and a stale start all stand')

  const host = fixture(home, 'daemon')
  const runner = fixture(home, 'runner', { resist: true })
  all.push(host, runner)
  await Promise.all([host.started, runner.started])
  state(host.pid)
  workers({ active: row(runner.pid) })
  reapDaemonFoldersSync([daemon], 100)
  await Promise.all([host.finish('ended'), runner.finish('forced')])
  console.log('  [PASS] a daemon and live runner launched in a separate working folder both end, including a runner that resists TERM where supported')

  windowsStarts()

  if (process.platform === 'win32') {
    noteProofSkip('scratch-process-owner', 'the suite shell compares POSIX ps dates; Windows daemon and runner identities use creation instants instead')
  } else {
    const shell = resolve(import.meta.dir, '../lib/process-ledger.sh')
    for (const locale of ['C', 'en_GB.UTF-8']) {
      const root = join(scratch, locale)
      const ledger = join(root, 'process-ledger')
      mkdirSync(root)
      const env = { LANG: locale, LC_ALL: locale, MERCURY_SUITE_TMPDIR: root, MERCURY_PROCESS_LEDGER_DIR: ledger, MERCURY_SUITE_RUNNER_PID: String(process.pid), NODE_OPTIONS: `--require=${JSON.stringify(preload)}` }
      const leftover = fixture(root, 'ordinary', { env })
      all.push(leftover)
      await leftover.started
      const stamped = readFileSync(join(ledger, `${leftover.pid}.entry`), 'utf8').split('\t')[2]
      const expected = getProcessStartInstant(leftover.pid)
      const reaped = spawnSync('bash', ['-c', '. "$1" && process_started_at "$3" && process_ledger_reap "$2"', 'reap', shell, ledger, String(leftover.pid)], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 15_000 })
      if (reaped.status !== 0) throw new Error(`suite cleanup under ${locale}: ${reaped.error ?? reaped.stderr}`)
      const observed = reaped.stdout.split('\n')[0]
      await leftover.finish('forced').catch(cause => { throw new Error(`suite cleanup under ${locale} did not end its child as expected: entry ${stamped}, shell ${observed}`, { cause }) })
      if (!expected || stamped !== expected || observed !== expected) throw new Error(`process starts under ${locale}: entry ${stamped}, shell ${observed}, product ${expected}`)
      console.log(`  [PASS] the suite shell under ${locale} ends the real child its preload recorded`)
    }
  }
} finally {
  await Promise.all(all.map(child => child.close()))
  removeScratch(scratch)
}
