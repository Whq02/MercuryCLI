#!/usr/bin/env bun
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'

const argAfter = (flag: string): string | undefined => {
  const at = process.argv.indexOf(flag)
  return at >= 0 ? process.argv[at + 1] : undefined
}
const ROOT = process.cwd()
const DIST = argAfter('--dist') ?? join(ROOT, 'dist', 'mercury.mjs')
const VENDORED_NODE = vendoredNodeIn(join(DIST, '..'))
const NODE = existsSync(VENDORED_NODE) ? VENDORED_NODE : process.execPath.includes('bun') ? 'node' : process.execPath

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${cond ? '' : ` — ${detail ? `${detail}; ` : ''}fix: the owner choice is nextLiveCockpitOwner in src/daemon/concourse-workers/focus.ts, the reaper check is anotherLiveCockpitHoldsDaemon in src/daemon/control/ownedDaemon.ts, the hello facts are handshakeDaemon in src/daemon/control/handshake.ts, and the daemon record is readDaemonState in src/daemon/control/daemonState.ts; the live checks read the daemon log kept in the scratch world`}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — prove-owner-handover exceeded 240s; the pure decision never finished (read nextLiveCockpitOwner in src/daemon/concourse-workers/concourseWorkers.ts)')
  process.exit(1)
}, 240_000)
guard.unref?.()

const spawned: ChildProcess[] = []
const scratches: string[] = []
const idler = (): ChildProcess => {
  const c = spawn(NODE, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' })
  spawned.push(c)
  return c
}
function done(): never {
  for (const c of spawned) {
    try {
      c.kill('SIGKILL')
    } catch {}
  }
  for (const d of scratches) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {}
  }
  clearTimeout(guard)
  console.log(`\n${failures === 0 ? 'prove-owner-handover: ALL LAWS HOLD' : `prove-owner-handover: ${failures} FAILURE(S)`}`)
  process.exit(failures === 0 ? 0 : 1)
}

const sup = await import('../../src/daemon/concourse-workers/concourseWorkers.ts')
const owned = await import('../../src/daemon/control/ownedDaemon.ts')

section('§A the pure decision: the oldest live cockpit wins; dead, parked and ended records are never candidates')
{
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'owner-handover-pure-')))
  scratches.push(dir)
  const self = process.pid
  const b = idler()
  await wait(250)
  const bpid = b.pid ?? 0
  const now = Date.now()
  const workers = {
    version: 1,
    workers: {
      'concourse-w1': { runnerId: 'concourse-w1', sessionId: 's1', pid: self, focusedAt: now, focusedBy: `operator:${self}`, lastDeliveryAt: now },
      'concourse-w2': { runnerId: 'concourse-w2', sessionId: 's2', pid: bpid, focusedAt: now - 5000, focusedBy: `operator:${bpid}`, lastDeliveryAt: now },
      'concourse-w3': { runnerId: 'concourse-w3', sessionId: 's3', pid: 999999, focusedAt: now, focusedBy: 'operator:999999', lastDeliveryAt: now },
      'concourse-w4': { runnerId: 'concourse-w4', sessionId: 's4', pid: self, focusedAt: now, focusedBy: `operator:${self}`, parkedAt: now },
      'concourse-w5': { runnerId: 'concourse-w5', sessionId: 's5', pid: self, focusedAt: now, focusedBy: `operator:${self}`, endedAt: now },
    },
  }
  const wpath = join(dir, 'concourse-workers.json')
  writeFileSync(wpath, JSON.stringify(workers))
  check('the oldest live cockpit wins (b focused earlier than self)', sup.nextLiveCockpitOwner(null, dir) === bpid, String(sup.nextLiveCockpitOwner(null, dir)))
  check('the departing owner is excluded — the other live cockpit is chosen', sup.nextLiveCockpitOwner(self, dir) === bpid && sup.nextLiveCockpitOwner(bpid, dir) === self)
  check('a dead-terminal record is never a candidate', sup.nextLiveCockpitOwner(self, dir) !== 999999)
  const onlyDead = { version: 1, workers: { x: { runnerId: 'x', sessionId: 's', pid: 999999, focusedAt: now, focusedBy: 'operator:999999' } } }
  const deadPath = join(dir, 'dead.json')
  writeFileSync(deadPath, JSON.stringify(onlyDead))
  writeFileSync(wpath, JSON.stringify(onlyDead))
  check('no live cockpit ⇒ undefined (the daemon would shut down)', sup.nextLiveCockpitOwner(null, dir) === undefined)
  writeFileSync(wpath, JSON.stringify(workers))
  check('the parent reaper sees another live cockpit and steps aside', owned.anotherLiveCockpitHoldsDaemon(self, wpath) === true && owned.anotherLiveCockpitHoldsDaemon(999999, wpath) === true)
  check('a world holding only the departing cockpit ⇒ the reaper proceeds', owned.anotherLiveCockpitHoldsDaemon(self, deadPath) === false)
  b.kill('SIGKILL')
}


done()
