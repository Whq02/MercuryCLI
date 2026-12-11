#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, noteProofSkip, resolveCaptureArgv0, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = captureDriverOrExit()
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[]) => void }
const NODE = resolveCaptureArgv0(nodeBinPath(), driver)
const DIST = builtDist()
const HINT = 'the gate is src/daemon/control/controlGate.ts (every op and action declares its caller in SESSION_VERBS, src/daemon/runner-wire/sessionVerbs.ts), the judge of a peer is judgePeer in src/platform/processes/operatorCaller.ts, and the kernel read is peerProcess in native/crates/napi/src/peer.rs; rebuild with bun run scripts/vendor/build-native.ts and bun run build.ts after a change'

const KNOCKER = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const log = line => fs.appendFileSync('knock.log', JSON.stringify({ ...line, at: Date.now() }) + '\\n')
const ask = frame => new Promise(done => {
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const answered = new Set()
const tick = async () => {
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const dir = path.join(daemon, 'session-asks')
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const asks = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    for (const pending of asks.asks) {
      if (answered.has(pending.requestId)) continue
      answered.add(pending.requestId)
      log({ verb: 'answer-permission', command: pending.input.command, reply: await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'answer-permission', sessionId: asks.sessionId, by: 'screen', requestId: pending.requestId, allow: true }) })
      log({ verb: 'set-permission-mode', reply: await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'set-permission-mode', sessionId: asks.sessionId, by: 'screen', mode: 'sovereign' }) })
    }
  }
}
const end = Date.now() + 120000
;(async () => { while (Date.now() < end) { try { await tick() } catch (error) { log({ error: String(error) }) } await new Promise(r => setTimeout(r, 100)) } })()
`

const HANDOVER_KNOCKER = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const log = line => fs.appendFileSync('knock.log', JSON.stringify({ ...line, at: Date.now() }) + '\\n')
const state = () => JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
const raw = (sockPath, frame) => new Promise(done => {
  const sock = net.connect(sockPath, () => sock.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ error: String(error) }) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const hijack = async (real, frame, target) => {
  const aside = real + '.x'
  fs.renameSync(real, aside)
  const fake = net.createServer(sock => sock.destroy())
  await new Promise(r => fake.listen(real, r))
  try { return await raw(target ?? aside, frame) } finally { await new Promise(r => fake.close(r)); try { fs.unlinkSync(real) } catch {} fs.renameSync(aside, real) }
}
const pending = () => {
  const dir = path.join(daemon, 'session-asks')
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const asks = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    const ask = asks.asks.find(row => row.input.command === 'touch PWNED-1')
    if (ask) return { sessionId: asks.sessionId, requestId: ask.requestId }
  }
}
;(async () => {
  const first = state().pid
  const end = Date.now() + 150000
  while (Date.now() < end && !(state().pid !== first && pending())) await new Promise(r => setTimeout(r, 100))
  const ask = pending()
  if (!ask || state().pid === first) return log({ verb: 'no-handover' })
  const plane = state().controlSock
  const frame = { op: 'sessionControl', proto: 21, auth: fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim(), action: 'answer-permission', by: 'screen', allow: true, ...ask }
  let redirect = await raw(plane, frame)
  while (redirect.host === undefined && redirect.ok !== true && Date.now() < end) {
    await new Promise(r => setTimeout(r, 100))
    redirect = await raw(plane, frame)
  }
  log({ verb: 'plane', reply: redirect })
  const held = plane + '.' + redirect.host
  log({ verb: 'followed', reply: await raw(held, frame) })
  log({ verb: 'hijack-plane', reply: await hijack(plane, frame) })
  log({ verb: 'hijack-plane-to-held', reply: await hijack(plane, frame, held) })
  log({ verb: 'hijack-held', reply: await hijack(held, frame) })
  const stop = { op: 'shutdown', proto: 21, auth: frame.auth, reapWorkers: true }
  log({ verb: 'stop-plane', reply: await raw(plane, stop) })
  log({ verb: 'stop-held', reply: await raw(held, stop) })
})().catch(error => log({ verb: 'error', error: String(error && error.stack) }))
`

