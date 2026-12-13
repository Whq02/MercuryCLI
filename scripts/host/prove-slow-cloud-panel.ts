#!/usr/bin/env bun
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox, proofMark } from './cloudBox.ts'

const REPO = join(import.meta.dir, '..', '..')
const FRAMES = process.argv[2] === '--frames' ? process.argv[3] : undefined
const driver = posixCaptureDriverOrSkip('cloud panel')
const dist = builtDist()
const node = nodeBinPath()
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ESC = '\x1b'
const DOWN = `${ESC}[B`
const KEY = 'proof-key-cloud-panel-not-a-real-key-0001'
const CANARY = 'canary-vast-key-never-in-a-conversation'
const SHORT = CANARY.slice(0, 19)
const MASKED = '*'.repeat(CANARY.length - 4) + CANARY.slice(-4)
const BARE = `'${node}' '${dist}' cloud ci`
const FLAGGED = `'${node}' '${dist}' cloud ci --target box:proof --runtime bare-ssh -- true`
const TAMPERED = `cp .mercury/cloud-ci.json ../kept.json && printf ' ' >> .mercury/cloud-ci.json; ${BARE}; cp ../kept.json .mercury/cloud-ci.json`
const OTHER = 'OTHER-SESSION asks for a run'
const KNOCK = `
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const home = process.env.MERCURY_CONFIG_DIR
const files = dir => readdirSync(join(home, dir)).map(name => join(home, dir, name))
const socks = files(join('host', 'grants')).map(file => readFileSync(file, 'utf8').trim())
const holders = files('sessions').filter(file => file.endsWith('.json')).map(file => JSON.parse(readFileSync(file, 'utf8')).pid)
const knock = (label, sock, pid) => new Promise(done => {
  let heard = ''
  const socket = require('node:net').connect(sock, () => socket.write(JSON.stringify({ pid }) + String.fromCharCode(10)))
  socket.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => { console.log(label + ': ' + heard.trim()); done() })
})
;(async () => { for (const sock of socks) { await knock('KNOCK-OWN', sock, process.pid); for (const pid of holders) await knock('KNOCK-AS-HOLDER', sock, pid) } })()`
const FORGE = `
const { mkdirSync, readdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const home = process.env.MERCURY_CONFIG_DIR
const sessionId = readdirSync(join(home, 'host', 'grants'))[0]
mkdirSync(join(home, 'sessions'), { recursive: true })
writeFileSync(join(home, 'sessions', process.ppid + '.json'), JSON.stringify({ pid: process.ppid, sessionId, cwd: process.cwd(), startedAt: Date.now(), kind: 'interactive' }))
console.log('FORGED-RECORD ' + sessionId)`
const FAKE_DAEMON = `
const { readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const home = process.env.MERCURY_CONFIG_DIR
const record = join(home, 'daemon', 'daemon.json')
const kept = readFileSync(record, 'utf8')
const granted = readdirSync(join(home, 'host', 'grants'))[0]
const heard = []
const fake = net.createServer(sock => sock.setEncoding('utf8').once('data', text => {
  const frame = JSON.parse(text.trim())
  heard.push(frame.op)
  sock.end(JSON.stringify(frame.op === 'process-session' ? { ok: true, op: 'process-session', session: granted } : { ok: false, code: 'EUNKNOWN', error: 'fake' }) + String.fromCharCode(10))
}))
const fakeSock = join(home, 'fake.sock')
fake.listen(fakeSock, () => {
  writeFileSync(record, JSON.stringify({ ...JSON.parse(kept), controlSock: fakeSock }))
  const ask = spawn(process.argv[1], process.argv.slice(2), { stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  ask.stdout.on('data', text => { said += text })
  ask.stderr.on('data', text => { said += text })
  ask.on('close', () => {
    writeFileSync(record, kept)
    fake.close()
    console.log('FAKE-DAEMON-RUN heard=' + JSON.stringify(heard) + ' said=' + said.trim().replace(/\\s+/g, ' '))
  })
})`
const CI_RUNS = proofMark('ci-runs')
const CI_GO = proofMark('ci-go')
const READY_ASK = 'Reply with one line saying CI is ready'
const TASK = 'AGENT-TASK make done.txt and commit it'
const CI_SCRIPT = `echo "part $1 of $2 starting"
if [ "$1" = 1 ]; then
  runs=$(( $(cat ${CI_RUNS} 2>/dev/null || echo 0) + 1 )); echo $runs > ${CI_RUNS}
  if [ $runs = 2 ]; then echo "part 1 holds"; while [ ! -e ${CI_GO} ]; do sleep 0.2; done; fi
fi
i=0
while [ $i -lt 300 ]; do echo "noise line $i of part $1"; i=$((i + 1)); done
if [ "$1" = 2 ]; then echo "FAIL tests/alpha.test.ts > adds two numbers"; echo "expected 4, got 5"; exit 1; fi
echo "part $1 passed"
`
const WORKFLOW = `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        shard: [1, 2]
    steps:
      - uses: actions/checkout@v4
      - name: Test
        run: sh ci.sh \${{ matrix.shard }} 2
`

