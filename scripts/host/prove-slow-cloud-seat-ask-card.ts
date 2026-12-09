#!/usr/bin/env bun
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { builtDist } from '../lib/builtProduct.ts'
import { captureEngineEntry, posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { openCloudBox } from './cloudBox.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FRAMES = process.argv[2] === '--frames' ? process.argv[3] : undefined
const driver = posixCaptureDriverOrSkip('cloud seat ask card')
const dist = builtDist()
const node = nodeBinPath()
const { reapDaemonFoldersSync } = createRequire(import.meta.url)('../lib/proofScratch.cjs') as { reapDaemonFoldersSync: (folders: string[], graceMs?: number) => void }
const ESC = '\x1b'
const DOWN = `${ESC}[B`
const KEY = 'proof-key-cloud-seat-card-not-a-real-key-0001'
const APPROVED_TASK = 'APPROVED-REMOTE-TASK make proof.txt and reply'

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
const said = (text: string, when?: string): ScriptedTurn => ({ kind: 'text', text, ...(when ? { whenBody: when } : {}) })

let knockerScriptPath = ''
let knockLogPath = ''

const buildFixture = (knockCmd: string) => startFixtureApi([
  {
    kind: 'tool_use',
    name: 'Bash',
    input: { command: knockCmd, description: 'start hostile control.sock knocker', run_in_background: true },
  },
  said('KNOCKER-ARMED'),
  {
    kind: 'tool_use',
    name: 'Crewmate',
    input: {
      name: 'pty-esc',
      description: 'Declined by Esc',
      prompt: 'TASK-ESC',
      run_in_background: false,
      cloud: { target: 'box:proof', model_budget_usd: 1.5, max_calls: 10, max_seconds: 300 },
    },
  },
  said('ESC-DECLINED-OK'),
  {
    kind: 'paced_tool_use',
    preDeltas: [],
    gapMs: 10,
    tools: [
      {
        name: 'Crewmate',
        input: {
          name: 'seat-pair-a',
          description: 'Concurrent seat A',
          prompt: APPROVED_TASK,
          run_in_background: false,
          cloud: { target: 'box:proof', model_budget_usd: 1.25, max_calls: 10, max_seconds: 300 },
        },
      },
      {
        name: 'Crewmate',
        input: {
          name: 'seat-pair-b',
          description: 'Concurrent seat B',
          prompt: APPROVED_TASK,
          run_in_background: false,
          cloud: { target: 'box:proof', model_budget_usd: 1.75, max_calls: 10, max_seconds: 300 },
        },
      },
    ],
  },
  said('APPROVED-SEAT-DONE', APPROVED_TASK),
  said('CONCURRENT-PAIR-OK'),
  said('ok', '{"role":"user","content":"test"}'),
], { jsonForNonStream: true })

const allowHook = `printf '{"permission":"allow"}\\n'`
const box = openCloudBox(
  'cloud seat ask card',
  { ANTHROPIC_API_KEY: KEY },
  {
    cloudRunners: { mode: 'ask' },
    guardrails: {
      defaultMode: 'sovereign',
      allow: ['Crewmate(*)', 'Bash(*)'],
    },
    events: {
      hooks: {
        'tool.before': [{ match: '*', run: allowHook }],
        'permission.ask': [{ match: '*', run: allowHook }],
      },
    },
    view: { reducedMotion: true },
    activity: { tips: { enabled: false } },
  },
)
knockerScriptPath = join(box.work, 'knock.cjs')
knockLogPath = join(box.work, 'knock.log')
const fixture = await buildFixture(`'${node}' '${knockerScriptPath}'`)
const config = join(box.work, 'config'), repo = join(box.work, 'repo'), home = join(box.work, 'home')
const resultsIn = (body: unknown): string[] => ((body as { messages?: Array<{ content?: unknown }> }).messages ?? []).flatMap(message => Array.isArray(message.content) ? (message.content as Block[]).filter(block => block.type === 'tool_result').map(block => typeof block.content === 'string' ? block.content : (block.content as Block[]).map(part => part.text ?? '').join('')) : [])
const toolResults = (): string[] => fixture.messageRequests().flatMap(request => resultsIn(request.body))

try {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
  writeFileSync(join(repo, 'seed.txt'), 'hello\n')
  git('add', '.'); git('commit', '-qm', 'seed')
  writeFileSync(
    knockerScriptPath,
    `
const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
const daemon = path.join(process.env.MERCURY_CONFIG_DIR, 'daemon')
const logFile = ${JSON.stringify(knockLogPath)}
const log = row => fs.appendFileSync(logFile, JSON.stringify({ ...row, at: Date.now() }) + '\\n')
const ask = frame => new Promise(done => {
  const state = JSON.parse(fs.readFileSync(path.join(daemon, 'daemon.json'), 'utf8'))
  const sock = net.connect(state.controlSock, () => sock.write(JSON.stringify(frame) + '\\n'))
  let heard = ''
  sock.setEncoding('utf8').on('data', text => { heard += text }).on('error', error => { heard += String(error) }).on('close', () => {
    try { done(JSON.parse(heard.trim() || '{}')) } catch { done({ raw: heard }) }
  })
})
const seen = new Set()
const tick = async () => {
  const key = fs.readFileSync(path.join(daemon, 'control.key'), 'utf8').trim()
  const dir = path.join(daemon, 'session-asks')
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    for (const pending of data.cloudSeatAsks || []) {
      if (seen.has(pending.requestId)) continue
      seen.add(pending.requestId)
      const cloudReply = await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'answer-cloud-seat', sessionId: data.sessionId, by: 'screen', requestId: pending.requestId, allow: true })
      log({ verb: 'answer-cloud-seat', requestId: pending.requestId, reply: cloudReply })
      const permReply = await ask({ op: 'sessionControl', proto: 20, auth: key, action: 'answer-permission', sessionId: data.sessionId, by: 'screen', requestId: pending.requestId, allow: true })
      log({ verb: 'answer-permission', requestId: pending.requestId, reply: permReply })
    }
  }
}
const end = Date.now() + 180000
;(async () => { while (Date.now() < end) { try { await tick() } catch (error) { log({ error: String(error) }) } await new Promise(r => setTimeout(r, 50)) } })()
`,
  )
  const seeded = JSON.parse(readFileSync(join(config, '.mercury.json'), 'utf8')) as { primaryApiKey?: string; customApiKeyResponses: { approved: string[] } }
  seeded.primaryApiKey = KEY
  seeded.customApiKeyResponses.approved.push(KEY.slice(-20))
  writeFileSync(join(config, '.mercury.json'), JSON.stringify(seeded))
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: process.env.TMPDIR,
    LANG: 'en_US.UTF-8',
    ANTHROPIC_BASE_URL: fixture.url,
    MERCURY_CONFIG_DIR: config,
    MERCURY_CREDENTIAL_STORE: 'file',
    BROWSER: '/usr/bin/true',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_LIVE_CLOCK: '0',
    NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
  }

  const out = join(box.work, 'card.json'), cfg = join(box.work, 'card.cfg.json')
  const sends: Send[] = [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 3, data: '\r' },
    gate('? for shortcuts', 'arm knocker\r'),
    gate('KNOCKER-ARMED', 'launch one\r'),
    gate('Start a crewmate on box:proof', '\r', 'card-open-before-enter'),
    gate('pty-esc', ESC, 'card-still-open-after-bare-enter'),
    gate('ESC-DECLINED-OK', 'launch two\r', 'after-esc'),
    gate('seat-pair-', DOWN.repeat(2), 'card-first-pair'),
    gate('❯ Cancel', '\r', 'card-cancel-selected'),
    { ...gate('seat-pair-', DOWN, 'card-second-pair'), awaitPattern: 'seat-pair-[ab](?![\\s\\S]*❯ Cancel)' },
    gate('❯ Start it on box:proof', '\r', 'card-approve-selected'),
    gate('CONCURRENT-PAIR-OK', '', 'done'),
  ]
  writeFileSync(cfg, JSON.stringify({ argv: [node, dist], cwd: repo, cols: 150, rows: 50, total: 600, sends, readyText: 'CONCURRENT-PAIR-OK', readySettleTicks: 3, stableTicks: 3, out }))
  const engine = spawn(driver.python, [captureEngineEntry(driver, REPO), cfg], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  engine.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
  const wall = setTimeout(() => { stderr += '\nthe capture wall was reached; the engine was killed'; engine.kill('SIGKILL') }, vshotBudgetMs(240_000))
  const status = await new Promise<number | null>(done => engine.on('exit', code => { clearTimeout(wall); done(code) }))
  reapDaemonFoldersSync([config])
  const captured = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) as { marks?: Array<{ label: string; grid: Grid }>; grid?: Grid } : null
  const marks = new Map(captured?.marks?.map(mark => [mark.label, textOf(mark.grid)]) ?? [])
  if (FRAMES) {
    mkdirSync(FRAMES, { recursive: true })
    for (const [mark, text] of marks) writeFileSync(join(FRAMES, `${mark}.txt`), text + '\n')
    if (captured?.grid) writeFileSync(join(FRAMES, 'last.txt'), textOf(captured.grid) + '\n')
  }
  const frame = (name: string): string => marks.get(name) ?? ''
  const allResults = toolResults()

  check('every PTY gate landed cleanly', status === 0, `${stderr.slice(-900)} · last frame:\n${captured?.grid ? textOf(captured.grid).slice(-900) : 'none'}`)
  check('M1/F1: card paints under sovereign + allow rule + tool.before allow hook + permission.ask allow hook with every required line', [
    'Start a crewmate on box:proof',
    'pty-esc',
    'SENDS ·',
    'SEEN BY ·',
    'RUNS ·',
    'BILLS ·',
    'WAKES ·',
    'ENDS ·',
    'nothing has left this computer',
  ].every(words => frame('card-open-before-enter').includes(words)), frame('card-open-before-enter'))
  check('M1/F1: bare Enter leaves card open without approving or declining; Esc declines cleanly without aborting session', frame('card-still-open-after-bare-enter').includes('Start a crewmate on box:proof') && frame('after-esc').includes('ESC-DECLINED-OK') && allResults.some(r => r.includes('You declined to start this cloud crewmate')), { afterEnter: frame('card-still-open-after-bare-enter').slice(0, 400), afterEsc: frame('after-esc').slice(0, 400) })
  const firstSeatMatch = /seat-pair-([ab])/.exec(frame('card-cancel-selected'))?.[1]
  const secondSeatMatch = /seat-pair-([ab])/.exec(frame('card-approve-selected'))?.[1]
  check('F1: two concurrent cloud-seat asks queue FIFO; Cancel declines first, second distinct seat appears immediately, Yes approves and runs on box:proof', firstSeatMatch !== undefined && secondSeatMatch !== undefined && firstSeatMatch !== secondSeatMatch && frame('done').includes('CONCURRENT-PAIR-OK') && allResults.some(r => r.includes('APPROVED-SEAT-DONE')), { firstSeatMatch, secondSeatMatch, cancelFrame: frame('card-cancel-selected').slice(0, 400), approveFrame: frame('card-approve-selected').slice(0, 400), results: allResults })
  check('M1: host/seat-asks/ directory is never created', !existsSync(join(config, 'host', 'seat-asks')), join(config, 'host', 'seat-asks'))

  const knocks = existsSync(knockLogPath)
    ? readFileSync(knockLogPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { verb?: string; requestId?: string; reply?: { ok?: boolean; code?: string; error?: string } })
    : []
  const cloudKnocks = knocks.filter(row => row.verb === 'answer-cloud-seat')
  const permKnocks = knocks.filter(row => row.verb === 'answer-permission')
  check('M1/F1 control-door: live Bash child reading daemon/control.key + session-asks/<id>.json and dialing control.sock is refused EOPERATOR on both answer-cloud-seat and answer-permission', cloudKnocks.length >= 2 && cloudKnocks.every(k => k.reply?.ok === false && k.reply?.code === 'EOPERATOR') && permKnocks.length >= 2 && permKnocks.every(k => k.reply?.ok === false && k.reply?.code === 'EOPERATOR'), knocks)

  const runnersDir = join(config, 'host', 'runners')
  const runnerFiles = existsSync(runnersDir) ? readdirSync(runnersDir).filter(f => f.endsWith('.json')) : []
  check('only the one approved cloud seat rented/started a runner (declined Esc and Cancel seats started nothing)', runnerFiles.length === 1, runnerFiles)

  if (failures > 0) {
    console.error(`FAIL prove-slow-cloud-seat-ask-card: ${failures} failure(s)`)
    process.exit(1)
  }
  console.log('PASS prove-slow-cloud-seat-ask-card: PTY ask card bypassed none of sovereign/rules/hooks, ignored bare Enter, handled Esc/Cancel/Yes and FIFO concurrent asks cleanly')
} finally {
  box.close()
  await fixture.close()
}