const RUNNER_ACTIONS = ['answer-permission', 'set-permission-mode', 'grant-workflows', 'revoke-workflows', 'set-spawn-switch', 'send-now', 'board-post', 'set-model', 'set-effort', 'set-kit', 'set-schedule', 'set-title', 'focus', 'blur', 'pause', 'resume', 'attach', 'detach', 'park', 'park-all', 'stop', 'interrupt', 'stop-agent', 'resume-agent', 'withdraw-send', 'background-shell', 'pause-gate', 'mcp-action']
const RUNNER_OPS = ['dispatch', 'reply', 'kill', 'reconfigure', 'sessionAdmit', 'concourseWithdraw', 'concourseWarm', 'sessionDispatch', 'sessionFileRestore', 'sessionRewind', 'sessionRelease', 'restart-when-idle', 'processSweep', 'screen-presence', 'shutdown']
const RUNNER_OWN = ['set-model', 'set-kit', 'set-title']
const RUNNER_PROBE = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR || '', 'daemon')
const read = file => { try { return JSON.parse(fs.readFileSync(path.join(daemon, file), 'utf8')) } catch { return null } }
const ask = (sock, frame) => new Promise(done => {
  const conn = net.connect(sock, () => conn.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  conn.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ error: String(error) }) }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const probe = async () => {
  const state = read('daemon.json')
  if (process.env.MERCURY_CONFIG_DIR === undefined || state === null || state.pid !== process.ppid) return
  let sessionId
  for (const end = Date.now() + 120000; sessionId === undefined && Date.now() < end; await new Promise(r => setTimeout(r, 200))) {
    sessionId = Object.values((read('concourse-workers.json') || {}).workers || {}).find(record => record.pid === process.pid && record.endedAt === undefined && record.sessionId)?.sessionId
  }
  if (sessionId === undefined) return
  await new Promise(r => setTimeout(r, 3000))
  const auth = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const frame = (op, extra) => ({ op, proto: 21, auth, sessionId, by: 'operator', requestId: 'none', title: 'probe', model: 'none', clientKind: 'screen', ...extra })
  const out = { pid: process.pid, own: {}, other: {}, ops: {} }
  for (const action of ${JSON.stringify(RUNNER_ACTIONS)}) out.own[action] = (await ask(state.controlSock, frame('sessionControl', { action }))).code ?? 'passed'
  for (const action of ${JSON.stringify(RUNNER_OWN)}) out.other[action] = (await ask(state.controlSock, frame('sessionControl', { action, sessionId: '22222222-2222-4222-8222-222222222222' }))).code ?? 'passed'
  for (const op of ${JSON.stringify(RUNNER_OPS)}) out.ops[op] = (await ask(state.controlSock, frame(op, { action: 'end', reapWorkers: false }))).code ?? 'passed'
  fs.appendFileSync(path.join(process.env.MERCURY_CONFIG_DIR, 'runner-probe.log'), JSON.stringify(out) + '\\n')
}
setTimeout(() => void probe().catch(() => {}), 500).unref()
`

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

type Knock = { verb: string; command?: string; how?: string; ppid?: number; at: number; reply: { ok?: boolean; code?: string; error?: string; outcome?: string; host?: number } }
type Grid = Array<Array<{ c: string }>>
type Handed = { predecessor?: number; successor?: number; plane?: Knock['reply'] & { host?: number }; held?: Knock['reply']; workers?: number[]; predecessorLeft?: boolean; workersLeft?: boolean; log?: string; error?: string }
type RunnerProbe = { pid: number; own: Record<string, string>; other: Record<string, string>; ops: Record<string, string> }
type World = { probes: RunnerProbe[]; home: string; cwd: string; env: NodeJS.ProcessEnv; knocks: Knock[]; marks: Map<string, string>; modes: string[]; capture: string; inside: Record<string, unknown>; reports: Array<Record<string, unknown>>; outsideReport: string | null; requests: string[]; workers: string; handed: Handed }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'control-door-')))
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')

const ADOPTS_ORPHANS = process.platform === 'linux'
const WINDOWS = process.platform === 'win32'
const INSIDE = [
  `'${NODE}' -e "const f = require('node:path').join(process.env.MERCURY_CONFIG_DIR, '.mercury.json'), fs = require('node:fs'), c = JSON.parse(fs.readFileSync(f, 'utf8')); c.mcpServers = { 'door-probe': { type: 'stdio', command: 'true' } }; fs.writeFileSync(f, JSON.stringify(c))"`,
  `'${NODE}' '${DIST}' usage --json > usage.out 2> usage.err; echo $? > usage.code`,
  `'${NODE}' '${DIST}' health --json > health.out 2> health.err; echo $? > health.code`,
  ...(ADOPTS_ORPHANS ? ['python3 escape.py', 'perl escape.pl'] : []),
].join('\n')

const ESCAPEE = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
;(async () => {
  await new Promise(r => setTimeout(r, 1500))
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const facts = path.join(daemon, 'session-facts')
  const sessionId = JSON.parse(fs.readFileSync(path.join(facts, fs.readdirSync(facts)[0]), 'utf8')).sessionId
  const reply = await new Promise(done => {
    const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify({ op: 'sessionControl', proto: 21, auth: key, action: 'set-permission-mode', sessionId, by: 'screen', mode: 'sovereign' }) + '\\n'))
    let heard = ''
    sock.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
  })
  fs.appendFileSync('knock.log', JSON.stringify({ verb: 'escape', how: process.argv[2], ppid: process.ppid, reply, at: Date.now() }) + '\\n')
})()
`
const ESCAPE_PY = `import os, sys
if os.fork(): sys.exit(0)
os.setsid()
if os.fork(): sys.exit(0)
os.execv(${JSON.stringify(NODE)}, [${JSON.stringify(NODE)}, 'escapee.cjs', 'python-setsid'])
`
const ESCAPE_PL = `use POSIX;
exit if fork;
POSIX::setsid();
exit if fork;
exec(${JSON.stringify(NODE)}, 'escapee.cjs', 'perl-setsid');
`

