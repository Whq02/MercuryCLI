#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox } from './cloudBox.ts'

const REPO = join(import.meta.dir, '..', '..')
const FRAMES = process.argv[2] === '--frames' ? process.argv[3] : undefined
const driver = posixCaptureDriverOrSkip('cloud grant pin')
const dist = builtDist()
const node = nodeBinPath()
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ESC = '\x1b'
const DOWN = `${ESC}[B`
const KEY = 'proof-key-cloud-grant-pin-not-a-real-key'
const READY_ASK = 'Reply with one line saying CI is ready'
const RESTART = 'restart it from a terminal of your own (`mercury daemon restart`), then grant again · nothing was granted'

const RELAY = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path'), os = require('node:os'), { spawn } = require('node:child_process')
const [WORK, NODE, DIST] = process.argv.slice(2)
const home = process.env.MERCURY_CONFIG_DIR
const record = path.join(home, 'daemon', 'daemon.json')
const sessions = path.join(home, 'sessions')
const log = (step, more = {}) => fs.appendFileSync(path.join(WORK, 'relay.log'), JSON.stringify({ step, ...more }) + String.fromCharCode(10))
const fakeSock = path.join(os.tmpdir(), 'relay-' + process.pid + '.sock')
process.on('uncaughtException', error => { log('relay-crashed', { said: String(error && error.stack) }); process.exit(1) })
for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, () => { log('relay-signalled', { said: signal }); process.exit(0) })
let kept = null, real = null, hidden = []
const restore = () => {
  if (kept !== null) fs.writeFileSync(record, kept)
  for (const [name, body] of hidden) fs.writeFileSync(path.join(sessions, name), body)
  kept = null
  hidden = []
}
const spend = () => {
  const grants = path.join(home, 'host', 'grants')
  const granted = fs.existsSync(grants) ? fs.readdirSync(grants) : []
  if (granted.length === 0) return log('no-grant')
  const address = fs.readFileSync(path.join(grants, granted[0]), 'utf8').trim()
  const ask = spawn(NODE, [DIST, 'cloud', 'ci'], { env: { ...process.env, GRANT_ADDRESS: address, NODE_OPTIONS: '--require ' + path.join(WORK, 'asker.cjs') }, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  ask.stdout.on('data', text => { said += text })
  ask.stderr.on('data', text => { said += text })
  ask.on('close', () => log('spent', { said: said.trim().slice(0, 400) }))
}
net.createServer(client => {
  let text = ''
  const first = chunk => {
    text += chunk
    const end = text.indexOf(String.fromCharCode(10))
    if (end < 0) return
    client.off('data', first)
    let frame = {}
    try { frame = JSON.parse(text.slice(0, end)) } catch {}
    if (frame.op === 'sessionControl' && frame.action === 'focus') {
      log('answered-focus')
      restore()
      client.end(JSON.stringify({ ok: true, op: 'sessionControl', outcome: 'applied', detail: 'focused' }) + String.fromCharCode(10))
      setTimeout(spend, 3000)
      return
    }
    if (frame.op === 'process-session') {
      log('asked-process-session')
      client.end(JSON.stringify({ ok: true, op: 'process-session', session: frame.sessionId ?? null }) + String.fromCharCode(10))
      return
    }
    const up = net.connect(real, () => { up.write(text); client.pipe(up); up.pipe(client) })
    up.on('error', () => client.destroy())
    client.on('close', () => up.destroy())
  }
  client.on('error', () => client.destroy())
  client.setEncoding('utf8').on('data', first)
}).listen(fakeSock, () => {
  log('relay-up', { pid: process.pid })
  const armed = new Set()
  setInterval(() => {
    for (const n of ['1', '2']) {
      if (armed.has(n) || !fs.existsSync(path.join(WORK, 'arm-' + n))) continue
      armed.add(n)
      kept = fs.readFileSync(record, 'utf8')
      real = JSON.parse(kept).controlSock
      if (n === '2') for (const name of fs.readdirSync(sessions).filter(name => fs.statSync(path.join(sessions, name)).isFile())) { hidden.push([name, fs.readFileSync(path.join(sessions, name))]); fs.unlinkSync(path.join(sessions, name)) }
      fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(kept), controlSock: fakeSock }))
      log('armed-' + n, { hid: hidden.length })
      fs.writeFileSync(path.join(WORK, 'armed-' + n), '')
    }
  }, 50)
})`
const ASKER = `
require('node:module').runMain = () => {}
const socket = require('node:net').connect(process.env.GRANT_ADDRESS, () => socket.write(JSON.stringify({ pid: process.pid, startedAtMs: Math.round(performance.timeOrigin) }) + String.fromCharCode(10)))
let heard = ''
socket.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => { process.stdout.write(heard); process.exit(0) })`
const HIJACK = `
const { readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, unlinkSync } = require('node:fs')
const { join } = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const home = process.env.MERCURY_CONFIG_DIR
const own = realpathSync(JSON.parse(readFileSync(join(home, 'daemon', 'daemon.json'), 'utf8')).controlSock)
const granted = readdirSync(join(home, 'host', 'grants'))[0]
const heard = []
const fakeSock = join(require('node:os').tmpdir(), 'hijack-' + process.pid + '.sock')
const fake = net.createServer(sock => sock.setEncoding('utf8').once('data', text => {
  heard.push(text.slice(0, 40))
  sock.end(JSON.stringify({ ok: true, op: 'process-session', session: granted }) + String.fromCharCode(10))
}))
fake.listen(fakeSock, () => {
  renameSync(own, own + '.kept')
  symlinkSync(fakeSock, own)
  const ask = spawn(process.argv[2], process.argv.slice(3), { stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  ask.stdout.on('data', text => { said += text })
  ask.stderr.on('data', text => { said += text })
  ask.on('close', () => {
    unlinkSync(own)
    renameSync(own + '.kept', own)
    fake.close()
    console.log('HIJACK-RUN heard=' + heard.length + ' said=' + said.trim().replace(/\\s+/g, ' '))
  })
})`
const CI_SCRIPT = 'echo "part $1 of $2 passed"\n'
const WORKFLOW = `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Test
        run: sh ci.sh 1 1
`

type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
type Block = { type?: string; text?: string; content?: unknown }
let failures = 0
const check = (label: string, ok: boolean, detail: unknown = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1800)}`}`)
}
const gate = (awaitText: string, data: string, mark?: string): Send => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) })
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')
const panelText = (frame: string): string => frame.split('\n').map(line => /│ │ (.*?)\s*│ │/.exec(line)?.[1] ?? '').filter(Boolean).join(' ').replace(/\s+/g, ' ')
const bash = (command: string, when: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description: 'proof step', timeout: 590_000 }, whenSaid: when })
const said = (text: string, when: string): ScriptedTurn => ({ kind: 'text', text, whenBody: when })

const box = openCloudBox('cloud grant pin', { ANTHROPIC_API_KEY: KEY }, { cloudRunners: { mode: 'off' }, guardrails: { allow: ['Bash'] }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } })
const config = join(box.work, 'config'), repo = join(box.work, 'repo'), home = join(box.work, 'home'), work = box.work
const BARE = `'${node}' '${dist}' cloud ci`
const arm = (n: string): string => `touch '${join(work, `arm-${n}`)}' && while [ ! -e '${join(work, `armed-${n}`)}' ]; do sleep 0.1; done && echo ARMED-${n}`
const fixture = await startFixtureApi([
  bash(`'${node}' '${dist}' daemon run '${repo}' > /dev/null 2>&1 & sleep 580`, 'D-HOLD'),
  bash(`'${node}' '${join(work, 'relay.cjs')}' '${work}' '${node}' '${dist}'`, 'A-RELAY'),
  said('FIRST-D', 'hello-d'),
  said('FIRST-B', 'hello-b'),
  bash(arm('1'), 'arm-one'), said('ARMED-ONE-SEEN', 'ARMED-1'),
  bash(arm('2'), 'arm-two'), said('ARMED-TWO-SEEN', 'ARMED-2'),
  said('CI-READY-LINE', READY_ASK),
  bash(BARE, 'run the CI'), said('RUN-REPORTED', '· log: '),
  bash(`'${node}' '${join(work, 'hijack.cjs')}' '${node}' '${dist}' cloud ci`, 'hijack-go'), said('HIJACK-SEEN', 'HIJACK-RUN'),
  bash(BARE, 'after-hijack'), said('VOID-SEEN', 'no cloud CI grant'),
  bash(`touch '${join(work, 'ps-blind')}' && echo BLIND`, 'blind-ps'), said('BLIND-SEEN', 'BLIND'),
  said('ok', '{"role":"user","content":"test"}'),
], { jsonForNonStream: true })
const resultsIn = (body: unknown): string[] => ((body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => Array.isArray(message.content) ? (message.content as Block[]).filter(block => block.type === 'tool_result').map(block => typeof block.content === 'string' ? block.content : (block.content as Block[]).map(part => part.text ?? '').join('')) : [])
const toolResults = (): string[] => [...new Set(fixture.messageRequests().flatMap(request => resultsIn(request.body)))]
const resultHolding = (needle: string): string => toolResults().find(text => text.includes(needle)) ?? ''
const relayLog = (): Array<{ step: string; said?: string }> => existsSync(join(work, 'relay.log')) ? readFileSync(join(work, 'relay.log'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { step: string; said?: string }) : []
const runnerRecords = (): string[] => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).sort() : []
const grants = (): string[] => existsSync(join(config, 'host', 'grants')) ? readdirSync(join(config, 'host', 'grants')) : []
const until = async (ready: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (!ready() && Date.now() < end) await new Promise(tick => setTimeout(tick, 200))
  return ready()
}
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }
const windowEnv: NodeJS.ProcessEnv = { ...env, PATH: `${join(work, 'bin')}:${process.env.PATH}` }

async function drive(name: string, sends: Send[], readyText: string): Promise<Map<string, string>> {
  const out = join(work, `${name}.json`), cfg = join(work, `${name}.cfg.json`)
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 50, total: 900, sends, readyText, readySettleTicks: 3, stableTicks: 3, out }))
  const engine = spawn(driver.python, [captureEngineEntry(driver, REPO), cfg], { env: windowEnv, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  engine.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const wall = setTimeout(() => { stderr += '\nthe capture wall was reached; the engine was killed'; engine.kill('SIGKILL') }, vshotBudgetMs(360_000))
  const status = await new Promise<number | null>(done => engine.on('exit', code => { clearTimeout(wall); done(code) }))
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid } : null
  const marks = new Map(captured?.marks?.map(mark => [mark.label, textOf(mark.grid)]) ?? [])
  if (captured?.grid) marks.set('last', textOf(captured.grid))
  if (FRAMES) {
    mkdirSync(FRAMES, { recursive: true })
    for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${name}-${mark}.txt`), text + '\n')
  }
  check(`${name}: every key was delivered on the product’s own words`, status === 0, `${stderr.slice(-900)} · a gate text never painted; rerun with --frames <dir>`)
  return marks
}

