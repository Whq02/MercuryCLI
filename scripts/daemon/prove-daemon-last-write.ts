#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { completeFencedRetirement } from '../../src/daemon/concourse-workers/park.ts'
import { intendPark } from '../../src/daemon/concourse-workers/record.ts'
import { readSessionWorkers, updateConcourseWorkers } from '../../src/daemon/concourse-workers/store.ts'
import { acquireDaemonLock, controlSockPath, daemonDir, readDaemonState, writeDaemonState } from '../../src/daemon/control/controlSocket.ts'
import { DaemonBreaker } from '../../src/daemon/control/daemonBreaker.ts'
import { TaskRoster } from '../../src/daemon/roster/roster.ts'
import { periodicArmer } from '../../src/daemon/run/periodic.ts'
import { shutdownDaemon } from '../../src/daemon/run/shutdown.ts'
import { makeDaemonRunState } from '../../src/daemon/run/state.ts'
import { canonicalHomeSpelling } from '../../src/platform/environment/envUtils.ts'

const home = daemonDir()
if (home !== join(canonicalHomeSpelling(proofHome), 'daemon')) throw new Error('The daemon must use the scratch home')
const lock = join(home, 'daemon.lock')
const short = 'concourse-w1'
const state = makeDaemonRunState({ dir: proofHome, bootBuildTree: null, foreground: true, breaker: new DaemonBreaker(), maxInflight: 1, controlEnabled: true })
state.daemonLock = await acquireDaemonLock()
if (!state.daemonLock) throw new Error('The fixture daemon did not acquire its lock')
await writeDaemonState({ pid: process.pid, version: 'fixture', origin: 'transient', startedAt: state.startedAt, dir: proofHome, controlSock: controlSockPath() })
updateConcourseWorkers(records => {
  records[short] = {
    schema: 1, runnerId: short, sessionId: crypto.randomUUID(), workspaceId: proofHome,
    isolation: 'shared', modelKey: 'fixture', spawnedAt: state.startedAt, lastLiveAt: state.startedAt,
  }
  intendPark(records[short], 'park', 'window')
})
const parked = (): boolean => {
  const record = readSessionWorkers()[short]
  return record?.parkedAt !== undefined && record.parkIntent === undefined
}
const writing = Promise.withResolvers<void>()
const finish = Promise.withResolvers<void>()
const ended = Promise.withResolvers<void>()
class ParkingRoster extends TaskRoster {
  override async askedSettled(): Promise<void> {
    await super.askedSettled()
    writing.resolve()
    await finish.promise
    await completeFencedRetirement(short)
  }
}
state.roster = new ParkingRoster(state)
const arm = periodicArmer(state)
let reconcileStopped = false
arm('the reconcile tick', () => {}, () => { reconcileStopped = true })
state.restartAfterTeardown = true
let successor: { parked: boolean; locked: boolean } | undefined
shutdownDaemon(state, {
  keepAlive: arm('the keep-alive', () => {}),
  resolveShutdown: ended.resolve,
  spawnSuccessorDaemon: () => {
    successor = { parked: parked(), locked: existsSync(lock) }
    return undefined
  },
}, 'window-left')
await Promise.race([writing.promise, ended.promise])
const during = {
  stopping: (await readDaemonState())?.state === 'stopping', locked: existsSync(lock),
  complete: state.teardownComplete, parked: parked(), successor, reconcileStopped,
}
finish.resolve()
await ended.promise
const held = during.stopping && during.locked && !during.complete && !during.parked && during.successor === undefined
const handed = successor?.parked === true && !successor.locked && state.teardownComplete && !existsSync(lock) && parked()
console.log(`[${during.reconcileStopped ? 'PASS' : 'FAIL'}] periodic reconciliation stops before the last session record is published`)
console.log(`[${held ? 'PASS' : 'FAIL'}] a stopping daemon still owns its home while the last runner's park is outstanding — ${JSON.stringify(during)}`)
console.log(`[${handed ? 'PASS' : 'FAIL'}] the successor receives an unlocked home with the final park already published — ${JSON.stringify(successor)}`)
process.exit(during.reconcileStopped && held && handed ? 0 : 1)
