#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'redirect-once-')))
try {
  const redirected = join(scratch, 'home')
  mkdirSync(join(redirected, 'daemon'), { recursive: true })
  const plane = join(redirected, 'daemon', 'control.sock')
  const stand = spawn(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', detached: true })
  writeFileSync(join(redirected, 'daemon', 'daemon.json'), JSON.stringify({ pid: stand.pid, controlSock: plane }))
  writeFileSync(join(redirected, 'daemon', 'control.key'), 'k'.repeat(64), { mode: 0o600 })
  const dials = new Map<string, string[]>()
  const servers = [[plane, 4242], [`${plane}.4242`, 4343], [`${plane}.4343`, 4444]].map(([path, onward]) => {
    const heard: string[] = []
    dials.set(String(path), heard)
    const server = net.createServer(conn => conn.setEncoding('utf8').once('data', text => {
      const frame = JSON.parse(String(text).trim()) as { op?: string }
      heard.push(String(frame.op))
      conn.end(JSON.stringify(frame.op === 'hello' ? { ok: true, op: 'hello', proto: 21, minProto: 1, ready: true, pid: stand.pid, predecessorPids: [] } : { ok: false, code: 'EREDIRECT', host: onward, error: 'redirected' }) + '\n')
    }))
    server.listen(String(path))
    return server
  })
  await Bun.sleep(200)
  const stopped = await new Promise<string>(done => {
    const stop = spawn(NODE, [DIST, 'daemon', 'stop'], { cwd: scratch, env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: redirected, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    stop.stderr.on('data', text => (said += String(text)))
    stop.on('close', () => done(said))
  })
  for (const server of servers) server.close()
  stand.kill()
  check('a redirect is followed once and never twice: the stop reaches the daemon the plane names, and not the one that daemon names in turn', JSON.stringify(dials.get(plane)?.filter(op => op === 'shutdown')) === '["shutdown"]' && JSON.stringify(dials.get(`${plane}.4242`)) === '["shutdown"]' && dials.get(`${plane}.4343`)?.length === 0, `${JSON.stringify(Object.fromEntries(dials))} · ${stopped.slice(-400)}`)
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-daemon-redirect-once: ALL LAWS HOLD' : `\nprove-daemon-redirect-once: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