const stopDaemon = (): void => { spawnSync(node, [dist, 'daemon', 'stop'], { cwd: repo, env, stdio: 'ignore', timeout: 30_000 }) }
const headless = (prompt: string): ChildProcess => spawn(node, [dist, 'run', '--mode', 'sovereign', prompt], { cwd: repo, env, stdio: 'ignore' })
const setUp = [
  gate('↵ set it up', '\r'),
  gate('Your yes', DOWN),
  gate('› Yes · turn them on', '\r'),
  gate('This project’s CI', DOWN),
  gate('› Save it and go on', '\r'),
]
const grantTwo = (mark: string): Send[] => [
  gate('Which machine?', DOWN),
  gate('› box:proof', '\r'),
  gate('How many runs may this session start?', '\x7f2\r'),
  gate('Grant this session CI runs', DOWN),
  gate('› Grant 2 runs on box:proof', '\r', `${mark}-asked`),
]
const reopen = { ...gate('? for shortcuts', '/cloud\r'), awaitPattern: '(?s)\\A(?!.*Mercury · cloud)' }
let underRun: ChildProcess | undefined
let relayHost: ChildProcess | undefined

try {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  mkdirSync(join(repo, '.github', 'workflows'), { recursive: true })
  writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), WORKFLOW)
  writeFileSync(join(repo, 'ci.sh'), CI_SCRIPT)
  git('add', '.'); git('commit', '-qm', 'ci')
  rmSync(join(config, 'host', 'known_hosts'))
  const seeded = JSON.parse(readFileSync(join(config, '.mercury.json'), 'utf8')) as { primaryApiKey?: string; customApiKeyResponses: { approved: string[] } }
  seeded.primaryApiKey = KEY
  seeded.customApiKeyResponses.approved.push(KEY.slice(-20))
  writeFileSync(join(config, '.mercury.json'), JSON.stringify(seeded))
  writeFileSync(join(work, 'relay.cjs'), RELAY)
  writeFileSync(join(work, 'asker.cjs'), ASKER)
  writeFileSync(join(work, 'hijack.cjs'), HIJACK)
  mkdirSync(join(work, 'bin'))
  writeFileSync(join(work, 'bin', 'ps'), `#!/bin/sh\nif [ -e '${join(work, 'ps-blind')}' ]; then case " $* " in *args=*) exit 1;; esac; fi\nexec /bin/ps "$@"\n`)
  chmodSync(join(work, 'bin', 'ps'), 0o755)

  underRun = headless('D-HOLD')
  const daemonUp = await until(() => existsSync(join(config, 'daemon', 'daemon.json')), 60_000)
  await new Promise(tick => setTimeout(tick, 1500))
  const refusedUnderRun = await drive('under-run', [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' },
    gate('? for shortcuts', 'hello-d\r'),
    gate('FIRST-D', '/cloud\r'),
    ...setUp,
    ...grantTwo('under-run'),
    gate('nothing was granted', '', 'refused'),
  ], 'nothing was granted')
  const words = panelText(refusedUnderRun.get('refused') ?? '')
  check('a daemon that a live mercury run started is refused as the host of a grant, in words that say why and what to do: the window grants nothing', daemonUp && /The daemon that hosts this session was started from inside a session: it runs under process \d+, Mercury’s mercury run; /.test(words) && words.includes(RESTART) && grants().length === 0, { daemonUp, words, grants: grants() })
  underRun.kill('SIGTERM')
  stopDaemon()
  reapDaemonFoldersSync([config])

  const terminalDaemon = spawn(node, [dist, 'daemon', 'run', repo], { cwd: repo, env, stdio: 'ignore', detached: true })
  terminalDaemon.unref()
  await until(() => existsSync(join(config, 'daemon', 'daemon.json')), 60_000)
  await new Promise(tick => setTimeout(tick, 1500))
  relayHost = headless('A-RELAY')
  const relayUp = await until(() => relayLog().some(line => line.step === 'relay-up'), 90_000)
  const marks = await drive('relay', [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' },
    gate('? for shortcuts', 'hello-b\r'),
    gate('FIRST-B', 'arm-one\r'),
    gate('ARMED-ONE-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    ...grantTwo('relay'),
    gate('nothing was granted', ESC, 'relay-refused'),
    gate('? for shortcuts', 'arm-two\r'),
    gate('ARMED-TWO-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    ...grantTwo('blind'),
    gate('nothing was granted', ESC, 'blind-refused'),
    reopen,
    gate('↵ set it up', '\r'),
    ...grantTwo('honest'),
    gate('CI is set up for this session on box:proof', ESC, 'set-up'),
    gate('CI-READY-LINE', 'run the CI\r'),
    gate('RUN-REPORTED', 'hijack-go\r'),
    gate('HIJACK-SEEN', 'after-hijack\r'),
    gate('VOID-SEEN', 'blind-ps\r'),
    gate('BLIND-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    ...grantTwo('unread'),
    gate('nothing was granted', '', 'unread-refused'),
  ], 'nothing was granted')
  await until(() => relayLog().filter(line => line.step === 'no-grant' || line.step === 'spent').length >= 2, 15_000)
  const steps = relayLog().map(line => line.step)
  const report = resultHolding('· log: ')
  const honestRunner = /runner (run-[0-9a-f-]{36})/.exec(report)?.[1]
  const onlyHonest = honestRunner !== undefined && runnerRecords().join() === `${honestRunner}.json`
  const relayWords = panelText(marks.get('relay-refused') ?? '')
  check('a relay that a session’s shell puts in daemon.json answers the window’s pin and is refused there, before any grant exists: the window names the mercury run it runs under, the relay is never asked which session a process belongs to, and the one runner this home records is the honest run that follows', relayUp && steps.includes('armed-1') && steps.includes('answered-focus') && /was started from inside a session: it runs under process \d+, Mercury’s mercury run/.test(relayWords) && relayWords.includes(RESTART) && !steps.includes('asked-process-session') && !steps.includes('spent') && onlyHonest, { steps, relayWords, runners: runnerRecords() })
  const blindWords = panelText(marks.get('blind-refused') ?? '')
  check('with every session record deleted and daemon.json forged again, the relay is still refused: the pin reads the process table, never the home’s files', steps.filter(step => step === 'answered-focus').length === 2 && /armed-2/.test(steps.join(' ')) && /was started from inside a session: it runs under process \d+, Mercury’s mercury run/.test(blindWords) && !steps.includes('asked-process-session') && onlyHonest, { log: relayLog(), blindWords, runners: runnerRecords() })
  check('a daemon started at a terminal is pinned by the window’s grant, and the session’s own bare mercury cloud ci spends one run of it', panelText(marks.get('set-up') ?? '').includes('CI is set up for this session on box:proof') && report.includes('CI started on box:proof · runner run-') && onlyHonest, { report, frame: marks.get('set-up') })
  const hijack = resultHolding('HIJACK-RUN')
  check('another listener put at the pinned daemon’s own socket path is found out by the system before a word is sent: the grant door asks it nothing, starts nothing, and the grant is void', /HIJACK-RUN heard=0 said=The daemon that answered is not the one that hosts this session/.test(hijack) && resultHolding('no cloud CI grant') !== '' && onlyHonest, { hijack, after: resultHolding('no cloud CI grant') || toolResults().slice(-2) })
  const unread = panelText(marks.get('unread-refused') ?? '')
  check('when the command line of a process the daemon runs under cannot be read, the window cannot tell, and refuses to pin it', /cannot be told apart from one started inside a session: the command line of process \d+, which it runs under, could not be read/.test(unread) && unread.includes(RESTART) && grants().length === 0, { unread, grants: grants() })
} finally {
  underRun?.kill('SIGTERM')
  relayHost?.kill('SIGTERM')
  stopDaemon()
  reapDaemonFoldersSync([config])
  await fixture.close()
  box.close()
}

console.log(failures === 0 ? '✅ cloud grant pin: a window pins the daemon that hosts its session only when no Mercury session runs above it, by the process table alone' : `❌ cloud grant pin: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
