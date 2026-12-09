#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const NODE = nodeBinPath()
const DIST = builtDist()
const HINT = 'every daemon op and session-control action declares its caller (anyone, keyholder, operator, operator-or-own-runner) on its SESSION_VERBS row in src/daemon/runner-wire/sessionVerbs.ts, and src/daemon/control/controlGate.ts refuses an operator verb to a process the kernel names as running inside a Mercury session of this home; rebuild with bun run build.ts'

const OPERATOR_OPS = ['shutdown', 'dispatch', 'reply', 'kill', 'reconfigure', 'sessionAdmit', 'concourseAdmit', 'concourseWithdraw', 'concourseWarm', 'sessionDispatch', 'concourseDispatch', 'sessionFileRestore', 'sessionRewind', 'sessionRelease', 'concourseRelease', 'restart-when-idle', 'processSweep']
const KEYHOLDER_OPS = ['list', 'has', 'status', 'sessionList', 'concourseList', 'signIns', 'extensionsChanged', 'process-session']
const OPERATOR_ACTIONS = ['answer-permission', 'set-permission-mode', 'grant-workflows', 'revoke-workflows', 'set-spawn-switch', 'send-now', 'board-post', 'set-model', 'set-effort', 'set-kit', 'set-schedule', 'set-title', 'focus', 'blur', 'pause', 'resume', 'attach', 'detach', 'park', 'park-all', 'stop', 'interrupt', 'leave', 'stop-agent', 'resume-agent', 'withdraw-send', 'background-shell', 'pause-gate', 'mcp-action']
const KEYHOLDER_ACTIONS = ['session-facts', 'mcp-tools']
const UNADVERTISED_ACTIONS = ['mcp-action', 'mcp-tools']

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

type Reply = { ok?: boolean; code?: string; error?: string; outcome?: string; detail?: string }
type Daemon = { home: string; cwd: string; env: NodeJS.ProcessEnv; key: string; sock: string }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-gate-')))

function ask(sock: string, frame: Record<string, unknown>): Promise<Reply> {
  return new Promise(resolve => {
    const conn = net.connect(sock, () => conn.write(JSON.stringify(frame) + '\n'))
    let heard = ''
    conn.setEncoding('utf8').on('data', text => (heard += text)).on('error', error => (heard = JSON.stringify({ ok: false, code: 'ECONN', error: String(error) }))).on('close', () => resolve(JSON.parse(heard.trim() || '{}') as Reply))
  })
}

const ASKER = `
const net = require('node:net')
const [sock, frames] = process.argv.slice(1)
const one = frame => new Promise(done => {
  const conn = net.connect(sock, () => conn.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  conn.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
;(async () => { const out = []; for (const frame of JSON.parse(frames)) out.push(await one(frame)); process.stdout.write(JSON.stringify(out)) })()
`

function askFromChild(sock: string, frames: Array<Record<string, unknown>>): Reply[] {
  const ran = spawnSync(NODE, ['-e', ASKER, sock, JSON.stringify(frames)], { encoding: 'utf8', timeout: 60_000 })
  return ran.status === 0 ? (JSON.parse(ran.stdout) as Reply[]) : frames.map(() => ({ ok: false, code: 'ECHILD', error: ran.stderr }))
}

async function startDaemon(name: string, extra: Record<string, string> = {}): Promise<Daemon> {
  const root = join(scratch, name)
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: root, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ...extra }
  spawn(NODE, [DIST, 'daemon', 'run', cwd], { cwd, env, stdio: 'ignore', detached: true }).unref()
  const until = Date.now() + 60_000
  for (;;) {
    const statePath = join(home, 'daemon', 'daemon.json')
    if (existsSync(statePath) && existsSync(join(home, 'daemon', 'control.key'))) {
      const sock = (JSON.parse(readFileSync(statePath, 'utf8')) as { controlSock: string }).controlSock
      const hello = await ask(sock, { op: 'hello' })
      if ((hello as { ready?: boolean }).ready === true) return { home, cwd, env, key: readFileSync(join(home, 'daemon', 'control.key'), 'utf8').trim(), sock }
    }
    if (Date.now() > until) throw new Error(`the daemon in ${home} did not come up`)
    await Bun.sleep(100)
  }
}

function stopDaemon(daemon: Daemon): void {
  spawnSync(NODE, [DIST, 'daemon', 'stop'], { cwd: daemon.cwd, env: daemon.env, stdio: 'ignore', timeout: 30_000 })
  reapDaemonFoldersSync([daemon.home])
}

