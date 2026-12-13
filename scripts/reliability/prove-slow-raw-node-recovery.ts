#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSessionWorkers } from '../../src/daemon/concourse-workers/store.ts'
import { withDaemonStoreLock } from '../../src/daemon/concourse-workers/storeLock.ts'
import { isProcessAlive } from '../../src/daemon/control/ownerWatch.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { driveKept, place } from '../lib/windowDrive.ts'

const root = mkdtempSync(join(tmpdir(), 'interrupted-park-'))
const at = place(root, 'window')
const dir = join(at.home, 'daemon')
const lock = join(dir, 'concourse-workers.json.lock')
const owner = `${lock}.owner`
const marker = join(at.dir, 'publishing')
const preload = join(at.dir, 'at-flush.cjs')
const host = join(at.dir, 'raw-host.cjs')
const first = 'saved-before-interruption'
const second = 'answered-after-recovery'
const release = Promise.withResolvers<void>()
const api = await startFixtureApi([{ kind: 'text', text: first }, { kind: 'paced', deltas: [second], gapMs: 0, gate: release.promise }])
const env = { HOME: at.home, USERPROFILE: at.home, ANTHROPIC_BASE_URL: api.url }
const leave = (answer: string) => [
  { awaitText: answer, requireAwait: true, awaitSettleTicks: 5, data: '/exit', mark: 'answer' },
  { afterPrevTicks: 4, data: '\r' },
]
let failed = 0
function check(label: string, ok: boolean, facts: unknown): void {
  if (!ok) failed++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label} — ${JSON.stringify(facts)}`)
}

try {
  writeFileSync(preload, `if (process.argv[2] === 'daemon' && process.argv[3] === 'run') {
  const fs = require('node:fs')
  const { join, basename } = require('node:path')
  const { openSync, fsyncSync } = fs
  const workers = join(process.env.MERCURY_DAEMON_DIR, 'concourse-workers.json')
  let writing
  fs.openSync = function (path, ...args) {
    const fd = openSync(path, ...args)
    if (typeof path === 'string' && basename(path).startsWith('.concourse-workers.json.' + process.pid + '.')) writing = { fd, path }
    return fd
  }
  fs.fsyncSync = function (fd) {
    if (writing?.fd === fd) {
      const path = writing.path
      writing = undefined
      if (fs.existsSync(workers)) {
        const previous = JSON.parse(fs.readFileSync(workers, 'utf8')).workers
        const next = JSON.parse(fs.readFileSync(path, 'utf8')).workers
        const key = Object.keys(previous).find(id => previous[id].parkIntent && !previous[id].parkedAt && next[id]?.parkedAt && !next[id].parkIntent)
        if (key) {
          const marker = join(__dirname, 'publishing')
          fs.writeFileSync(marker + '.new', JSON.stringify({ pid: process.pid, key, name: basename(path) }))
          fs.renameSync(marker + '.new', marker)
          if (process.platform !== 'win32') process.kill(process.pid, 'SIGKILL')
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
        }
      }
    }
    return fsyncSync(fd)
  }
  require('node:module').syncBuiltinESMExports()
}`)
  writeFileSync(host, `const fs = require('node:fs')
