#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { controlSockPath, predecessorSockPath } from '../../src/daemon/control/controlSocket.ts'
import { MERCURY_DAEMON_PROTO } from '../../src/daemon/control/protocol.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const NODE = nodeBinPath()
const DIST = builtDist()
const HINT = 'daemonControlRpc in src/daemon/control/controlSocket.ts follows an EREDIRECT once, to the earlier daemon the plane names by pid (predecessorSockPath), and never a second time; rebuild with bun run build.ts'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

type Frame = { op?: string; proto?: number }
type Answer = (frame: Frame) => Record<string, unknown>
type Host = 'plane' | number

async function stopAgainst(name: string, answers: (stand: number) => Array<[Host, Answer]>): Promise<{ dials: Map<Host, Frame[]>; said: string }> {
  const home = join(scratch, name)
  const dir = join(home, 'daemon')
  mkdirSync(dir, { recursive: true })
  process.env.MERCURY_DAEMON_DIR = dir
  const plane = controlSockPath()
  const stand = spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached: true })
  const servers: net.Server[] = []
  try {
    writeFileSync(join(dir, 'daemon.json'), JSON.stringify({ pid: stand.pid, controlSock: plane }))
    writeFileSync(join(dir, 'control.key'), 'k'.repeat(64), { mode: 0o600 })
    const dials = new Map<Host, Frame[]>()
    for (const [host, answer] of answers(stand.pid!)) {
      const heard: Frame[] = []
      dials.set(host, heard)
      const server = net.createServer(conn => conn.setEncoding('utf8').once('data', text => {
        const frame = JSON.parse(String(text).trim()) as Frame
        heard.push({ op: frame.op, proto: frame.proto })
        conn.end(JSON.stringify(answer(frame)) + '\n')
      }))
      servers.push(server)
      const ready = once(server, 'listening')
      server.listen(host === 'plane' ? plane : predecessorSockPath(host, plane))
      await ready
    }
    const stop = spawn(NODE, [DIST, 'daemon', 'stop'], { cwd: scratch, env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' }, stdio: ['ignore', 'ignore', 'pipe'] })
    let said = ''
    stop.stderr.on('data', text => (said += String(text)))
    await once(stop, 'close')
    return { dials, said }
  } finally {
    for (const server of servers) server.close()
    stand.kill()
  }
}

const NOW = MERCURY_DAEMON_PROTO
const BEHIND = NOW - 1
const hello = (stand: number): Record<string, unknown> => ({ ok: true, op: 'hello', proto: NOW, minProto: 1, ready: true, pid: stand, predecessorPids: [] })
const redirect = (host: number): Answer => () => ({ ok: false, code: 'EREDIRECT', host, error: 'redirected' })
const ops = (heard: Frame[] | undefined): string => JSON.stringify((heard ?? []).filter(frame => frame.op === 'shutdown').map(frame => frame.proto))

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'redirect-once-')))
try {
  const twice = await stopAgainst('twice', stand => [['plane', frame => (frame.op === 'hello' ? hello(stand) : redirect(4242)(frame))], [4242, redirect(4343)], [4343, redirect(4444)]])
  check('a redirect is followed once and never twice: the stop reaches the daemon the plane names, and not the one that daemon names in turn', ops(twice.dials.get('plane')) === `[${NOW}]` && ops(twice.dials.get(4242)) === `[${NOW}]` && twice.dials.get(4343)?.length === 0, `${JSON.stringify(Object.fromEntries(twice.dials))} · ${twice.said.slice(-400)}`)

  const behind = await stopAgainst('behind', stand => [['plane', frame => (frame.op === 'hello' ? hello(stand) : redirect(5252)(frame))], [5252, frame => ((frame.proto ?? 0) > BEHIND ? { ok: false, code: 'EPROTO', error: 'proto mismatch', serverProto: BEHIND, serverVersion: '1.1.5' } : { ok: true, op: 'shutdown', reaped: 0, workers: [] })]])
  check('after a redirect, the protocol step is taken with the daemon redirected to: a daemon one protocol behind is asked again in its own dialect at its own socket, and the plane is not asked again', ops(behind.dials.get('plane')) === `[${NOW}]` && ops(behind.dials.get(5252)) === `[${NOW},${BEHIND}]`, `${JSON.stringify(Object.fromEntries(behind.dials))} · ${behind.said.slice(-400)}`)
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-daemon-redirect-once: ALL LAWS HOLD' : `\nprove-daemon-redirect-once: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
