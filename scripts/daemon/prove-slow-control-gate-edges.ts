#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, GATE_HINT, NODE, ask, frameOf, passedTheGate, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { getProcessStartInstant } from '../../src/daemon/control/ownerWatch.ts'
import { judgePeer } from '../../src/platform/processes/operatorCaller.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${GATE_HINT}`}`)
}

async function doorRow(daemon: GateDaemon): Promise<Record<string, unknown> | undefined> {
  const said = await new Promise<{ stdout: string; stderr: string }>(done => {
    const health = spawn(NODE, [DIST, 'health', '--json'], { cwd: daemon.cwd, env: daemon.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    health.stdout.on('data', text => (stdout += String(text)))
    health.stderr.on('data', text => (stderr += String(text)))
    health.on('close', () => done({ stdout, stderr }))
  })
  const rows: Array<Record<string, unknown>> = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk)
    else if (value !== null && typeof value === 'object') {
      if ((value as { id?: unknown }).id === 'daemon-control-door') rows.push(value as Record<string, unknown>)
      Object.values(value).forEach(walk)
    }
  }
  try {
    walk(JSON.parse(said.stdout))
  } catch {
    return { unreadable: said.stdout.slice(0, 300), stderr: said.stderr.slice(-300) }
  }
  return rows[0]
}

const S = '33333333-3333-4333-8333-333333333333'
const T = '44444444-4444-4444-8444-444444444444'
const SERVICE_PROBE = `
if (process.argv.includes('--mercury-host-job')) {
  const { Worker } = require('node:worker_threads')
  const done = new Int32Array(new SharedArrayBuffer(4))
  new Worker(\`
    const { workerData } = require('node:worker_threads'), fs = require('node:fs'), net = require('node:net'), path = require('node:path')
    const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
    const ask = frame => new Promise(resolve => {
      const sock = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8')).controlSock
      const conn = net.connect(sock, () => conn.write(JSON.stringify({ proto: 21, auth: fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim(), by: 'operator', ...frame }) + '\\\\n'))
      let heard = ''
      conn.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ error: String(error) }) }).on('close', () => resolve(JSON.parse(heard.trim() || '{}')))
    })
    ;(async () => {
      const out = {
        own: await ask({ op: 'sessionControl', action: 'set-model', sessionId: '${S}', model: 'none' }),
        other: await ask({ op: 'sessionControl', action: 'set-model', sessionId: '${T}', model: 'none' }),
        answer: await ask({ op: 'sessionControl', action: 'answer-permission', sessionId: '${S}', requestId: 'none', allow: true }),
      }
      fs.writeFileSync(path.join(process.env.MERCURY_CONFIG_DIR, 'service-probe.json'), JSON.stringify(out))
    })().finally(() => { Atomics.store(workerData.done, 0, 1); Atomics.notify(workerData.done, 0) })
  \`, { eval: true, workerData: { done } })
  Atomics.wait(done, 0, 0, 60000)
  process.exit(0)
}
`

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-gate-edges-')))
const daemons: GateDaemon[] = []
try {
  const serviceRoot = join(scratch, 'service')
  mkdirSync(join(serviceRoot, 'home', 'host', 'pods'), { recursive: true })
  writeFileSync(join(serviceRoot, 'probe.cjs'), SERVICE_PROBE)
  writeFileSync(join(serviceRoot, 'home', 'host', 'pods', 'probe.json'), JSON.stringify({ id: 'probe', name: 'probe', vendor: 'runpod', price: 0, jobKind: 'setup', jobState: 'queued', generation: 'g1', sessionId: S, step: 'waiting for SSH', jobStartedAt: Date.now(), advancedAt: Date.now() }))
  const started = await Promise.allSettled([startGateDaemon(join(scratch, 'plain')), startGateDaemon(join(scratch, 'no-native'), { MERCURY_NATIVE_PACK_DIR: join(scratch, 'no-such-pack') }), startGateDaemon(serviceRoot, { NODE_OPTIONS: `--require ${join(serviceRoot, 'probe.cjs')}` })])
  for (const outcome of started) if (outcome.status === 'fulfilled') daemons.push(outcome.value)
  const ready = (outcome: PromiseSettledResult<GateDaemon>): GateDaemon => {
    if (outcome.status === 'rejected') throw outcome.reason
    return outcome.value
  }
  const plain = ready(started[0])
  const bare = ready(started[1])
  const servicing = ready(started[2])
  const health = Promise.all([doorRow(plain), doorRow(bare)])

  const stand = spawn(NODE, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true })
  const gone = new Promise<void>(resolve => stand.once('close', () => resolve()))
  try {
    await once(stand, 'spawn')
    const pid = stand.pid
    if (pid === undefined) throw new Error('the stand-in has no process number')
    const startedAtMs = Date.parse(getProcessStartInstant(pid) ?? '')
    if (!Number.isFinite(startedAtMs)) throw new Error('the start of the stand-in could not be read')
    const asItself = await judgePeer({ pid, startedAtMs }, () => undefined)
    const asReused = await judgePeer({ pid, startedAtMs: startedAtMs + 10_000 }, () => undefined)
    const mismatch = process.platform === 'win32' ? /is not the process that was asked about: its number now names another process/ : /is not the process that connected: its number now names another process/
    check('a caller whose process number now names a process that started at another time is refused', !/its number now names another process/.test(asItself.inside ?? '') && mismatch.test(asReused.inside ?? ''), JSON.stringify({ asItself, asReused }))
  } finally {
    if (stand.exitCode === null && stand.signalCode === null) stand.kill()
    await gone
  }

  const unreadOperator = await ask(bare.sock, frameOf(bare, 'sessionControl', 'answer-permission'))
  const unreadRead = await ask(bare.sock, frameOf(bare, 'status'))
  check('with no native pack the daemon refuses operator verbs, naming the pack and its remedy, and still answers keyholder reads', unreadOperator.code === 'EOPERATOR' && /native pack could not be loaded/.test(unreadOperator.error ?? '') && /cannot be told apart from a Mercury session/.test(unreadOperator.error ?? '') && passedTheGate(unreadRead) && unreadRead.ok === true, JSON.stringify({ unreadOperator, unreadRead }))
  const probed = join(servicing.home, 'service-probe.json')
  for (const until = Date.now() + 30_000; !existsSync(probed) && Date.now() < until; ) await Bun.sleep(100)
  const service = existsSync(probed) ? (JSON.parse(readFileSync(probed, 'utf8')) as Record<'own' | 'other' | 'answer', { code?: string }>) : null
  check('a service the daemon started for session S may change S’s model and nothing else: set-model on another session and answer-permission on S are refused to it', service !== null && service.own.code !== 'EOPERATOR' && service.own.code !== 'EAUTH' && service.other.code === 'EOPERATOR' && service.answer.code === 'EOPERATOR', JSON.stringify(service))
  const [healthy, unhealthy] = await health
  check('mercury health says who may act for the operator through the daemon: ok with the native pack, a failure naming only the rebuild without it', healthy?.status === 'ok' && unhealthy?.status === 'fail' && /build-native/.test(String(unhealthy?.fix ?? '')) && !/--chat/.test(String(unhealthy?.fix ?? '')), JSON.stringify({ healthy, unhealthy }))
} finally {
  await Promise.all(daemons.map(stopGateDaemon))
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-gate-edges: ALL LAWS HOLD' : `\nprove-slow-control-gate-edges: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