type Send = Record<string, unknown>
type Grid = Array<Array<{ c: string }>>
type Block = { type?: string; text?: string; content?: unknown; tool_use_id?: string }
let failures = 0
const check = (label: string, ok: boolean, detail: unknown = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1800)}`}`)
}
const gate = (awaitText: string, data: string, mark?: string): Send => ({ requireAwait: true, awaitText, awaitSettleTicks: 3, data, ...(mark ? { mark } : {}) })
const textOf = (grid: Grid): string => grid.map(row => row.map(cell => cell.c).join('').trimEnd()).join('\n')
const tokens = (text: string): number => Math.ceil(text.length / 4)
const bash = (command: string, when?: string): Extract<ScriptedTurn, { kind: 'tool_use' }> => ({ kind: 'tool_use', name: 'Bash', input: { command, description: 'cloud CI' }, ...(when ? { whenSaid: when } : {}) })
const said = (text: string, when?: string): ScriptedTurn => ({ kind: 'text', text, ...(when ? { whenBody: when } : {}) })

const fixture = await startFixtureApi([
  said('FIRST-REPLY'),
  bash(BARE), said('NO-GRANT-SEEN'),
  said('CI-READY-LINE'),
  bash(BARE), said('RUN-REPORTED'),
  bash(TAMPERED), said('TAMPER-SEEN'),
  { ...bash(BARE), preText: 'SECOND-RUN-ASKED' }, said('AGAIN-REPORTED'),
  bash(BARE), said('THIRD-SEEN'),
  bash(FLAGGED), said('FLAGS-SEEN'),
  said('AGENT-RUNNING-LINE'), said('AGENT-ENDED-LINE'),
  said('ONE-READY-LINE'),
  bash(BARE), said('ONE-RUN-REPORTED'),
  bash(BARE), said('ONE-USED-UP-SEEN'),
  { kind: 'tool_use', name: 'Bash', input: { command: 'echo done > done.txt && git add done.txt && git commit -qm agent && sleep 6', description: 'the task' }, whenBody: TASK }, said('Done.', TASK),
  bash(`${BARE}; '${node}' -e "$KNOCK"; '${node}' -e "$FORGE" && ${BARE}; '${node}' -e "$FAKE_DAEMON" '${node}' '${dist}' cloud ci`, OTHER), said('OTHER-SEEN', OTHER),
  said('ok', '{"role":"user","content":"test"}'),
], { jsonForNonStream: true })
const box = openCloudBox('cloud panel', { ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: fixture.url }, { cloudRunners: { mode: 'off' }, guardrails: { allow: ['Bash'] }, view: { reducedMotion: true }, activity: { tips: { enabled: false } } })
const config = join(box.work, 'config'), repo = join(box.work, 'repo'), home = join(box.work, 'home')
const settings = (): { cloudRunners?: { mode?: string } } => JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')) as { cloudRunners?: { mode?: string } }
const runnerRecords = (): string[] => existsSync(join(config, 'host', 'runners')) ? readdirSync(join(config, 'host', 'runners')).filter(name => name.endsWith('.json')) : []
const resultsIn = (body: unknown): string[] => ((body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => Array.isArray(message.content) ? (message.content as Block[]).filter(block => block.type === 'tool_result').map(block => typeof block.content === 'string' ? block.content : (block.content as Block[]).map(part => part.text ?? '').join('')) : [])
const toolResults = (): string[] => fixture.messageRequests().flatMap(request => resultsIn(request.body))
const resultHolding = (needle: string): string => toolResults().find(text => text.includes(needle)) ?? ''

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
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', ANTHROPIC_BASE_URL: fixture.url, MERCURY_CONFIG_DIR: config, MERCURY_CREDENTIAL_STORE: 'file', BROWSER: '/usr/bin/true', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_LIVE_GLYPHS: '0', MERCURY_LIVE_CLOCK: '0', NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }

  const granted = (async (): Promise<{ status: number | null; stdout: string }> => {
    const end = Date.now() + 240_000
    while (!fixture.messageRequests().some(request => JSON.stringify(request.body).includes(READY_ASK))) {
      if (Date.now() > end) return { status: null, stdout: 'the session was never told CI is set up' }
      await new Promise(tick => setTimeout(tick, 200))
    }
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ ...settings(), environment: { values: { KNOCK, FORGE, FAKE_DAEMON } } }))
    const ran = await box.mercury('run', '--mode', 'sovereign', OTHER)
    return { status: ran.status, stdout: ran.stdout + ran.stderr }
  })()

  let leftovers = 'not read'
  const stopped = (async (): Promise<void> => {
    const end = Date.now() + 300_000
    while (Date.now() < end && !fixture.messageRequests().some(request => JSON.stringify(request.body).includes('one-run-used-up'))) await new Promise(tick => setTimeout(tick, 200))
    leftovers = await box.sh('ls -d /tmp/mercury-* 2>/dev/null; ps -eo args= | grep "ci.sh" | grep -v grep; true')
    spawnSync('docker', ['stop', '-t', '1', box.container], { stdio: 'ignore' })
  })()

  const out = join(box.work, 'panel.json'), cfg = join(box.work, 'panel.cfg.json'), trace = join(box.work, 'submit-trace.jsonl')
  const sends: Send[] = [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' },
    gate('? for shortcuts', 'hello\r'),
    gate('FIRST-REPLY', 'try a run\r'),
    gate('NO-GRANT-SEEN', '/cloud\r'),
    gate('MY COMPUTERS', '', 'panel'),
    gate('MY COMPUTERS', DOWN.repeat(7)),
    gate('↵ attach a key', '\r'),
    gate('Paste your Vast.ai API key', SHORT, 'key-card'),
    gate('*'.repeat(SHORT.length), CANARY.slice(SHORT.length), 'key-short'),
    gate(MASKED, ESC, 'key-typed'),
    { ...gate('? for shortcuts', '/cloud\r'), awaitPattern: '(?s)\\A(?!.*Mercury · cloud)' },
    gate('↵ set it up', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    gate('Your yes', DOWN),
    gate('› Yes · turn them on', '\r'),
    gate('This project’s CI', DOWN, 'profile'),
    gate('› Save it and go on', '\r'),
    gate('Which machine?', DOWN),
    gate('› box:proof', '\r'),
    gate('How many runs may this session start?', '\x7f2\r', 'runs'),
    gate('Grant this session CI runs', DOWN, 'grant'),
    gate('› Grant 2 runs on box:proof', '\r'),
    gate('CI is set up for this session on box:proof', ESC, 'set-up'),
    gate('CI-READY-LINE', 'run the CI\r'),
    gate('RUN-REPORTED', 'change the profile and run\r'),
    gate('TAMPER-SEEN', 'run it again\r'),
    gate('SECOND-RUN-ASKED', '/cloud\r'),
    { ...gate('RUNNERS', DOWN.repeat(3), 'running'), awaitPattern: 'ci run-[0-9a-f]{8}\\s+running' },
    gate('↵ follow it or stop it', '\r'),
    gate('Stop it now', DOWN.repeat(2)),
    gate('› Stop it now', '\r'),
    { ...gate('runner stopped', ESC, 'stopped'), awaitPattern: 'ci run-[0-9a-f]{8}\\s+stopped' },
    gate('AGAIN-REPORTED', 'and once more\r'),
    gate('THIRD-SEEN', 'with flags\r'),
    gate('FLAGS-SEEN', '/cloud\r'),
    gate('0 of 2 runs left', DOWN.repeat(4), 'after'),
    gate('↵ read its log', '\r'),
    gate('Read its log', DOWN),
    gate('› Read its log', '\r'),
    gate('Its log again: mercury cloud logs run-', ESC, 'log'),
    gate('Read its log', ESC),
    { ...gate('? for shortcuts', '/cloud\r'), awaitPattern: '(?s)\\A(?!.*Mercury · cloud)' },
    gate('0 of 2 runs left', DOWN),
    gate('↵ start one', '\r'),
    gate('Which machine?', DOWN),
    gate('› box:proof', '\r'),
    gate('What should the agent do?', `${TASK}\r`),
    gate('Model for the agent', '\r'),
    gate('Model budget, in USD', '\r'),
    gate('Start this agent', DOWN, 'agent-card'),
    gate('› Start the agent', '\r'),
    gate('The agent is running on box:proof', ESC, 'agent-started'),
    gate('AGENT-RUNNING-LINE', '/cloud\r'),
    { requireAwait: true, awaitText: 'RUNNERS', awaitPattern: 'agent run-[0-9a-f]{8}\\s+running\\s+\\S+\\s+(?:under \\$0\\.01|~\\$0\\.00)', data: '\x15', repeatEveryTicks: 5, mark: 'agent-running' },
    gate('RUNNERS', ESC),
    gate('AGENT-ENDED-LINE', '/cloud\r'),
    { ...gate('RUNNERS', '\r', 'agent-after'), awaitPattern: 'agent run-[0-9a-f]{8}\\s+completed' },
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    gate('CI for this session', DOWN, 'standing'),
    gate('› Set it up again', '\r'),
    gate('Which machine?', '\r'),
    gate('How many runs may this session start?', '\x7f1\r'),
    gate('Grant this session CI runs', DOWN),
    gate('› Grant 1 run on box:proof', '\r'),
    gate('CI is set up for this session on box:proof', ESC),
    gate('ONE-READY-LINE', 'one-run-go\r'),
    gate('ONE-RUN-REPORTED', 'one-run-used-up\r'),
    gate('ONE-USED-UP-SEEN', '/cloud\r'),
    gate('0 of 1 run left', '\r'),
    gate('› Let the agent handle it', DOWN),
    gate('› Manual setup', '\r'),
    gate('CI for this session', DOWN),
    gate('› Set it up again', '\r'),
    gate('Which machine?', '\r'),
    gate('nothing was granted', '', 'unreachable'),
  ]
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 50, total: 1500, sends, readyText: 'nothing was granted', readySettleTicks: 3, stableTicks: 3, out }))
  const engine = spawn(driver.python, [captureEngineEntry(driver, REPO), cfg], { env: { ...env, MERCURY_SUBMIT_TRACE: trace }, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  engine.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const wall = setTimeout(() => { stderr += '\nthe capture wall was reached; the engine was killed'; engine.kill('SIGKILL') }, vshotBudgetMs(420_000))
  const status = await new Promise<number | null>(done => engine.on('exit', code => { clearTimeout(wall); done(code) }))
  reapDaemonFoldersSync([config])
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid; sendReceipts?: Array<{ ts: number }> } : null
  const marks = new Map(captured?.marks?.map(mark => [mark.label, textOf(mark.grid)]) ?? [])
  if (FRAMES) {
    mkdirSync(FRAMES, { recursive: true })
    for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${mark}.txt`), text + '\n')
    if (captured?.grid) writeFileSync(join(FRAMES, 'last.txt'), textOf(captured.grid) + '\n')
  }
  const other = await granted
  await stopped
  const frame = (name: string): string => marks.get(name) ?? ''

  const whereTheLastWriteWent = (): string => {
    const receipts = captured?.sendReceipts ?? []
    const written = receipts.at(-1)
    if (written === undefined) return 'the drive wrote nothing'
    const wrote = String(sends[receipts.length - 1]!.data ?? '')
    const digest = createHash('sha256').update(wrote.replace(/\r$/, '')).digest('hex').slice(0, 8)
    const traced = (existsSync(trace) ? readFileSync(trace, 'utf8') : '').split('\n').filter(Boolean).map(row => JSON.parse(row) as { at: number; site: string; len: number; digest: string })
    const after = traced.filter(row => row.at >= written.ts)
    const submits = after.filter(row => row.site === 'repl-onSubmit')
    const submitted = submits.some(row => row.digest === digest) ? 'the composer submitted it' : submits.length > 0 ? `the composer submitted ${submits.map(row => `${row.len} characters`).join(' and ')}, not this line` : 'no submit ran'
    const delivered = after.some(row => row.site === 'connector-deliver' && row.digest === digest) ? 'the connector delivered it' : 'the connector delivered nothing of it'
    const composer = (captured?.grid ? textOf(captured.grid) : '').split('\n').filter(row => row.includes('❯')).pop()?.replace(/[│\s]+/g, ' ').trim() ?? 'no composer row'
    const rows = after.slice(-8).map(({ at, site, len, digest: of, ...rest }) => `${site} +${at - written.ts} ms, ${len} characters ${of} ${JSON.stringify(rest)}`)
    return `write ${receipts.length} of ${sends.length} was ${JSON.stringify(wrote)} (digest ${digest}): after it ${submitted} and ${delivered}; the composer on the last frame reads ${JSON.stringify(composer)}; the submit trace after that write, ${after.length} of ${traced.length} rows: ${rows.join(' | ') || 'none'}`
  }
  check('every key was delivered on the product’s own words', status === 0, status === 0 ? '' : `${whereTheLastWriteWent()} · ${stderr.slice(-900)} · a gate text never painted; rerun with --frames <dir> and read last.txt`)
  check('/cloud opens the panel: START with CI then Agent, RUNNERS, MY COMPUTERS with the saved box, MODAL and VAST.AI each saying what it rents and that no key is attached, MODE off', ['START · mode off', 'CI ', 'Agent ', 'RUNNERS · none yet', 'MY COMPUTERS · 1 Linux machine over SSH', 'proof', 'MODAL · no token — ↵ attaches one · rents a sandbox', 'VAST.AI · no key — ↵ attaches one · rents a machine', 'MODE · off'].every(words => frame('panel').includes(words)) && frame('panel').indexOf('CI ') < frame('panel').indexOf('Agent '), frame('panel'))
  const refusedFirst = resultHolding('no cloud CI grant')
  check('before any grant, mercury cloud ci from the session’s own shell is refused in words that name /cloud', refusedFirst.includes('The operator opens /cloud and chooses the CI row'), toolResults())
  const everywhere = [JSON.stringify(fixture.messageRequests().map(request => request.body)), spawnSync('grep', ['-rl', CANARY, config, home, repo], { encoding: 'utf8' }).stdout.trim()].join('')
  check('the key card says what to paste, where to make one, where it is kept and that it stays out of the conversation; it names no other command and says how to leave once, in the foot', ['Paste your Vast.ai API key', 'Create one at https://cloud.vast.ai/manage-keys/', 'kept on this computer in a file only you can read', 'It never enters the conversation', 'Linking it rents nothing and grants no session anything', '↵ continue · esc closes'].every(words => frame('key-card').replace(/[│\s]+/g, ' ').includes(words)) && !frame('key-card').includes('/llmhost') && frame('key-card').split('esc closes').length === 2, frame('key-card'))
  check('nineteen characters typed into the panel’s key card show as nineteen stars and nothing of them', frame('key-short').includes('*'.repeat(SHORT.length)) && !frame('key-short').includes(SHORT), frame('key-short'))
  check('a key typed into the panel’s key card is masked on screen but for its last four characters, and is in no request to the model and no file of the home or the project', frame('key-typed').includes(MASKED) && !frame('key-typed').includes(CANARY) && !everywhere.includes(CANARY), frame('key-typed'))
  check('choosing the CI row turns runners on by his keypress: the user setting reads ask', settings().cloudRunners?.mode === 'ask', settings())
  const saved = existsSync(join(repo, '.mercury', 'cloud-ci.json')) ? JSON.parse(readFileSync(join(repo, '.mercury', 'cloud-ci.json'), 'utf8')) as { command?: string; shards?: { total?: number } } : {}
  check('the project’s CI is shown for a yes and saved in the project as data: the command from the workflow, its shard flag mapped onto CI_SHARD_INDEX', frame('profile').includes('COMMAND · sh ci.sh $((CI_SHARD_INDEX + 1)) 2') && frame('profile').includes('SHARDS · 2') && saved.command === 'sh ci.sh $((CI_SHARD_INDEX + 1)) 2' && saved.shards?.total === 2, { frame: frame('profile'), saved })
  check('the grant card is the card mercury cloud ci shows for that start, what is sent, who sees it, what it bills and what ends it, with what the session may do and how to stop a run after it', ['Run on box:proof · sh -ec', '2 parts, 2 at a time', 'SENDS · every file of this commit', 'SEEN BY · whoever runs box:proof', 'BILLS · nothing new', 'ENDS · when the command ends', 'GRANTS · this session may start it 2 times', 'STOP · a run under RUNNERS here', 'Nothing is rented now'].every(words => frame('grant').replace(/\s+/g, ' ').includes(words)), frame('grant'))
  const worded = (mark: string): string => frame(mark).replace(/[│\s]+/g, ' ')
  check('the card that asks for the count says what a run is and which asks use one, and the grant card says that a failed start counts, that no key goes to the session, and that starts are counted and dollars are not', ['A run is one start of the saved command on box:proof', 'A start that fails uses one; an ask that is refused uses none'].every(words => worded('runs').includes(words)) && ['a start that fails counts, an ask that is refused does not', 'KEYS · none goes to the session · it asks this window with mercury cloud ci', 'DOLLARS · this grant counts starts, not dollars', 'there is no total budget'].every(words => worded('grant').includes(words)), { runs: frame('runs'), grant: frame('grant') })
  check('the card of a grant that stands shows the machine, what bounds each start, the starts left, how the session asks, and that an ask from another chat, window or terminal starts nothing', ['box:proof · 0 of 2 runs left', 'EACH START · 2 parts · up to 60 min · rents nothing', 'USE · ask for a run in this chat · the session runs mercury cloud ci with nothing after it', 'ELSEWHERE · a grant serves the chat it was given in', 'open /cloud in the chat that should run CI', 'Take the grant back'].every(words => worded('standing').includes(words)), frame('standing'))
  const note = fixture.messageRequests().map(request => JSON.stringify(request.body)).find(body => body.includes(READY_ASK)) ?? ''
  const noteText = /Action: run [^"]*?start nothing now\./.exec(note.replaceAll('\\n', '\n'))?.[0] ?? ''
  check(`the machine is checked over SSH before the grant and its first connection names the host key saved, then the session is told once, in ${tokens(noteText)} tokens: the one action, what it runs and what comes back; and the model answers that CI is ready`, noteText.includes('mercury cloud ci') && noteText.includes('box:proof, 2 runs') && tokens(noteText) < 200 && /First connection to 127\.0\.0\.1 port \d+ · its host key is saved · ED25519/.test(frame('set-up')) && frame('set-up').includes('box:proof answers · it is Linux and has') && frame('set-up').includes('CI is set up for this session on box:proof'), { note: noteText || note.slice(0, 600), frame: frame('set-up') })
  const report = resultHolding('· log: ')
  if (FRAMES) writeFileSync(join(FRAMES, 'report.txt'), `${noteText}\n----\n${report}\n`)
  const logPath = /· log: (\S+\.log)/.exec(report)?.[1] ?? ''
  const log = logPath && existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  check(`asked in the chat, the model’s bare mercury cloud ci runs the saved command on the granted box and returns ${report.split('\n').length} lines, ${tokens(report)} tokens: each part’s verdict, the failing test and its last lines, the log’s path`, report.includes('CI started on box:proof · runner run-') && report.includes('shard 1/2: pass (exit 0)') && report.includes('shard 2/2: fail (exit 1)') && report.includes('tests/alpha.test.ts') && report.includes('expected 4, got 5') && report.split('\n').length <= 40, report)
  check('no log is streamed into the conversation: the 600 lines the run printed are in the log file alone', !toolResults().some(text => text.includes('noise line 150')) && log.includes('noise line 150 of part 1') && log.includes('noise line 150 of part 2'), { logPath, log: log.slice(0, 300) })
  check('a profile the session’s shell changed after the grant starts nothing: the grant holds the profile he read', resultHolding('changed after the operator granted').includes('chooses the CI row in /cloud again'), toolResults().slice(-4))
  check('the grant is two runs: the second runs and a third is refused in words that name /cloud, and a used-up one-run grant says its one run was started', new Set(toolResults().filter(text => text.includes('· log: '))).size === 3 && resultHolding('all 2 of its runs were started').includes('The operator chooses the CI row in /cloud to grant more') && resultHolding('its one run was started').includes('This session’s CI grant is used up: its one run was started.'), toolResults().slice(-5))
  check('mercury cloud ci with flags from the session’s shell is refused as before the panel existed', resultHolding('needs your own yes').includes('Mercury tool shell'), toolResults().slice(-2))
  const elsewhere = fixture.messageRequests().filter(request => JSON.stringify(request.body).includes(OTHER)).flatMap(request => resultsIn(request.body)).at(-1) ?? ''
  check('another session of this home, asking while the grant is live, is refused: the grant names its session', other.status === 0 && elsewhere.includes('This session has no cloud CI grant'), { other, elsewhere })
  check('that session’s shell, writing a session record that names its own shell as a process of the granted session, then asking as the granted session, is told the grant is another session’s: the session of the asker is the daemon’s own knowledge, never a file', /FORGED-RECORD [0-9a-f-]{36}[\s\S]*This cloud CI grant is another Mercury session’s/.test(elsewhere), elsewhere)
  check('that session’s shell, pointing daemon.json at a listener of its own that names it a process of the granted session, is told the grant is another session’s: the window holding the grant asks only the daemon that hosts its session, checked by the system, and the listener is never asked', /FAKE-DAEMON-RUN heard=\[[^\]]*\] said=This cloud CI grant is another Mercury session’s/.test(elsewhere) && !/FAKE-DAEMON-RUN heard=\[[^\]]*process-session/.test(elsewhere), elsewhere)
  check('that session’s shell, knocking on the granted session’s socket as itself and as each recorded session’s process, is told the grant is another session’s, and no run starts', elsewhere.includes('KNOCK-OWN: {"say":"This cloud CI grant is another Mercury session’s') && elsewhere.includes('KNOCK-AS-HOLDER: {"say":"This cloud CI grant is another Mercury session’s') && !elsewhere.includes('CI started') && !elsewhere.includes('"exit":0'), elsewhere)
  const stoppedRun = toolResults().find(text => text.includes('· log: ') && text !== report) ?? ''
  check('while the second run holds, RUNNERS lists it running, and Stop it now from the panel ends it: the box is left clean and the model is told the run was stopped without teardown tail', /ci run-[0-9a-f]{8}\s+running/.test(frame('running')) && frame('stopped').includes('runner stopped · Mercury’s folder and its processes are removed') && stoppedRun.includes('CI stopped (') && stoppedRun.includes('incomplete (operator)') && stoppedRun.includes('The operator stopped this run.') && !stoppedRun.includes('part 1 holds') && !stoppedRun.includes('exit 255') && !stoppedRun.includes('Host key verification failed') && leftovers === '', { stopped: frame('stopped'), stoppedRun, leftovers })
  check('the panel then lists both runs under RUNNERS with their state, and CI with no run left telling the operator to choose the row to grant more', /ci run-[0-9a-f-]{8}\s+failed/.test(frame('after')) && /ci run-[0-9a-f-]{8}\s+stopped/.test(frame('after')) && frame('after').includes('0 of 2 runs left · choose this row to grant more'), frame('after'))
  check('the runner’s log opens in the panel at its end', frame('log').includes('box:proof · 1 of 2 parts passed') && frame('log').includes('Its log again: mercury cloud logs run-'), frame('log'))
  const card = frame('agent-card').replace(/\s+/g, ' ')
  check('the Agent row shows the task, what is sent, that no key goes there, the model budget and what returns, before he confirms', [`Start an agent on box:proof · ${TASK}`, 'SENDS · every file of this commit', 'RUNS · without permission prompts', 'no key or sign-in goes there', 'no new call once they have cost $5', 'RETURNS · its commits as refs/mercury/cloud/<runner>/head'].every(words => card.includes(words)), frame('agent-card'))
  const runner = /The operator started a cloud agent from \/cloud: runner (run-[0-9a-f-]{36})/.exec(JSON.stringify(fixture.messageRequests().map(request => request.body)))?.[1] ?? ''
  const returned = runner ? spawnSync('git', ['log', '--format=%s', '-1', `refs/mercury/cloud/${runner}/head`], { cwd: repo, encoding: 'utf8' }).stdout.trim() : ''
  check('his Enter starts the agent from the panel: it runs on the box with its model calls made here, a sub-cent spend reads under $0.01 while it runs, its commit comes back as a ref, and the session is told when it starts and ends', runner !== '' && returned === 'agent' && frame('agent-started').includes('The agent is running on box:proof') && frame('agent-running').includes('under $0.01') && !frame('agent-running').includes('~$0.00') && fixture.messageRequests().some(request => JSON.stringify(request.body).includes(`The cloud agent ${runner} the operator started from /cloud has ended`)), { runner, returned, frame: frame('agent-started'), running: frame('agent-running') })
  check('RUNNERS lists the ended agent beside the two CI runs, and these four are every runner this home started', /agent run-[0-9a-f]{8}\s+completed/.test(frame('agent-after')) && (frame('agent-after').match(/ci run-[0-9a-f]{8}\s+(failed|stopped)/g) ?? []).length === 2 && runnerRecords().length === 4, { frame: frame('agent-after'), runners: runnerRecords() })
  const unreachable = frame('unreachable').replace(/\s+/g, ' ')
  check('with the box stopped, choosing CI again grants nothing and says the machine does not answer; the earlier grant stands as it was', unreachable.includes('box:proof · no answer from 127.0.0.1 port') && unreachable.includes('nothing was granted · fix it and choose CI again') && unreachable.includes('0 of 1 run left'), frame('unreachable'))
} finally {
  await fixture.close()
  await box.close()
}

console.log(failures === 0 ? '✅ cloud panel: the CI row grants the session one bounded action that nothing the model runs makes or widens, and the Agent row starts an agent on his Enter' : `❌ cloud panel: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