const SESSION = '00000000-0000-4000-8000-000000000000'
const frameOf = (daemon: Daemon, op: string, action?: string): Record<string, unknown> => ({
  op,
  proto: 20,
  auth: daemon.key,
  sessionId: SESSION,
  by: 'operator',
  pid: process.pid,
  clientPid: process.pid,
  peerPid: process.pid,
  ...(action === undefined ? {} : { action }),
  ...(op === 'processSweep' ? { action: 'facts' } : {}),
  ...(op === 'process-session' ? { startedAtMs: Date.now() } : {}),
})
const refusedAsInside = (reply: Reply): boolean => reply.ok === false && reply.code === 'EOPERATOR' && /acts for the operator, so the daemon did not take it: process \d+ cannot be the operator — it runs under Mercury session \d+\. Do it at the session’s screen, or from a terminal of your own outside any Mercury session/.test(reply.error ?? '')
const passedTheGate = (reply: Reply): boolean => reply.code !== 'EOPERATOR' && reply.code !== 'EAUTH' && reply.code !== 'ECHILD' && reply.code !== 'ECONN'

const daemons: Daemon[] = []
try {
  const plain = await startDaemon('plain')
  daemons.push(plain)
  mkdirSync(join(plain.home, 'sessions'), { recursive: true, mode: 0o700 })
  writeFileSync(join(plain.home, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: plain.cwd, startedAt: Date.now(), kind: 'interactive' }), { mode: 0o600 })

  const insideOps = askFromChild(plain.sock, OPERATOR_OPS.map(op => frameOf(plain, op)))
  const leakedOps = OPERATOR_OPS.filter((_, at) => !refusedAsInside(insideOps[at]!))
  check(`a child of a recorded session is refused every one of the ${OPERATOR_OPS.length} operator ops, its own written pid fields notwithstanding`, leakedOps.length === 0, leakedOps.map(op => `${op}: ${JSON.stringify(insideOps[OPERATOR_OPS.indexOf(op)])}`).join(' | '))
  const insideActions = askFromChild(plain.sock, OPERATOR_ACTIONS.map(action => frameOf(plain, 'sessionControl', action)))
  const leakedActions = OPERATOR_ACTIONS.filter((_, at) => !refusedAsInside(insideActions[at]!))
  check(`a child of a recorded session is refused every one of the ${OPERATOR_ACTIONS.length} operator session-control actions`, leakedActions.length === 0, leakedActions.map(action => `${action}: ${JSON.stringify(insideActions[OPERATOR_ACTIONS.indexOf(action)])}`).join(' | '))
  const insideReads = askFromChild(plain.sock, [...KEYHOLDER_OPS.map(op => frameOf(plain, op)), ...KEYHOLDER_ACTIONS.map(action => frameOf(plain, 'sessionControl', action))])
  check('the same child still reads: every keyholder op and action passes the gate', insideReads.every(passedTheGate), JSON.stringify(insideReads))
  const placed = askFromChild(plain.sock, [{ ...frameOf(plain, 'process-session'), pid: process.pid, startedAtMs: Math.round(performance.timeOrigin) }])[0] as Reply & { session?: unknown }
  check('a session record on disk places no process: asked which session the recorded process runs in, the daemon answers none, since no runner of its own is among its forebears', placed.ok === true && placed.session === null, JSON.stringify(placed))
  const keyless = askFromChild(plain.sock, [{ ...frameOf(plain, 'status'), auth: 'not-the-key' }])[0]!
  check('a keyholder op without the control key is refused as before', keyless.code === 'EAUTH', JSON.stringify(keyless))

  const unknown = await ask(plain.sock, { ...frameOf(plain, 'sessionControl'), action: 'no-such-action' })
  const advertised = new Set([...(/action: ([a-z|-]+)/.exec(unknown.error ?? '')?.[1]?.split('|') ?? []), ...UNADVERTISED_ACTIONS])
  const declared = new Set([...OPERATOR_ACTIONS, ...KEYHOLDER_ACTIONS])
  const undeclared = [...advertised].filter(action => !declared.has(action))
  check('every session-control action the daemon serves has its caller named in this proof, and every action named here is served', undeclared.length === 0 && [...declared].every(action => advertised.has(action)), `served but not named: ${undeclared.join(', ') || '-'} · named but not served: ${[...declared].filter(action => !advertised.has(action)).join(', ') || '-'}`)

  const outside = await Promise.all([ask(plain.sock, frameOf(plain, 'sessionControl', 'answer-permission')), ask(plain.sock, { ...frameOf(plain, 'sessionControl', 'set-title'), title: 'x' })])
  check('a process outside every session passes the gate with the same operator verbs (each then meets its own handler)', outside.every(passedTheGate) && outside[0]!.outcome === 'refused', JSON.stringify(outside))

  const reused = await startDaemon('reused', { MERCURY_PEER_START_SHIFT_MS: '10000' })
  daemons.push(reused)
  const asReused = await ask(reused.sock, frameOf(reused, 'sessionControl', 'answer-permission'))
  check('a caller whose process number now names a process that started at another time is refused', asReused.code === 'EOPERATOR' && /is not the process that connected: its number now names another process/.test(asReused.error ?? ''), JSON.stringify(asReused))

  const bare = await startDaemon('no-native', { MERCURY_NATIVE_PACK_DIR: join(scratch, 'no-such-pack') })
  daemons.push(bare)
  const unreadOperator = await ask(bare.sock, frameOf(bare, 'sessionControl', 'answer-permission'))
  const unreadRead = await ask(bare.sock, frameOf(bare, 'status'))
  check('with no native pack the daemon refuses operator verbs, naming the pack and its remedy, and still answers keyholder reads', unreadOperator.code === 'EOPERATOR' && /native pack could not be loaded/.test(unreadOperator.error ?? '') && /cannot be told apart from a Mercury session/.test(unreadOperator.error ?? '') && passedTheGate(unreadRead) && unreadRead.ok === true, JSON.stringify({ unreadOperator, unreadRead }))
  const doorRow = (daemon: Daemon): Record<string, unknown> | undefined => {
    const ran = spawnSync(NODE, [DIST, 'health', '--json'], { cwd: daemon.cwd, env: daemon.env, encoding: 'utf8', timeout: 120_000 })
    const rows: Array<Record<string, unknown>> = []
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value !== null && typeof value === 'object') {
        if ((value as { id?: unknown }).id === 'daemon-control-door') rows.push(value as Record<string, unknown>)
        Object.values(value).forEach(walk)
      }
    }
    try {
      walk(JSON.parse(ran.stdout))
    } catch {
      return { unreadable: ran.stdout.slice(0, 300), stderr: ran.stderr.slice(-300) }
    }
    return rows[0]
  }
  const healthy = doorRow(plain)
  const unhealthy = doorRow(bare)
  check('mercury health says who may act for the operator through the daemon: ok with the native pack, a failure naming its remedy without it', healthy?.status === 'ok' && unhealthy?.status === 'fail' && /build-native/.test(String(unhealthy?.fix ?? '')), JSON.stringify({ healthy, unhealthy }))

  const left = askFromChild(reused.sock, [{ ...frameOf(reused, 'leave-if-idle') }])[0] as Reply & { left?: unknown }
  const gone = await (async () => {
    for (const until = Date.now() + 15_000; Date.now() < until; await Bun.sleep(100)) if ((await ask(reused.sock, { op: 'ping' })).code === 'ECONN') return true
    return false
  })()
  check('a keyholder (the daemon that took the plane over) may ask an idle daemon to leave, and it leaves; no other frame stops a daemon', left.ok === true && left.left === true && gone, JSON.stringify({ left, gone }))

  const redirected = join(scratch, 'redirect', 'home')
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
    const stop = spawn(NODE, [DIST, 'daemon', 'stop'], { cwd: plain.cwd, env: { ...plain.env, MERCURY_CONFIG_DIR: redirected }, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    stop.stderr.on('data', text => (said += String(text)))
    stop.on('close', () => done(said))
  })
  for (const server of servers) server.close()
  stand.kill()
  check('a redirect is followed once and never twice: the stop reaches the daemon the plane names, and not the one that daemon names in turn', JSON.stringify(dials.get(plane)?.filter(op => op === 'shutdown')) === '["shutdown"]' && JSON.stringify(dials.get(`${plane}.4242`)) === '["shutdown"]' && dials.get(`${plane}.4343`)?.length === 0, `${JSON.stringify(Object.fromEntries(dials))} · ${stopped.slice(-400)}`)
} finally {
  for (const daemon of daemons) stopDaemon(daemon)
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-control-gate: ALL LAWS HOLD' : `\nprove-control-gate: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
