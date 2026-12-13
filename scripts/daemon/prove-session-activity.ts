#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { archiveIdleSession } from '../../src/daemon/concourse-workers/archive.ts'
import { markConcourseWorkerActivity, markConcourseWorkerTurnSettled } from '../../src/daemon/concourse-workers/marks.ts'
import type { ConcourseWorkerRecordV1 } from '../../src/daemon/concourse-workers/record.ts'
import * as store from '../../src/daemon/concourse-workers/store.ts'
import { runsWork, sessionRunsWork, workOfASessionNow } from '../../src/daemon/concourse-workers/windowHold.ts'
import { daemonDir } from '../../src/daemon/control/controlSocket.ts'
import { sweepIdleEmptyConcourseSessions } from '../../src/daemon/control/idleRetirement.ts'
import { sweepRunnerRecord } from '../../src/daemon/process-sweep/processSweepRun.ts'
import { liveRecordBySession } from '../../src/daemon/session-seat/state.ts'
import { tellSessionCompanion } from '../../src/daemon/session-seat/verbs.ts'

const dir = daemonDir()
const workers = store.concourseWorkersPath(dir)
const delta = store.concourseDeltaPath(dir)
const short = 'concourse-w1'
const sessionId = crypto.randomUUID()
const disk = (): ConcourseWorkerRecordV1 => JSON.parse(readFileSync(workers, 'utf8')).workers[short]
const stamp = (): number => JSON.parse(readFileSync(delta, 'utf8')).revision
const tick = (at: number): void => markConcourseWorkerActivity(short, { turnActive: true, lastTurnAt: at })
const check = (words: string, ok: boolean): void => {
  if (!ok) throw new Error(`${words}: ${JSON.stringify(disk().activity)} · revision ${stamp()}`)
  console.log(`[PASS] ${words}`)
}
process.env.MERCURY_DURABLE_FSYNC = '1'
store.updateConcourseWorkers(records => {
  records[short] = {
    schema: 1, runnerId: short, sessionId, workspaceId: proofHome, pid: process.pid,
    isolation: 'shared', modelKey: 'fixture', spawnedAt: 1, lastLiveAt: 1, lastDeliveryAt: 2,
  }
})
const probe = await open(join(proofHome, 'probe'), 'wx')
const handle = Object.getPrototypeOf(probe) as FileHandle
await probe.close()
const sync = handle.sync
const flushes: string[] = []
async function hold(at: number, run: () => Promise<void>, target: 'workers' | 'delta' = 'workers'): Promise<void> {
  const reached = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const first = flushes.length
  let drained: Promise<void> | undefined
  handle.sync = async function () {
    if ((await this.stat()).isFile()) {
      flushes.push(readdirSync(dir).some(name => name.startsWith('.concourse-delta.json.')) ? 'delta' : 'workers')
      if (flushes.indexOf(target, first) === flushes.length - 1) {
        reached.resolve()
        await release.promise
      }
    }
    return sync.call(this)
  }
  try {
    const last = disk().activity?.lastTurnAt
    const before = stamp()
    tick(at)
    check('the output clock returns without blocking on the workers or delta flush', disk().activity?.lastTurnAt === last && stamp() === before)
    drained = store.drainActivityTimes()
    const held = await Promise.race([reached.promise.then(() => true), drained.then(() => false)])
    check('before the workers rename a crash loses only an uncommitted display time; the prior record, delivery and delta stand', held && disk().activity?.lastTurnAt === last && disk().lastDeliveryAt === 2 && stamp() === before && !existsSync(`${workers}.lock`))
    await run()
  } finally {
    release.resolve()
    try { await drained } finally { handle.sync = sync }
  }
}