const marker = require('node:path').join(__dirname, 'publishing')
fs.writeFileSync(require('node:path').join(__dirname, 'host-pid'), String(process.pid))
const watch = fs.watch(__dirname, () => { if (fs.existsSync(marker)) watch.close() })
const window = require('node:child_process').spawnSync(process.execPath, [process.argv[2]], { stdio: 'inherit' })
process.exitCode = window.status ?? 1
if (window.status !== 0 || fs.existsSync(marker)) watch.close()
`)
  const initial = await driveKept(at, 'cut', [
    { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 4, data: '\r' },
    { awaitText: 'Type a prompt', requireAwait: true, awaitSettleTicks: 5, data: 'first prompt' },
    { afterPrevTicks: 3, data: '\r' },
    ...leave(first),
  ], { command: nodeBinPath(), argv: [host, builtDist()], env: { ...env, NODE_OPTIONS: `--require="${preload.replaceAll('\\', '/')}"` }, total: 300, budgetMs: 90_000 })
  if (!existsSync(marker)) throw new Error(`The daemon did not reach its final park: exit ${initial.exit}, ${initial.endReason}, ${initial.text.slice(-300)}`)
  const { pid, key, name } = JSON.parse(readFileSync(marker, 'utf8')) as { pid: number; key: string; name: string }
  if (!await untilAsync(() => !isProcessAlive(pid), 15_000)) {
    process.kill(pid, 'SIGKILL')
    throw new Error('The interrupted daemon outlived the raw Node host')
  }
  const file = join(dir, name)
  const temps = () => readdirSync(dir).filter(n => n.startsWith('.concourse-workers.json.') && n.endsWith('.tmp'))
  const record = readSessionWorkers(dir)[key]!
  const staged = JSON.parse(readFileSync(file, 'utf8')).workers[key]
  const session = record.sessionId
  const held = existsSync(lock) && Number(readFileSync(owner, 'utf8')) === pid
  const interrupted = temps().length === 1 && held && !!record.parkIntent && !record.parkedAt && !!staged.parkedAt && !staged.parkIntent
  check('the raw Node host and window left after the answer, with one unpublished park and the dead writer’s lock', initial.exit === '0' && initial.seen(first) && interrupted, { pid, session, held, temps: temps(), intent: !!record.parkIntent, parked: !!record.parkedAt })
  const projects = join(at.home, 'projects')
  const transcript = readdirSync(projects).map(project => join(projects, project, `${session}.jsonl`)).find(path => existsSync(path))!
  const saved = readFileSync(transcript)
  const other = Number(readFileSync(join(at.dir, 'host-pid'), 'utf8'))
  if (other === pid || isProcessAlive(other)) throw new Error('The raw Node host has not ended')
  const controls = [
    ['the temp for this store from a live writer', `.concourse-workers.json.${process.pid}.12345678.tmp`],
    ['the temp for this store from another dead writer', `.concourse-workers.json.${other}.23456789.tmp`],
    ['a foreign file with a similar name', `.concourse-workers.json.${pid}.unfinished.tmp`],
    ['the temp from this dead writer for another store', `.concourse-dispatches.json.${pid}.3456789a.tmp`],
  ] as const
  for (const [label, control] of controls) writeFileSync(join(dir, control), label, { flag: 'wx' })
  const next = driveKept(at, 'next', [
    { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 4, data: '\x1b[B' },
    { awaitText: '❯ Continue Last Session', requireAwait: true, awaitSettleTicks: 4, data: '\r', mark: 'listed' },
    { awaitText: 'resumed', requireAwait: true, awaitSettleTicks: 4, data: 'continue now', mark: 'resumed' },
    { afterPrevTicks: 3, data: '\r' },
    ...leave(second),
  ], { env, total: 300, budgetMs: 90_000 })
  const reached = await Promise.race([api.messageRequestStarted(2).then(() => true), next.then(() => false)])
  const swept = !existsSync(file)
  release.resolve()
  const resumed = await next
  const after = readFileSync(transcript)
  const same = after.subarray(0, saved.length).equals(saved)
  check('the next window lists and resumes that session, accepts another turn and preserves the published transcript', resumed.exit === '0' && resumed.seen('Continue Last Session') && resumed.seen('resumed') && resumed.seen(second) && saved.includes(first) && after.includes(second) && same, { exit: resumed.exit, end: resumed.endReason, bytes: [saved.length, after.length], same, answer: resumed.seen(second) })
  const left = await untilAsync(() => !existsSync(join(dir, 'daemon.lock')), 15_000)
  const recovered = Object.values(readSessionWorkers(dir)).find(r => r.sessionId === session)
  check('the abandoned worker lock is reaped and the same session parks normally', left && !existsSync(lock) && !existsSync(owner) && !!recovered?.parkedAt && !recovered.parkIntent, { left, lock: existsSync(lock), owner: existsSync(owner), parked: !!recovered?.parkedAt, intent: !!recovered?.parkIntent })
  check('the next start removed the abandoned temp before answering', reached && swept && !existsSync(file), { reached, swept, name })
  for (const [label, control] of controls) {
    const path = join(dir, control)
    check(`recovery left ${label} untouched`, existsSync(path) && readFileSync(path, 'utf8') === label, control)
  }
  for (const writer of [pid, process.pid]) {
    const target = `delayed-${writer}.json`
    const path = join(dir, target)
    const temp = join(dir, `.${target}.${writer}.a1b2c3d4.tmp`)
    const abandoned = `${path}.lock`
    mkdirSync(abandoned)
    writeFileSync(`${abandoned}.owner`, `${writer}\n`)
    writeFileSync(temp, 'incomplete')
    utimesSync(abandoned, 0, 0)
    const absent = withDaemonStoreLock('the delayed store', path, dir, ({ assertStillHeld }) => {
      assertStillHeld()
      return !existsSync(temp)
    })
    check(`with an aged lock but a fresh temp, a ${writer === pid ? 'dead' : 'live'} owner is judged by its evidence`, absent === (writer === pid), { writer, absent })
  }
} finally {
  release.resolve()
  await api.close()
  removeScratch(root)
}
process.exitCode = failed ? 1 : 0