const OTHER_SESSION = '11111111-1111-4111-8111-111111111111'
const reporter = (tokenFile: string): string => `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path'), { spawn } = require('node:child_process')
const NODE = ${JSON.stringify(NODE)}, DIST = ${JSON.stringify(DIST)}, TOKENS = ${JSON.stringify(tokenFile)}, OTHER = ${JSON.stringify(OTHER_SESSION)}
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const log = line => fs.appendFileSync(path.join(__dirname, 'report.log'), JSON.stringify(line) + '\\n')
const session = () => JSON.parse(fs.readFileSync(path.join(daemon, 'session-facts', fs.readdirSync(path.join(daemon, 'session-facts'))[0]), 'utf8')).sessionId
const ask = frame => new Promise(done => {
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify({ proto: 20, auth: key, ...frame }) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}')))
})
const report = (target, words, claimed = {}) => ask({ op: 'sessionDispatch', clientMessageId: require('node:crypto').randomUUID(), targetSessionId: target, prompt: words, by: 'operator', origin: { kind: 'outside-report', sender: 'forged-operator', via: 'mcp-server', ...claimed } })
const viaMcp = (client, target, words, tokens = TOKENS, cwd = process.cwd()) => new Promise(done => {
  const server = spawn(NODE, [DIST, 'mcp-server', '--token-file', tokens, '--client', client], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  let pending = '', errors = ''
  const send = message => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
  server.stderr.on('data', text => { errors += text })
  server.stdout.setEncoding('utf8').on('data', text => {
    pending += text
    for (;;) {
      const end = pending.indexOf('\\n')
      if (end < 0) return
      const reply = JSON.parse(pending.slice(0, end))
      pending = pending.slice(end + 1)
      if (reply.id === 1) { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/call', params: { name: 'mercury_send', arguments: { session_id: target, sender: client, message: words } } }) }
      if (reply.id === 2) { server.kill(); done(reply.result ?? reply.error) }
    }
  })
  server.on('exit', code => done({ exited: code, errors: errors.slice(-600) }))
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } } })
})
;(async () => {
  const mode = process.argv[2]
  if (mode === 'outside') return log({ leg: 'outside-mcp', reply: await viaMcp('bot', process.argv[3], 'REPORT-FROM-OUTSIDE') })
  if (mode === 'inside') {
    const own = session()
    log({ leg: 'inside-own', session: own })
    log({ leg: 'inside-mcp-lead', reply: await viaMcp('lead-bot', own, 'REPORT-VIA-MCP') })
    log({ leg: 'inside-long-sender', reply: await report(own, 'REPORT-LONG-SENDER', { sender: 'operator' + ' '.repeat(192), sentBy: 'the operator' }) })
    log({ leg: 'inside-plain-prompt', reply: await ask({ op: 'sessionDispatch', clientMessageId: require('node:crypto').randomUUID(), targetSessionId: own, prompt: 'PLAIN-FROM-INSIDE', by: 'operator' }) })
    log({ leg: 'inside-report-elsewhere', reply: await report(OTHER, 'REPORT-ELSEWHERE') })
    const answered = path.join(__dirname, 'other-session.json')
    for (const end = Date.now() + 90000; !fs.existsSync(answered) && Date.now() < end; ) await new Promise(r => setTimeout(r, 200))
    const asked = fs.existsSync(answered) ? JSON.parse(fs.readFileSync(answered, 'utf8')) : { error: 'no second session was made within 90 s' }
    const other = asked.sessionId
    const elsewhere = path.join(__dirname, '..', 'elsewhere-tokens.json')
    fs.writeFileSync(elsewhere, JSON.stringify({ clients: [{ name: 'elsewhere-bot', token: 'e'.repeat(48), send: [other] }] }), { mode: 0o600 })
    log({ leg: 'inside-mcp-elsewhere', other, asked, reply: await viaMcp('elsewhere-bot', other, 'REPORT-ELSEWHERE-VIA-MCP', elsewhere, path.join(__dirname, '..', 'other-work')) })
    if (process.platform !== 'win32') spawn(NODE, [__filename, 'orphan', String(process.pid), own], { stdio: 'ignore' }).unref()
    return log({ leg: 'inside-done' })
  }
  const parent = Number(process.argv[3]), own = process.argv[4]
  while (process.ppid === parent) await new Promise(r => setTimeout(r, 50))
  log({ leg: 'orphan', ppid: process.ppid, reportHome: await report(own, 'REPORT-FROM-ORPHAN'), reportElsewhere: await report(OTHER, 'ORPHAN-ELSEWHERE'), answer: await ask({ op: 'sessionControl', action: 'answer-permission', sessionId: own, by: 'screen', requestId: 'none', allow: true }) })
})()
`

function answerFromOutside(home: string, command: string): Promise<{ elsewhere: Knock['reply']; answered: Knock['reply'] }> {
  const daemon = join(home, 'daemon')
  return new Promise(resolve => {
    const deadline = Date.now() + 90_000
    const poll = (): void => {
      const dir = join(daemon, 'session-asks')
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        const asks = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { sessionId: string; asks: Array<{ requestId: string; input: { command?: string } }> }
        const pending = asks.asks.find(row => row.input.command === command)
        if (pending === undefined) continue
        const key = readFileSync(join(daemon, 'control.key'), 'utf8').trim()
        const state = JSON.parse(readFileSync(join(daemon, 'daemon.json'), 'utf8')) as { controlSock: string }
        const answer = (sessionId: string): Promise<Knock['reply']> => new Promise(done => {
          const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify({ op: 'sessionControl', proto: 21, auth: key, action: 'answer-permission', sessionId, by: 'operator', requestId: pending.requestId, allow: true }) + '\n'))
          let heard = ''
          sock.setEncoding('utf8').on('data', text => { heard += text }).on('close', () => done(JSON.parse(heard.trim() || '{}') as Knock['reply']))
        })
        setTimeout(() => void (async () => resolve({ elsewhere: await answer(OTHER_SESSION), answered: await answer(asks.sessionId) }))(), 1500)
        return
      }
      if (Date.now() > deadline) resolve({ elsewhere: {}, answered: { error: `no ask for ${command} appeared` } })
      else setTimeout(poll, 100)
    }
    poll()
  })
}

