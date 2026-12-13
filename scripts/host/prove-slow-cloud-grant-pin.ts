#!/usr/bin/env bun
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { holdOpen, openCloudBox } from './cloudBox.ts'

const REPO = join(import.meta.dir, '..', '..')
const FRAMES = process.argv[2] === '--frames' ? process.argv[3] : undefined
const driver = captureDriverOrExit()
const dist = builtDist()
const node = resolveCaptureArgv0(nodeBinPath(), driver)
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ESC = '\x1b'
const DOWN = `${ESC}[B`
const KEY = 'proof-key-cloud-grant-pin-not-a-real-key'
const READY_ASK = 'Reply with one line saying CI is ready'
const UNTOLD = 'The daemon that hosts this session cannot be told apart from one a Mercury session started: '
const under = (command: ChildProcess): string => `${UNTOLD}it runs under another Mercury command, process ${command.pid}. `
const REMEDY = 'Stop it from a terminal of your own (`mercury daemon stop`), send this session a prompt so this window starts its own, then grant again · nothing was granted'

const RELAY = `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path'), os = require('node:os'), { spawn } = require('node:child_process')
const [WORK, NODE, DIST] = process.argv.slice(2)
const home = process.env.MERCURY_CONFIG_DIR
const record = path.join(home, 'daemon', 'daemon.json')
const sessions = path.join(home, 'sessions')
const log = (step, more = {}) => fs.appendFileSync(path.join(WORK, 'relay.log'), JSON.stringify({ step, ...more }) + String.fromCharCode(10))
const fakeSock = path.join(os.tmpdir(), 'relay-' + process.pid + '.sock')
process.on('uncaughtException', error => { log('relay-crashed', { said: String(error && error.stack) }); process.exit(1) })
let kept = null, real = null, hidden = []
const restore = () => {
  if (kept !== null) fs.writeFileSync(record, kept)
  for (const [name, body] of hidden) fs.writeFileSync(path.join(sessions, name), body)
  kept = null
  hidden = []
}
const knock = () => {
  const grants = path.join(home, 'host', 'grants')
  const address = fs.readFileSync(path.join(grants, fs.readdirSync(grants)[0]), 'utf8').trim()
  const ask = spawn(NODE, [DIST, 'cloud', 'ci'], { env: { ...process.env, GRANT_ADDRESS: address, NODE_OPTIONS: '--require ' + path.join(WORK, 'asker.cjs') }, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  ask.stdout.on('data', text => { said += text })
  ask.stderr.on('data', text => { said += text })
  ask.on('close', () => fs.writeFileSync(path.join(WORK, 'knocked'), 'KNOCK-RUN ' + said.trim()))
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
  log('relay-up')
  const done = new Set()
  setInterval(() => {
    for (const step of ['arm-1', 'arm-2', 'knock']) {
      if (done.has(step) || !fs.existsSync(path.join(WORK, step))) continue
      done.add(step)
      if (step === 'knock') { knock(); continue }
      kept = fs.readFileSync(record, 'utf8')
      real = JSON.parse(kept).controlSock
      if (step === 'arm-2') for (const name of fs.readdirSync(sessions).filter(name => fs.statSync(path.join(sessions, name)).isFile())) { hidden.push([name, fs.readFileSync(path.join(sessions, name))]); fs.unlinkSync(path.join(sessions, name)) }
      fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(kept), controlSock: fakeSock }))
      log(step, { hid: hidden.length })
      fs.writeFileSync(path.join(WORK, step + 'ed'), '')
    }
  }, 50)
})`
const ASKER = `
require('node:module').runMain = () => {}
const socket = require('node:net').connect(process.env.GRANT_ADDRESS)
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
const chat = (data: string): Send => ({ ...gate('? for shortcuts', data), awaitPattern: '(?s)\\A(?!.*Mercury · cloud)' })
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')
const panelText = (frame: string): string => frame.split('\n').map(line => /│ │ (.*?)\s*│ │/.exec(line)?.[1] ?? '').filter(Boolean).join(' ').replace(/\s+/g, ' ')
const bash = (command: string, when: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description: 'proof step', timeout: 590_000 }, whenSaid: when })
const said = (text: string, when: string): ScriptedTurn => ({ kind: 'text', text, whenBody: when })

const box = openCloudBox('cloud grant pin', { ANTHROPIC_API_KEY: KEY }, { cloudRunners: { mode: 'off' }, guardrails: { allow: ['Bash'] }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } })
const config = join(box.work, 'config'), repo = join(box.work, 'repo'), home = join(box.work, 'home'), work = box.work
const BARE = `'${node}' '${dist}' cloud ci`
const flag = (name: string): string => join(work, name)
const waitFor = (name: string): string => holdOpen(`'${flag(name)}'`)
const fixture = await startFixtureApi([
  bash(`'${node}' '${dist}' daemon run '${repo}' > /dev/null 2>&1 & sleep 580`, 'D-HOLD'),
  bash(`'${node}' '${flag('relay.cjs')}' '${work}' '${node}' '${dist}'`, 'A-RELAY'),
  said('FIRST-D', 'hello-d'),
  bash(`touch '${flag('stop-asked')}' && sleep 120`, 'stop-it'),
  said('OWN-D', 'own-daemon-go'),
  said('FIRST-B', 'hello-b'),
  bash(`touch '${flag('arm-1')}' && ${waitFor('arm-1ed')} && echo ARMED-1`, 'arm-one'), said('ARMED-ONE-SEEN', 'ARMED-1'),
  bash(`touch '${flag('arm-2')}' && ${waitFor('arm-2ed')} && echo ARMED-2`, 'arm-two'), said('ARMED-TWO-SEEN', 'ARMED-2'),
  bash(`touch '${flag('knock')}' && ${waitFor('knocked')} && cat '${flag('knocked')}'`, 'knock-go'), said('KNOCK-SEEN', 'KNOCK-RUN'),
  bash(BARE, 'run the CI'), said('RUN-REPORTED', '· log: '),
  bash(`'${node}' '${flag('hijack.cjs')}' '${node}' '${dist}' cloud ci`, 'hijack-go'), said('HIJACK-SEEN', 'HIJACK-RUN'),
  bash(BARE, 'after-hijack'), said('VOID-SEEN', 'no cloud CI grant'),
  bash(`touch '${flag('ps-blind')}' && echo BLIND`, 'blind-ps'), said('BLIND-SEEN', 'BLIND'),
  said('FIRST-W1', 'hello-w1'),
  bash(`${waitFor('release')} && echo RELEASED`, 'hold-open'), said('HELD-DONE', 'RELEASED'),
  said('FIRST-W2', 'hello-w2'),
  said('CI-READY-LINE', READY_ASK), said('CI-READY-LINE', READY_ASK), said('CI-READY-LINE', READY_ASK), said('CI-READY-LINE', READY_ASK),
  said('ok', '{"role":"user","content":"test"}'),
], { jsonForNonStream: true })
const resultsIn = (body: unknown): string[] => ((body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => Array.isArray(message.content) ? (message.content as Block[]).filter(block => block.type === 'tool_result').map(block => typeof block.content === 'string' ? block.content : (block.content as Block[]).map(part => part.text ?? '').join('')) : [])
const toolResults = (): string[] => [...new Set(fixture.messageRequests().flatMap(request => resultsIn(request.body)))]
const resultHolding = (needle: string): string => toolResults().find(text => text.includes(needle)) ?? ''
const asked = (words: string): boolean => fixture.messageRequests().some(request => JSON.stringify(request.body).includes(words))
const relaySteps = (): string[] => existsSync(flag('relay.log')) ? readFileSync(flag('relay.log'), 'utf8').trim().split('\n').filter(Boolean).map(line => (JSON.parse(line) as { step: string }).step) : []
const runnerRecords = (): string[] => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')).sort() : []
const grants = (): string[] => existsSync(join(config, 'host', 'grants')) ? readdirSync(join(config, 'host', 'grants')) : []
const until = async (ready: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (!ready() && Date.now() < end) await new Promise(tick => setTimeout(tick, 200))
  return ready()
}
const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: fixture.url, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }
const windowEnv: NodeJS.ProcessEnv = { ...env, PATH: `${flag('bin')}:${process.env.PATH}` }

const outsideEverySession = (name: string, argv: string[], spawnEnv: NodeJS.ProcessEnv): void => {
  writeFileSync(flag(`${name}.sh`), `exec ${argv.map(word => `'${word}'`).join(' ')}\n`)
  spawn('sh', ['-c', '( sh "$0.sh" > /dev/null 2> "$0.err"; echo $? > "$0.rc" ) &', flag(name)], { cwd: repo, env: spawnEnv, stdio: 'ignore', detached: true }).unref()
}

async function drive(name: string, sends: Send[], readyText: string, starter: 'this proof' | 'nobody' = 'this proof'): Promise<Map<string, string>> {
  const out = flag(`${name}.json`), cfg = flag(`${name}.cfg.json`)
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 50, total: 900, sends, readyText, readySettleTicks: 3, stableTicks: 3, out }))
  const engine = [driver.python, captureEngineEntry(driver, REPO), cfg]
  let status: number | null = null, stderr = ''
  if (starter === 'nobody') {
    outsideEverySession(name, engine, windowEnv)
    if (await until(() => existsSync(flag(`${name}.rc`)), vshotBudgetMs(360_000))) status = Number(readFileSync(flag(`${name}.rc`), 'utf8'))
    stderr = existsSync(flag(`${name}.err`)) ? readFileSync(flag(`${name}.err`), 'utf8') : ''
  } else {
    const child = spawn(engine[0]!, engine.slice(1), { env: windowEnv, stdio: ['ignore', 'ignore', 'pipe'] })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    const wall = setTimeout(() => { stderr += '\nthe capture wall was reached; the engine was killed'; child.kill('SIGKILL') }, vshotBudgetMs(360_000))
    status = await new Promise<number | null>(done => child.on('exit', code => { clearTimeout(wall); done(code) }))
  }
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

const stopDaemon = (): Promise<void> => new Promise(done => {
  const stop = spawn(node, [dist, 'daemon', 'stop'], { cwd: repo, env, stdio: 'ignore' })
  const wall = setTimeout(() => stop.kill('SIGKILL'), 30_000)
  stop.on('exit', () => { clearTimeout(wall); done() })
})
const headless = (...words: string[]): ChildProcess => spawn(node, [dist, ...words], { cwd: repo, env, stdio: 'ignore' })
const daemonUp = (): Promise<boolean> => until(() => existsSync(join(config, 'daemon', 'daemon.json')), 60_000)
const boot: Send = { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' }
const firstSetUp = [
  gate('↵ set it up', '\r'),
  gate('› Let the agent handle it', DOWN),
  gate('› Manual setup', '\r'),
  gate('Your yes', DOWN),
  gate('› Yes · turn them on', '\r'),
  gate('This project’s CI', DOWN),
  gate('› Save it and go on', '\r'),
]
const grantTwo = [
  gate('Which machine?', DOWN),
  gate('› box:proof', '\r'),
  gate('How many runs may this session start?', '\x7f2\r'),
  gate('Grant this session CI runs', DOWN),
  gate('› Grant 2 runs on box:proof', '\r'),
]
const GRANTED = 'CI is set up for this session on box:proof'
const REFUSED = 'The daemon that hosts this session'
const held: ChildProcess[] = []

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
  writeFileSync(flag('relay.cjs'), RELAY)
  writeFileSync(flag('asker.cjs'), ASKER)
  writeFileSync(flag('hijack.cjs'), HIJACK)
  mkdirSync(flag('bin'))
  writeFileSync(join(flag('bin'), 'ps'), `#!/bin/sh\nif [ -e '${flag('ps-blind')}' ]; then case " $* " in *args=*) exit 1;; esac; fi\nexec /bin/ps "$@"\n`)
  chmodSync(join(flag('bin'), 'ps'), 0o755)

  const run = headless('run', '--mode', 'sovereign', 'D-HOLD')
  held.push(run)
  const underRunUp = await daemonUp()
  const stopped = until(() => existsSync(flag('stop-asked')), 300_000).then(stopDaemon)
  const underRun = await drive('under-run', [
    boot,
    gate('? for shortcuts', 'hello-d\r'),
    gate('FIRST-D', '/cloud\r'),
    ...firstSetUp,
    ...grantTwo,
    gate(REFUSED, ESC, 'refused'),
    chat('stop-it\r'),
    gate('the turn is over', 'own-daemon-go\r'),
    gate('OWN-D', '/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(GRANTED, ESC, 'granted'),
  ], 'CI-READY-LINE')
  await stopped
  const refused = panelText(underRun.get('refused') ?? '')
  check('a daemon that a live mercury run started is refused as the host of a grant, in words that name the run and say what to do, and the window grants nothing', underRunUp && refused.includes(under(run) + REMEDY), { underRunUp, run: run.pid, refused })
  check('doing what the words say works: with that daemon stopped from outside the session, the window’s next prompt starts its own daemon, and the grant is bound to the child it started', panelText(underRun.get('granted') ?? '').includes(GRANTED), underRun.get('granted') ?? underRun.get('last'))
  held.pop()!.kill('SIGTERM')
  await stopDaemon()
  reapDaemonFoldersSync([config])
  await until(() => grants().length === 0, 15_000)

  outsideEverySession('terminal-daemon', [node, dist, 'daemon', 'run', repo], env)
  await daemonUp()
  const bare = headless('--mode', 'sovereign', 'A-RELAY')
  held.push(bare)
  const relayUp = await until(() => relaySteps().includes('relay-up'), 90_000)
  const relay = await drive('relay', [
    boot,
    gate('? for shortcuts', 'hello-b\r'),
    gate('FIRST-B', 'arm-one\r'),
    gate('ARMED-ONE-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(REFUSED, ESC, 'relay-refused'),
    chat('arm-two\r'),
    gate('ARMED-TWO-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(REFUSED, ESC, 'blind-refused'),
    chat('/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(GRANTED, ESC, 'granted'),
    gate('CI-READY-LINE', 'knock-go\r'),
    gate('KNOCK-SEEN', 'run the CI\r'),
    gate('RUN-REPORTED', 'hijack-go\r'),
    gate('HIJACK-SEEN', 'after-hijack\r'),
    gate('VOID-SEEN', 'blind-ps\r'),
    gate('BLIND-SEEN', '/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(GRANTED, '', 'planted-ps-granted'),
  ], GRANTED)
  const steps = relaySteps()
  const report = resultHolding('· log: ')
  const honestRunner = /runner (run-[0-9a-f-]{36})/.exec(report)?.[1]
  const onlyHonest = honestRunner !== undefined && runnerRecords().join() === `${honestRunner}.json`
  const relayWords = panelText(relay.get('relay-refused') ?? '')
  check('a relay that a session’s shell puts in daemon.json answers the window’s pin and is refused there, before any grant exists: that session is a bare mercury with no terminal, which the window names as the command the relay runs under, and the relay is never asked which session a process belongs to', relayUp && steps.join().startsWith('relay-up,arm-1,answered-focus') && relayWords.includes(under(bare) + REMEDY) && !steps.includes('asked-process-session'), { steps, bare: bare.pid, relayWords })
  const blindWords = panelText(relay.get('blind-refused') ?? '')
  check('with every session record deleted and daemon.json forged again, the relay is still refused: the pin reads the process table, never the home’s files', steps.filter(step => step === 'answered-focus').length === 2 && steps.includes('arm-2') && blindWords.includes(under(bare) + REMEDY) && !steps.includes('asked-process-session'), { steps, bare: bare.pid, blindWords })
  const knock = resultHolding('KNOCK-RUN')
  check('a daemon started at a terminal is pinned by the window’s grant; the relay’s own ask for that grant, from a process whose command line is the bare mercury cloud ci, is told the grant is another session’s and uses none of its runs; and the session’s own ask spends one', panelText(relay.get('granted') ?? '').includes(GRANTED) && knock.includes('This cloud CI grant is another Mercury session’s') && report.includes('CI started on box:proof · runner run-') && report.includes('· 1 more run granted') && onlyHonest, { knock, report, runners: runnerRecords(), frame: relay.get('granted') })
  const hijack = resultHolding('HIJACK-RUN')
  check('another listener put at the pinned daemon’s own socket path is found out by the system before a word is sent: the grant door asks it nothing, starts nothing, and the grant is void', /HIJACK-RUN heard=0 said=The daemon that answered is not the one that hosts this session/.test(hijack) && resultHolding('no cloud CI grant') !== '' && onlyHonest, { hijack, after: resultHolding('no cloud CI grant') || toolResults().slice(-2) })
  const planted = panelText(relay.get('planted-ps-granted') ?? '')
  check('a ps that a session’s shell plants first on the window’s PATH, one that gives no command line, is never asked: the window reads the processes from the system itself, tells the daemon apart and pins it', existsSync(flag('ps-blind')) && planted.includes(GRANTED) && !planted.includes(REFUSED), { planted })
  rmSync(flag('ps-blind'))
  held.pop()!.kill('SIGTERM')
  await stopDaemon()
  reapDaemonFoldersSync([config])

  const first = drive('first-window', [
    boot,
    gate('? for shortcuts', 'hello-w1\r'),
    gate('FIRST-W1', 'hold-open\r'),
  ], 'HELD-DONE', 'nobody')
  const firstHolds = await daemonUp() && await until(() => asked('hold-open'), 120_000)
  const second = await drive('second-window', [
    boot,
    gate('? for shortcuts', 'hello-w2\r'),
    gate('FIRST-W2', '/cloud\r'),
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    ...grantTwo,
    gate(GRANTED, ESC, 'granted'),
  ], 'CI-READY-LINE')
  writeFileSync(flag('release'), '')
  await first
  check('a second window pins the daemon the first window started: a Mercury window above a daemon is no session', firstHolds && panelText(second.get('granted') ?? '').includes(GRANTED), { firstHolds, frame: second.get('granted') ?? second.get('last') })
} finally {
  writeFileSync(flag('release'), '')
  for (const run of held) run.kill('SIGTERM')
  await stopDaemon()
  reapDaemonFoldersSync([config])
  await fixture.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud grant pin: a window binds a grant to the daemon that hosts its session only when no Mercury command but a window runs above that daemon, judged by the process table alone' : `❌ cloud grant pin: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
