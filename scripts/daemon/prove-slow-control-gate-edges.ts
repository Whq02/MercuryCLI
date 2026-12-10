#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, GATE_HINT, NODE, ask, frameOf, passedTheGate, startGateDaemon, stopGateDaemon, type GateDaemon } from '../lib/controlGateDaemon.ts'
import { removeScratch } from '../lib/removeScratch.ts'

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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-gate-edges-')))
const daemons: GateDaemon[] = []
try {
  const [plain, reused, bare] = await Promise.all([startGateDaemon(join(scratch, 'plain')), startGateDaemon(join(scratch, 'reused'), { MERCURY_PEER_START_SHIFT_MS: '10000' }), startGateDaemon(join(scratch, 'no-native'), { MERCURY_NATIVE_PACK_DIR: join(scratch, 'no-such-pack') })])
  daemons.push(plain, reused, bare)
  const health = Promise.all([doorRow(plain), doorRow(bare)])

  const asReused = await ask(reused.sock, frameOf(reused, 'sessionControl', 'answer-permission'))
  check('a caller whose process number now names a process that started at another time is refused', asReused.code === 'EOPERATOR' && /is not the process that connected: its number now names another process/.test(asReused.error ?? ''), JSON.stringify(asReused))

  const unreadOperator = await ask(bare.sock, frameOf(bare, 'sessionControl', 'answer-permission'))
  const unreadRead = await ask(bare.sock, frameOf(bare, 'status'))
  check('with no native pack the daemon refuses operator verbs, naming the pack and its remedy, and still answers keyholder reads', unreadOperator.code === 'EOPERATOR' && /native pack could not be loaded/.test(unreadOperator.error ?? '') && /cannot be told apart from a Mercury session/.test(unreadOperator.error ?? '') && passedTheGate(unreadRead) && unreadRead.ok === true, JSON.stringify({ unreadOperator, unreadRead }))
  const [healthy, unhealthy] = await health
  check('mercury health says who may act for the operator through the daemon: ok with the native pack, a failure naming only the rebuild without it', healthy?.status === 'ok' && unhealthy?.status === 'fail' && /build-native/.test(String(unhealthy?.fix ?? '')) && !/--chat/.test(String(unhealthy?.fix ?? '')), JSON.stringify({ healthy, unhealthy }))
} finally {
  await Promise.all(daemons.map(stopGateDaemon))
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-gate-edges: ALL LAWS HOLD' : `\nprove-slow-control-gate-edges: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