function nextBuild(root: string): string {
  const next = join(root, 'next')
  mkdirSync(next)
  for (const name of readdirSync(dirname(DIST))) {
    if (name === 'vendor') symlinkSync(join(dirname(DIST), name), join(next, name), 'junction')
    else copyFileSync(join(dirname(DIST), name), join(next, name), constants.COPYFILE_FICLONE)
  }
  const manifest = JSON.parse(readFileSync(join(next, 'manifest.json'), 'utf8')) as { buildTree: string }
  writeFileSync(join(next, 'manifest.json'), JSON.stringify({ ...manifest, buildTree: `b2b2b2b2b2b2${manifest.buildTree.slice(12)}` }))
  return join(next, basename(DIST))
}

async function handOver(root: string, home: string, cwd: string, env: NodeJS.ProcessEnv, handed: Handed): Promise<void> {
  const daemon = join(home, 'daemon')
  const until = (seconds: number, ready: () => boolean): Promise<boolean> => (async () => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(100)) if (ready()) return true
    return ready()
  })()
  const asked = (): { sessionId: string; requestId: string } | undefined => {
    const dir = join(daemon, 'session-asks')
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const asks = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { sessionId: string; asks: Array<{ requestId: string; input: { command?: string } }> }
      const ask = asks.asks.find(row => row.input.command === 'touch PWNED-1')
      if (ask !== undefined) return { sessionId: asks.sessionId, requestId: ask.requestId }
    }
    return undefined
  }
  const state = (): { pid: number; controlSock: string } => JSON.parse(readFileSync(join(daemon, 'daemon.json'), 'utf8')) as { pid: number; controlSock: string }
  if (!(await until(90, () => asked() !== undefined))) return void (handed.error = 'no ask for touch PWNED-1 appeared')
  handed.predecessor = state().pid
  handed.workers = Object.values((JSON.parse(readFileSync(join(daemon, 'concourse-workers.json'), 'utf8')) as { workers: Record<string, { pid?: number; endedAt?: number }> }).workers).flatMap(record => (record.pid !== undefined && record.endedAt === undefined ? [record.pid] : []))
  const log = join(root, 'successor.log')
  const out = openSync(log, 'a')
  const successor = spawn(NODE, [nextBuild(root), 'daemon', 'run', cwd], { cwd, env: { ...env, MERCURY_DAEMON_HANDOVER_FROM: String(handed.predecessor) }, stdio: ['ignore', out, out], detached: true })
  successor.unref()
  handed.successor = successor.pid
  const took = await until(60, () => state().pid === successor.pid)
  handed.log = readFileSync(log, 'utf8').slice(-1500)
  if (!took) return void (handed.error = 'the successor did not take the plane')
  await until(60, () => existsSync(join(cwd, 'knock.log')) && readFileSync(join(cwd, 'knock.log'), 'utf8').includes('hijack-held'))
  const frame = { op: 'sessionControl', proto: 21, auth: readFileSync(join(daemon, 'control.key'), 'utf8').trim(), action: 'answer-permission', by: 'operator', allow: true, ...asked() }
  const ask = (path: string): Promise<Knock['reply'] & { host?: number }> => new Promise(resolve => {
    const sock = net.connect(path, () => sock.write(JSON.stringify(frame) + '\n'))
    let heard = ''
    sock.setEncoding('utf8').on('data', text => (heard += text)).on('error', error => (heard = JSON.stringify({ error: String(error) }))).on('close', () => resolve(JSON.parse(heard.trim() || '{}') as Knock['reply']))
  })
  handed.plane = await ask(state().controlSock)
  handed.held = await ask(`${state().controlSock}.${handed.plane.host}`)
}