await hold(11, async () => {
  const peer = store.readSessionWorkers(dir)[short]!
  const archive = await archiveIdleSession(peer, 'operator', null)
  check('a peer profile still reads working and the phone cannot archive the turn while its output clock is pending', runsWork(peer, null) && archive.outcome === 'refused' && archive.detail.includes('still active'))
  let stopped = false
  const idle = sweepIdleEmptyConcourseSessions({ kill: () => (stopped = true) }, { dir, thresholdMs: 1, nowMs: 1_000_000 })
  check('idle retirement, a leaving window and the process sweep all see live work through the held flush', idle.length === 0 && !stopped && sessionRunsWork(peer) && await workOfASessionNow(peer, undefined, 1) === 'runs' && sweepRunnerRecord(peer, process.pid, false).activity === 'working')
  let sent = ''
  const roster = { door: (id: string) => id === short ? { closed: false, send: (name: string) => { sent = name; return { id: 1, answer: Promise.resolve({}) } } } : undefined } as unknown as Parameters<typeof tellSessionCompanion>[2]
  const answer = await tellSessionCompanion(sessionId, { took: [1] }, roster, dir)
  check('the bar gets its runner’s answer while the workers flush is still held', sent === 'session/screen_companion' && answer.outcome === 'applied' && disk().activity?.lastTurnAt === null)
  tick(12)
  tick(13)
})
check('after a commit the last output time and its delta are both durable, with intervening times folded together', disk().activity?.lastTurnAt === 13 && flushes.join(',') === 'workers,delta,workers,delta')
let controlStamp = 0
await hold(14, async () => {
  store.updateConcourseWorkers(records => { records[short]!.title = 'chosen' })
  controlStamp = stamp()
  check('a control write commits the pending clock with its own change before returning', disk().title === 'chosen' && disk().activity?.lastTurnAt === 14)
}, 'delta')
check('a stale flush cannot overwrite the control or its later delta', disk().title === 'chosen' && stamp() === controlStamp)
await hold(15, async () => {
  markConcourseWorkerActivity(short, { turnActive: true, waitingOnAgents: 1 })
  check('a change of state or count is synchronous and carries the last pending time', disk().activity?.state === 'waiting' && disk().activity?.subagents === 1 && disk().activity?.lastTurnAt === 15)
})
markConcourseWorkerActivity(short, { turnActive: true })
await hold(16, async () => {
  markConcourseWorkerTurnSettled(short)
  check('a crash after settlement cannot lose the lifecycle write: the settled record already stands on disk', disk().activity?.state === 'idle' && disk().lastTurnSettledAt !== undefined)
})
check('an older activity cannot revive settled work', disk().activity?.state === 'idle' && disk().activity?.lastTurnAt === disk().lastTurnSettledAt)
store.updateConcourseWorkers(records => { records[short]!.lastDeliveryAt = 2; delete records[short]!.lastTurnSettledAt; delete records[short]!.activity })
const next = crypto.randomUUID()
await hold(17, async () => {
  const replacement = { ...disk(), sessionId: next, spawnedAt: 3 }
  writeFileSync(`${workers}.next`, JSON.stringify({ version: 1, workers: { [short]: replacement } }))
  renameSync(`${workers}.next`, workers)
})
check('another writer replacing the runner wins; no clock from the old chat reaches the new one', liveRecordBySession(sessionId, dir) === undefined && liveRecordBySession(next, dir)?.activity?.lastTurnAt === null)
await hold(18, async () => {
  const other = { ...disk(), title: 'changed by another writer' }
  writeFileSync(`${workers}.next`, JSON.stringify({ version: 1, workers: { [short]: other } }))
  renameSync(`${workers}.next`, workers)
})
check('a concurrent change for the same runner is preserved when its time follows it to disk', disk().title === 'changed by another writer' && disk().activity?.lastTurnAt === 18)
const last = stamp()
process.env.MERCURY_FAULT_INJECT = 'rename@concourse-delta.json:throw'
tick(19)
await store.drainActivityTimes()
delete process.env.MERCURY_FAULT_INJECT
check('a failure between renames leaves the complete new workers record durable even if its delta did not land', disk().activity?.lastTurnAt === 19 && stamp() === last && store.readSessionWorkers(dir)[short]?.activity?.lastTurnAt === 19)
process.env.MERCURY_FAULT_INJECT = 'flush-file@concourse-workers.json:throw'
tick(20)
await store.drainActivityTimes()
delete process.env.MERCURY_FAULT_INJECT
check('a failed workers flush never advances the record or its delta', disk().activity?.lastTurnAt === 19 && stamp() === last)
tick(21)
await store.drainActivityTimes()
check('the next publication flushes and installs both files', disk().activity?.lastTurnAt === 21 && stamp() > last)
await hold(22, async () => {
  store.updateConcourseWorkers(records => {
    tick(23)
    records[short]!.title = 'nested'
  })
  check('a clock noted inside a control mutation belongs to that same durable write', disk().title === 'nested' && disk().activity?.lastTurnAt === 23)
}, 'delta')
check('no prepared file or records lock remains', !readdirSync(dir).some(name => name.endsWith('.tmp') || name.endsWith('.lock')))
