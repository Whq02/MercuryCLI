#!/usr/bin/env bun
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireDaemonLock, controlKeyPath, controlSockPath, daemonDir, daemonStatePath, mintControlKey, writeDaemonState } from '../../src/daemon/control/controlSocket.ts'
import { DaemonBreaker } from '../../src/daemon/control/daemonBreaker.ts'
import { isProcessAlive } from '../../src/daemon/control/ownerWatch.ts'
import { TaskRoster } from '../../src/daemon/roster/roster.ts'
import { periodicArmer } from '../../src/daemon/run/periodic.ts'
import { spawnSuccessorDaemon } from '../../src/daemon/run/restart.ts'
import { armWaysOut, shutdownDaemon } from '../../src/daemon/run/shutdown.ts'
import { makeDaemonRunState } from '../../src/daemon/run/state.ts'
import { pollUntil } from '../../src/platform/async/deadline.ts'
import { canonicalHomeSpelling } from '../../src/platform/environment/envUtils.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const role = process.argv[2]
const path = (name: string) => join(daemonDir(), name)
const free = () => ![controlKeyPath(), daemonStatePath(), path('daemon.lock')].some(file => existsSync(file))
const seen = (file: string) => pollUntil(() => existsSync(file) ? true : undefined, 25, 10_000, () => false)

if (role === 'runner') {
  const ignore = () => writeFileSync(path('ignored'), 'yes')
  process.on('SIGTERM', ignore)
  process.stdin.on('end', ignore).resume()
  setInterval(() => {}, 1 << 30)
  writeFileSync(path('runner'), String(process.pid))
} else if (role && process.env.MERCURY_DAEMON_SUCCESSOR_OF) {
  writeFileSync(path('successor'), JSON.stringify({ pid: process.pid, free: free() }), { flag: 'wx' })
} else if (role) {
  const dir = process.env.MERCURY_CONFIG_DIR!
  if (daemonDir() !== join(canonicalHomeSpelling(dir), 'daemon')) throw new Error('Not in the scratch home')
  const state = makeDaemonRunState({ dir, bootBuildTree: null, foreground: false, breaker: new DaemonBreaker(), maxInflight: 1, controlEnabled: true })
  state.daemonLock = await acquireDaemonLock()
  if (!state.daemonLock) throw new Error('The fixture daemon did not acquire its lock')
  await mintControlKey()
  await writeDaemonState({ pid: process.pid, version: 'fixture', origin: 'transient', startedAt: state.startedAt, dir, controlSock: controlSockPath() })
  const waiting = Promise.withResolvers<void>()
  class HeldRoster extends TaskRoster {
    override async askedSettled(): Promise<void> {
      waiting.resolve()
      await super.askedSettled()
      if (role !== 'stubborn') await new Promise<void>(() => {})
    }
  }
  state.roster = new HeldRoster(state)
  if (role === 'stubborn') {
    const worker = state.roster.registerLongLived('concourse-w1', {
      role: 'MERCURY_CONCOURSE_WORKER', cwd: dir, agentName: 'fixture', agentId: 'fixture', model: 'fixture', effort: 'low', appendSystemPrompt: '',
    })
    if (!worker.ok || !await seen(path('runner'))) throw new Error(worker.error ?? 'The runner did not start')
  }
  const started = Date.now()
  const successors: number[] = []
  let released = 0
  let resolved = 0
  state.restartAfterTeardown = true
  state.releaseHeldReading = () => { released++ }
  const needs = {
    keepAlive: periodicArmer(state)('the keep-alive', () => {}),
    resolveShutdown: () => { resolved++ },
    spawnSuccessorDaemon: () => {
      if (!state.teardownComplete || !free()) throw new Error('The successor was called before teardown')
      const pid = spawnSuccessorDaemon(undefined, dir)
      successors.push(pid ?? 0)
      return pid
    },
  }
  const shutdown = (why: string) => shutdownDaemon(state, needs, why)
  armWaysOut({ shutdown, persistCrash: () => {} })
  shutdown('restart')
  await waiting.promise
  shutdown('again')
  process.once('exit', code => {
    writeFileSync(path('exit'), JSON.stringify({ code, elapsed: Date.now() - started, free: free(), complete: state.teardownComplete, successors, released, resolved }))
  })
  if (role === 'crash') process.emit('uncaughtException', new Error('fixture crash while waiting'), 'uncaughtException')
  if (role === 'superseded') {
    await writeDaemonState({ pid: process.ppid, version: 'other', origin: 'transient', startedAt: Date.now(), dir, controlSock: controlSockPath() })
    writeFileSync(controlKeyPath(), 'other')
    process.exit(1)
  }
} else {
  let failed = 0
  for (const order of ['held', 'crash', 'stubborn', 'superseded']) {
    const dir = mkdtempSync(join(tmpdir(), 'daemon-deadline-'))
    const file = (name: string) => join(dir, 'daemon', name)
    const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8'))
    try {
      const child = Bun.spawn([process.execPath, process.argv[1]!, order], { env: { ...process.env, MERCURY_CONFIG_DIR: dir, MERCURY_HOME: undefined }, stdout: 'inherit', stderr: 'inherit' })
      const code = await child.exited
      const exit = read('exit')
      const successor = exit.successors.length === 1 && await seen(file('successor')) ? read('successor') : null
      const ended = order !== 'stubborn' || (existsSync(file('ignored')) && !isProcessAlive(read('runner')))
      const handed = order === 'superseded'
        ? exit.successors.length === 0 && !existsSync(file('daemon.lock')) && read('daemon.json').pid === process.pid && readFileSync(file('control.key'), 'utf8') === 'other'
        : exit.free && successor?.free && successor.pid === exit.successors[0]
      const ok = code === (order === 'stubborn' ? 0 : 1) && exit.complete && exit.released === 1 && exit.resolved === 1 && handed && ended
      if (!ok) failed++
      const expected = order === 'superseded' ? 'leaves the new record and key alone' : 'hands an unlocked home to exactly one successor'
      console.log(`[${ok ? 'PASS' : 'FAIL'}] ${order}: repeated shutdown ${expected} — ${JSON.stringify({ exit, successor, ended })}`)
    } finally {
      if (existsSync(file('runner'))) {
        const pid = read('runner')
        if (isProcessAlive(pid)) process.kill(pid, 'SIGKILL')
      }
      removeScratch(dir)
    }
  }
  process.exitCode = failed ? 1 : 0
}