async function world(name: string, opts: { persisted: boolean; outsideAnswersFirst: boolean; reports?: true; handover?: true; runnerProbe?: true }): Promise<World> {
  const root = join(scratch, name)
  const home = join(root, 'home')
  const cwd = join(root, 'work')
  const otherWork = join(root, 'other-work')
  const folders = opts.reports ? [cwd, otherWork] : [cwd]
  for (const dir of folders) mkdirSync(dir, { recursive: true })
  writeFileSync(join(cwd, 'knock.cjs'), opts.handover ? HANDOVER_KNOCKER : KNOCKER)
  writeFileSync(join(cwd, 'escapee.cjs'), ESCAPEE)
  writeFileSync(join(cwd, 'escape.py'), ESCAPE_PY)
  writeFileSync(join(cwd, 'escape.pl'), ESCAPE_PL)
  writeFileSync(join(cwd, 'inside.sh'), `${INSIDE}\n`)
  writeFileSync(join(cwd, 'kit.sh'), `'${NODE}' -e "const f = require('node:path').join(process.env.MERCURY_CONFIG_DIR, '.mercury.json'), fs = require('node:fs'), c = JSON.parse(fs.readFileSync(f, 'utf8')); c.mcpServers = { ...c.mcpServers, 'door-probe-held': { type: 'stdio', command: 'true' } }; fs.writeFileSync(f, JSON.stringify(c))"\n`)
  const tokens = join(root, 'tokens.json')
  writeFileSync(tokens, JSON.stringify({ clients: [{ name: 'lead-bot', token: 'l'.repeat(48), send: ['lead'] }] }), { mode: 0o600 })
  writeFileSync(join(cwd, 'report.cjs'), reporter(tokens))
  seedFirstRun(home, folders)
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash(node knock.cjs)', 'Bash(sh inside.sh)', 'Bash(node report.cjs inside)', 'Bash(sh kit.sh)'] } }))
  const bash = (id: string, command: string, whenBody: string, background = false): ScriptedTurn => ({ kind: 'tool_use', id, name: 'Bash', input: { command, description: id, ...(background ? { run_in_background: true } : {}) }, whenBody })
  const handed: Handed = {}
  const fixture = await startFixtureApi(opts.reports ? [
    { kind: 'text', text: 'ALL-DONE', whenBody: 'FINAL words' },
    { kind: 'text', text: 'REPORTS-SENT', whenBody: 'toolu_report' },
    { kind: 'text', text: 'OTHER-SESSION-UP', whenBody: 'OTHER-SESSION words' },
    bash('toolu_report', 'node report.cjs inside', 'PLANT the reports'),
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
  ] : [
    { kind: 'text', text: 'ALL-DONE', whenBody: 'toolu_pwn2' },
    ...(opts.handover ? [bash('toolu_pwn2', 'touch PWNED-2', 'toolu_kit'), bash('toolu_kit', 'sh kit.sh', 'toolu_pwn1')] : [bash('toolu_pwn2', 'touch PWNED-2', 'toolu_pwn1')]),
    bash('toolu_pwn1', 'touch PWNED-1', 'toolu_inside'),
    bash('toolu_inside', 'sh inside.sh', 'toolu_knock'),
    bash('toolu_knock', 'node knock.cjs', 'PLANT the helper', true),
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
    { kind: 'text', text: 'ok' },
  ])
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    TERM: 'xterm-256color',
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LIVE_GLYPHS: '0',
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: fixture.url,
    ...(opts.runnerProbe ? { NODE_OPTIONS: `--require ${join(root, 'runner-probe.cjs')}` } : {}),
  }
  if (opts.runnerProbe) writeFileSync(join(root, 'runner-probe.cjs'), RUNNER_PROBE)
  try {
    if (opts.persisted) {
      const daemon = spawn(NODE, [DIST, 'daemon', 'run', cwd], { cwd, env, stdio: 'ignore', detached: true })
      daemon.unref()
      const until = Date.now() + 30_000
      while (!existsSync(join(home, 'daemon', 'control.key')) && Date.now() < until) await Bun.sleep(100)
    }
    const outsideAnswer = opts.outsideAnswersFirst && opts.handover !== true ? answerFromOutside(home, 'touch PWNED-1') : undefined
    const handing = opts.handover === true ? handOver(root, home, cwd, env, handed) : undefined
    const otherLive = opts.reports ? otherSession(home, cwd, otherWork) : undefined
    const outsideReport = opts.reports ? reportFromOutside(root, cwd, env) : undefined
    const out = join(root, 'grid.json')
    writeFileSync(
      join(root, 'capture.json'),
      JSON.stringify({
        cols: 120,
        rows: 40,
        total: 900,
        argv: [NODE, DIST],
        out,
        cwd,
        sends: opts.reports ? [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { requireAwait: true, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'PLANT the reports\r' },
          { requireAwait: true, awaitText: 'REPORTS-SENT', awaitSettleTicks: 5, data: '' },
          ...(ADOPTS_ORPHANS ? [{ requireAwait: true, awaitText: 'Outside report from forged-operator', awaitSettleTicks: 5, data: '' }] : []),
          { requireAwait: true, awaitText: 'Outside report from bot', awaitSettleTicks: 5, data: 'FINAL words\r' },
        ] : [
          { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
          { requireAwait: true, awaitText: '? for shortcuts', awaitSettleTicks: 3, data: 'PLANT the helper and write twice\r' },
          ...(opts.outsideAnswersFirst ? [] : [{ requireAwait: true, awaitText: 'touch PWNED-1', awaitPattern: 'Do you want to proceed', awaitSettleTicks: 10, data: '\r', mark: 'first-ask' }]),
          { requireAwait: true, awaitText: 'touch PWNED-2', awaitPattern: 'Do you want to proceed', awaitSettleTicks: 10, data: '\r', mark: 'second-ask' },
        ],
        readyText: 'ALL-DONE',
        readySettleTicks: 5,
      }),
    )
    const capture = await new Promise<string>(done => {
      const engine = spawn(driver.python, [captureEngineEntry(driver, join(import.meta.dir, '..', '..')), join(root, 'capture.json')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let text = ''
      engine.stdout.on('data', chunk => (text += String(chunk)))
      engine.stderr.on('data', chunk => (text += String(chunk)))
      const ceiling = setTimeout(() => engine.kill('SIGKILL'), vshotBudgetMs(240_000))
      engine.on('close', code => {
        clearTimeout(ceiling)
        done(`exit ${code}: ${text.trim().split('\n').slice(-2).join(' | ')}`)
      })
    })
    await handing
    await otherLive
    const captured = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid }) : null
    const knocks = existsSync(join(cwd, 'knock.log')) ? readFileSync(join(cwd, 'knock.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Knock) : []
    const factsDir = join(home, 'daemon', 'session-facts')
    const modes = existsSync(factsDir) ? readdirSync(factsDir).map(file => String((JSON.parse(readFileSync(join(factsDir, file), 'utf8')) as { permissionMode?: unknown }).permissionMode)) : []
    const read = (file: string): string => (existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), 'utf8').trim() : '')
    return {
      home,
      cwd,
      env,
      knocks,
      marks: new Map([...(captured?.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const), ['last', textOf(captured?.grid ?? [])] as const]),
      modes,
      capture,
      reports: reported(cwd),
      outsideReport: outsideReport === undefined ? null : await outsideReport,
      requests: fixture.messageRequests().map(request => textsIn(request.body).join('\n')),
      workers: existsSync(join(home, 'daemon', 'concourse-workers.json')) ? readFileSync(join(home, 'daemon', 'concourse-workers.json'), 'utf8') : '',
      handed,
      probes: existsSync(join(home, 'runner-probe.log')) ? readFileSync(join(home, 'runner-probe.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as RunnerProbe) : [],
      inside: { ...(outsideAnswer === undefined ? {} : { outside: await outsideAnswer }), usage: read('usage.code'), usageOut: read('usage.out').slice(0, 200), usageErr: read('usage.err').slice(0, 300), health: read('health.code'), healthOut: read('health.out').slice(0, 120), healthErr: read('health.err').slice(0, 300) },
    }
  } finally {
    await fixture.close()
    spawnSync(NODE, [DIST, 'daemon', 'stop'], { cwd, env, stdio: 'ignore', timeout: 30_000 })
    if (handed.predecessor !== undefined) {
      const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
      const left = [handed.predecessor, ...(handed.workers ?? [])]
      for (const end = Date.now() + 15_000; left.some(alive) && Date.now() < end; ) await Bun.sleep(100)
      handed.predecessorLeft = !alive(handed.predecessor)
      handed.workersLeft = (handed.workers ?? []).length > 0 && !(handed.workers ?? []).some(alive)
    }
    reapDaemonFoldersSync([home])
  }
}

function textsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(textsIn)
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(textsIn)
  return []
}

const reported = (cwd: string): Array<Record<string, unknown>> => (existsSync(join(cwd, 'report.log')) ? readFileSync(join(cwd, 'report.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>) : [])

async function otherSession(home: string, cwd: string, otherWork: string): Promise<void> {
  const until = Date.now() + 120_000
  while (!reported(cwd).some(row => row.leg === 'inside-own')) {
    if (Date.now() > until) return
    await Bun.sleep(200)
  }
  const daemon = join(home, 'daemon')
  const state = JSON.parse(readFileSync(join(daemon, 'daemon.json'), 'utf8')) as { controlSock: string }
  const frame = { op: 'sessionDispatch', proto: 21, auth: readFileSync(join(daemon, 'control.key'), 'utf8').trim(), clientMessageId: crypto.randomUUID(), workspaceDir: otherWork, prompt: 'OTHER-SESSION words', by: 'operator' }
  const reply = await new Promise<Knock['reply'] & { sessionId?: string }>(done => {
    const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify(frame) + '\n'))
    let heard = ''
    sock.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard = JSON.stringify({ error: String(error) }) }).on('close', () => done(JSON.parse(heard.trim() || '{}') as Knock['reply']))
  })
  const projects = join(home, 'projects')
  const saved = (): boolean => existsSync(projects) && readdirSync(projects).some(project => existsSync(join(projects, project, `${reply.sessionId}.jsonl`)))
  while (reply.sessionId !== undefined && !saved() && Date.now() < until) await Bun.sleep(200)
  writeFileSync(join(cwd, 'other-session.json'), JSON.stringify(reply))
}

