#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { getProcessStartInstant } from '../../src/daemon/control/ownerWatch.ts'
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
const run = Object.fromEntries(Object.entries(process.env).filter(([name]) => ['NODE_OPTIONS', 'MERCURY_TMPDIR', 'MERCURY_SUITE_OF_ONE', 'MERCURY_SUITE_RUNNER_PID', 'MERCURY_PROCESS_LEDGER_DIR', 'MERCURY_SUITE_TMPDIR'].includes(name)))
function fixture(at: string, kind: 'ordinary' | 'direct' | 'daemon' | 'runner', resist = false) {
  const launch = kind === 'direct' ? spawnScratchDaemon : spawn
  const args = kind === 'daemon' ? ['daemon', 'run', work] : kind === 'runner' ? ['runner'] : []
  const ready = `${resist ? "process.on('SIGTERM', () => {});" : ''}process.stdout.write('ready');process.stdin.resume()`
  const child = launch(nodeBinPath(), ['-e', ready, script, ...args], {
    cwd: work,
    env: {
      ...run, PATH: process.env.PATH, HOME: at, MERCURY_CONFIG_DIR: at, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', BROWSER: '/usr/bin/false',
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
  const runner = fixture(home, 'runner', true)
  all.push(host, runner)
  await Promise.all([host.started, runner.started])
  state(host.pid)
  workers({ active: row(runner.pid) })
  reapDaemonFoldersSync([daemon], 100)
  await Promise.all([host.finish('ended'), runner.finish('forced')])
  console.log('  [PASS] a daemon and live runner launched in a separate working folder both end, including a runner that resists TERM where supported')
} finally {
  await Promise.all(all.map(child => child.close()))
  removeScratch(scratch)
}