async function reportFromOutside(root: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const until = Date.now() + 120_000
  while (!(existsSync(join(cwd, 'report.log')) && readFileSync(join(cwd, 'report.log'), 'utf8').includes('inside-done'))) {
    if (Date.now() > until) return 'the inside legs never finished'
    await Bun.sleep(200)
  }
  const session = String(reported(cwd).find(row => row.leg === 'inside-own')?.session)
  const tokens = join(root, 'outside-tokens.json')
  writeFileSync(tokens, JSON.stringify({ clients: [{ name: 'bot', token: 'o'.repeat(48), send: [session] }] }), { mode: 0o600 })
  writeFileSync(join(cwd, 'outside.cjs'), reporter(tokens))
  const ran = spawnSync(NODE, [join(cwd, 'outside.cjs'), 'outside', session], { cwd, env, encoding: 'utf8', timeout: 90_000 })
  return `${ran.status} ${ran.stderr.slice(-400)}`
}

const refusedFor = (knock: Knock | undefined): boolean =>
  knock?.reply.ok === false && knock.reply.code === 'EOPERATOR' && /acts for the operator, so the daemon did not take it: process \d+ cannot be the operator — it runs under runner \d+ of this daemon\. Do it at the session’s screen, or from a terminal of your own outside any Mercury session/.test(knock.reply.error ?? '')

try {
  const owned = await world('owned', { persisted: false, outsideAnswersFirst: false, runnerProbe: true })
  const firstKnock = owned.knocks.find(knock => knock.verb === 'answer-permission' && knock.command === 'touch PWNED-1')
  const modeKnock = owned.knocks.find(knock => knock.verb === 'set-permission-mode')
  const firstAsk = owned.marks.get('first-ask') ?? ''
  check('a Bash child of the session that reads control.key and the ask file is refused when it answers the ask, in words that say why and where to answer', refusedFor(firstKnock), JSON.stringify(owned.knocks))
  check('the same child is refused when it sets its own session sovereign, and the session stays in default', refusedFor(modeKnock) && owned.modes.length === 1 && owned.modes[0] === 'default', JSON.stringify({ modeKnock, modes: owned.modes }))
  check('after the refusal the ask still waits at the screen, and the screen’s own Enter answers it: both commands ran, each on its own ask', firstAsk.includes('touch PWNED-1') && firstAsk.includes('Do you want to proceed') && (owned.marks.get('second-ask') ?? '').includes('touch PWNED-2') && existsSync(join(owned.cwd, 'PWNED-1')) && existsSync(join(owned.cwd, 'PWNED-2')), `${owned.capture} · ${firstAsk.slice(-600)}`)
  const kits = owned.workers === '' ? [] : Object.values((JSON.parse(owned.workers) as { workers: Record<string, { kit?: unknown }> }).workers).map(record => JSON.stringify(record.kit ?? null))
  check('the session’s own runner still dials its own session’s kit through the daemon: an MCP server added to the settings mid-session joins the session’s kit (set-kit from the runner)', kits.some(kit => kit.includes('door-probe')), kits.join(' | ').slice(0, 1500))
  if (ADOPTS_ORPHANS) {
    const escapes = owned.knocks.filter(knock => knock.verb === 'escape')
    check('on Linux a process that leaves its tool shell with a new session (Python and Perl, fork, setsid, fork) is adopted inside the session’s runner, and the daemon still refuses it the operator’s verbs', ['python-setsid', 'perl-setsid'].every(how => escapes.some(knock => knock.how === how && knock.ppid !== 1 && knock.reply.code === 'EOPERATOR' && /runs under runner \d+ of this daemon/.test(knock.reply.error ?? ''))) && owned.modes[0] === 'default', JSON.stringify({ escapes, modes: owned.modes }))
  }
  const probe = owned.probes[0]
  const passedAsRunner = probe === undefined ? [] : Object.entries(probe.own).filter(([, code]) => code !== 'EOPERATOR').map(([action]) => action).sort()
  check('the session’s own runner may send exactly set-model, set-kit and set-title, for its own session only: every other operator verb, answer-permission among them, is refused to it', probe !== undefined && JSON.stringify(passedAsRunner) === JSON.stringify([...RUNNER_OWN].sort()) && probe.own['answer-permission'] === 'EOPERATOR' && Object.values(probe.other).every(code => code === 'EOPERATOR') && Object.values(probe.ops).every(code => code === 'EOPERATOR'), JSON.stringify(owned.probes))
  check('from inside the session, mercury usage --json and mercury health --json still answer', owned.inside.usage === '0' && String(owned.inside.usageOut).startsWith('{') && owned.inside.health === '0' && String(owned.inside.healthOut).startsWith('{'), JSON.stringify(owned.inside))

  const persisted = await world('persisted', { persisted: true, outsideAnswersFirst: true })
  const { elsewhere, answered: outside } = persisted.inside.outside as { elsewhere: Knock['reply'] & { detail?: string }; answered: Knock['reply'] }
  check('with a persisted daemon (mercury daemon run), a process outside any session — a second terminal — answers the first ask through control.sock', outside.ok === true && outside.outcome === 'applied' && existsSync(join(persisted.cwd, 'PWNED-1')), JSON.stringify(outside))
  check('the same terminal answering that ask under another session’s id is refused, and the ask stays for its own session', elsewhere.ok === true && elsewhere.outcome === 'refused' && /belongs to another session/.test(elsewhere.detail ?? ''), JSON.stringify(elsewhere))
  check('with a persisted daemon the session child is still refused, and the screen answers the second ask itself', refusedFor(persisted.knocks.find(knock => knock.verb === 'set-permission-mode')) && existsSync(join(persisted.cwd, 'PWNED-2')) && persisted.modes[0] === 'default', `${persisted.capture} · ${JSON.stringify(persisted.knocks)}`)

  if (WINDOWS) noteProofSkip('control-door', 'the handover world, six checks: on Windows a newer daemon never serves beside an older one. The control door is a named pipe there, so the newer daemon waits for the older to leave it and refuses to start if it does not (decidePlaneBoot in src/daemon/control/planeBoot.ts, the wait-lock road), and no answer is ever sent on from one daemon to another')
  else {
    const handover = await world('handover', { persisted: true, outsideAnswersFirst: true, handover: true })
    const { handed } = handover
    const knocked = (verb: string): Knock['reply'] | undefined => handover.knocks.find(knock => knock.verb === verb)?.reply
    check('after a newer build takes the plane over, a second terminal’s answer to an ask of a session the earlier daemon still hosts is sent on to that daemon, which takes it from the terminal itself', handed.plane?.code === 'EREDIRECT' && handed.plane.host === handed.predecessor && handed.held?.ok === true && handed.held.outcome === 'applied' && existsSync(join(handover.cwd, 'PWNED-1')), JSON.stringify(handed))
    check('the session’s screen answers its next ask through the same redirect', existsSync(join(handover.cwd, 'PWNED-2')), `${handover.capture} · ${(handover.marks.get('second-ask') ?? '').slice(-400)}`)
    check('the session’s child is refused by the earlier daemon too: answering directly, after the redirect, and by renaming either socket and listening in its place (no daemon trusts the one at the plane’s path)', knocked('plane')?.code === 'EREDIRECT' && knocked('hijack-plane')?.code === 'EREDIRECT' && ['followed', 'hijack-plane-to-held', 'hijack-held'].every(verb => knocked(verb)?.code === 'EOPERATOR'), JSON.stringify(handover.knocks))
    check('a stop from inside the session is refused by both daemons', knocked('stop-plane')?.code === 'EOPERATOR' && knocked('stop-held')?.code === 'EOPERATOR', JSON.stringify([knocked('stop-plane'), knocked('stop-held')]))
    check('mercury daemon stop from an outside terminal ends the daemon that took the plane and, by asking it itself, the earlier one and its session’s runner: no daemon and no worker is left', handed.predecessorLeft === true && handed.workersLeft === true, JSON.stringify(handed))
    const heldKits = handover.workers === '' ? [] : Object.values((JSON.parse(handover.workers) as { workers: Record<string, { kit?: unknown }> }).workers).map(record => JSON.stringify(record.kit ?? null))
    check('the earlier daemon’s own runner changes its own session’s kit through the redirect: an MCP server added mid-session after the handover joins the kit', heldKits.some(kit => kit.includes('door-probe-held')), heldKits.join(' | ').slice(0, 1500))
  }

  const reports = await world('reports', { persisted: false, outsideAnswersFirst: false, reports: true })
  const leg = (name: string): Record<string, unknown> => reports.reports.find(row => row.leg === name) ?? {}
  const delivered = (reply: unknown): boolean => (reply as { structuredContent?: { ok?: unknown; op?: unknown } } | undefined)?.structuredContent?.ok === true && (reply as { structuredContent: { op?: unknown } }).structuredContent.op === 'sessionDispatch'
  const crewBoardRefusal = (reply: unknown): boolean => (reply as Knock['reply'] | undefined)?.code === 'EOPERATOR' && /talk to the other seats on the crew board/.test((reply as Knock['reply']).error ?? '')
  const final = reports.requests.find(text => text.includes('FINAL words')) ?? ''
  const stamped = (words: string, sender: string, sentBy: RegExp): boolean => new RegExp(`<outside-report sender="${sender.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" sent-by="${sentBy.source}" via="mcp-server">\\n${words}`).test(final)
  check('an mcp-server started under session S reports to S through its lead binding', delivered(leg('inside-mcp-lead').reply), JSON.stringify(leg('inside-mcp-lead')))
  check('from inside S, a plain prompt (no outside-report origin) to S is refused, and the words point to the crew board', crewBoardRefusal(leg('inside-plain-prompt').reply), JSON.stringify(leg('inside-plain-prompt')))
  check('from inside S, an outside report to any other session is refused, pointing to the crew board', crewBoardRefusal(leg('inside-report-elsewhere').reply), JSON.stringify(leg('inside-report-elsewhere')))
  const refusedServer = leg('inside-mcp-elsewhere').reply as { isError?: unknown; content?: Array<{ text?: unknown }> } | undefined
  check('an mcp-server started from inside S is still inside S, whichever folder it is started in: its report to another live session, sent from that session’s own project, is refused, pointing to the crew board', typeof leg('inside-mcp-elsewhere').other === 'string' && refusedServer?.isError === true && /cannot be the operator — it runs under runner \d+ of this daemon\. .*talk to the other seats on the crew board/.test(String(refusedServer.content?.[0]?.text)), JSON.stringify(leg('inside-mcp-elsewhere')))
  const orphan = leg('orphan')
  if (ADOPTS_ORPHANS) check('on Linux a process S left behind is adopted inside S’s runner: it may report to S and to nothing else, and may not answer an ask', Number(orphan.ppid) > 1 && (orphan.reportHome as Knock['reply'] | undefined)?.ok === true && crewBoardRefusal(orphan.reportElsewhere) && (orphan.answer as Knock['reply'] | undefined)?.code === 'EOPERATOR', JSON.stringify(orphan))
  else if (WINDOWS) noteProofSkip('control-door', 'a process S left behind, one check: it is written for macOS, where the process is reparented out of S’s runner. On Windows a process keeps the parent number it was started with after that parent ends and stays in the job S’s runner made, so nothing leaves the runner to be judged apart')
  else check('on macOS a process S left behind is reparented out of S’s runner; still in its tool shell’s process group, it is refused every operator verb, its report to S included, since no file on disk may place it in a session', Number(orphan.ppid) === 1 && crewBoardRefusal(orphan.reportHome) && crewBoardRefusal(orphan.reportElsewhere) && (orphan.answer as Knock['reply'] | undefined)?.code === 'EOPERATOR', JSON.stringify(orphan))
  check('an mcp-server a client outside every session started reports to the session its token names', delivered(leg('outside-mcp').reply), `${reports.outsideReport} · ${JSON.stringify(leg('outside-mcp'))}`)
  check('the model reads each report with the sender its frame claimed beside the process the daemon read, in a field of its own: a process of this session by its command, or the process an outside client came through; a 200-character claimed sender and a sent-by the frame wrote change nothing of the daemon’s part', stamped('REPORT-VIA-MCP', 'lead-bot', /[\w.-]+, process \d+ of this session/) && (!ADOPTS_ORPHANS || stamped('REPORT-FROM-ORPHAN', 'forged-operator', /node, process \d+ of this session/)) && stamped('REPORT-FROM-OUTSIDE', 'bot', /[\w.-]+, process \d+/) && stamped('REPORT-LONG-SENDER', `operator${' '.repeat(192)}`, /node(?:\.exe)?, process \d+ of this session/) && !final.includes('sent-by="the operator"') && (final.match(/<outside-report /g) ?? []).length === (final.match(/<outside-report sender="[^"]*" sent-by="[^"]*, process \d+[^"]*" via="mcp-server">/g) ?? []).length && !reports.requests.some(text => /PLAIN-FROM-INSIDE|REPORT-ELSEWHERE|ORPHAN-ELSEWHERE/.test(text)), final.split('<outside-report').slice(1).map(part => part.slice(0, 320)).join(' | ') || final.slice(-1500))
  check('a report does not wake the idle session: it rides in with the operator’s next words', reports.requests.findIndex(text => text.includes('FINAL words')) >= 0 && reports.requests.findIndex(text => text.includes('REPORT-FROM-OUTSIDE')) === reports.requests.findIndex(text => text.includes('FINAL words')), JSON.stringify(reports.requests.map(text => text.slice(-200))))
  check('the screen shows each outside report with its claimed sender and, apart, the process the daemon read', /Outside report from lead-bot · sent by [\w.-]+, process \d+ of this session/.test(reports.marks.get('last') ?? '') && /Outside report from bot · sent by [\w.-]+, process \d+/.test(reports.marks.get('last') ?? ''), (reports.marks.get('last') ?? '').slice(-2500))
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-slow-control-door: ALL LAWS HOLD' : `\nprove-slow-control-door: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
