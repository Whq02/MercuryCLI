#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureDriverOrExit, captureEngineEntry, resolveCaptureArgv0, vshotBudgetMs, vshotBudgetScale } from '../lib/captureDriver.ts'
import { FIXTURE_API_KEY, seedFirstRun } from '../lib/firstRunSeed.ts'
import { startFixtureApi } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIST = join(REPO, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const driver = captureDriverOrExit()
const ENGINE = captureEngineEntry(driver, REPO)
const PYTHON = driver.python
const NODE = resolveCaptureArgv0(nodeBinPath(), driver)

type Grid = Array<Array<{ c?: string }>>
type CaptureOutput = {
  grid?: Grid
  marks?: Array<{ label: string; atTick: number; grid: Grid }>
  sendReceipts?: Array<{ atTick: number; ts: number }>
  endReason?: string
}
type SpawnEvent = { event: string; pid: number; at: number }

const textOf = (grid: Grid | undefined): string =>
  (grid ?? [])
    .map(row => row.map(cell => cell.c ?? ' ').join('').trimEnd())
    .join('\n')

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
function section(title: string): void {
  console.log(`\n${'─'.repeat(76)}\n${title}\n${'─'.repeat(76)}`)
}

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'daemon-start-wait-')))
const PRELOAD = join(SCRATCH, 'daemon-boot-seam.cjs')
writeFileSync(
  PRELOAD,
  [
    "if (process.argv.includes('daemon') && process.argv.includes('run')) {",
    "  const fs = require('node:fs')",
    '  const log = process.env.PROOF_SPAWN_LOG',
    "  const note = event => { if (log) fs.appendFileSync(log, JSON.stringify({ event, pid: process.pid, at: Date.now() }) + '\\n') }",
    "  note('entered')",
    "  const holdMs = Number(process.env.PROOF_DAEMON_HOLD_MS || '0')",
    '  if (holdMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs)',
    '  const exitCode = process.env.PROOF_DAEMON_EXIT_CODE',
    "  if (exitCode !== undefined && exitCode !== '') {",
    "    const line = process.env.PROOF_DAEMON_EXIT_LINE || 'daemon boot failure fixture'",
    "    process.stderr.write(line + '\\n')",
    "    note('exiting')",
    '    process.exit(Number(exitCode))',
    '  }',
    "  note('hold-done')",
    '}',
    '',
  ].join('\n'),
)

function readSpawnEvents(path: string): SpawnEvent[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as SpawnEvent)
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function cleanBaseEnv(home: string, apiUrl: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^MERCURY_|_API_KEY$|TOKEN|^ANTHROPIC_|^CI$|^NODE_ENV$|^NODE_OPTIONS$/.test(key)) delete env[key]
  }
  const reqArg = PRELOAD.includes(' ') ? `--require "${PRELOAD}"` : `--require ${PRELOAD}`
  return {
    ...env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_FULLSCREEN: '1',
    MERCURY_PARTY: '0',
    MERCURY_CACHE_CLOCK: '0',
    MERCURY_TERMINAL_TITLE: '0',
    MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    MERCURY_NPM_REGISTRY_BASE: 'http://127.0.0.1:9',
    MERCURY_MODEL: 'claude-opus-4-8',
    MERCURY_VSHOT_BUDGET_SCALE: String(vshotBudgetScale()),
    ANTHROPIC_API_KEY: FIXTURE_API_KEY,
    ANTHROPIC_BASE_URL: apiUrl,
    TERM: 'xterm-256color',
    NODE_OPTIONS: reqArg,
    ...extra,
  }
}

function stopDaemon(home: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, MERCURY_CONFIG_DIR: home }
  for (const key of ['MERCURY_HOME', 'MERCURY_DAEMON_DIR', 'MERCURY_DAEMON_OWNER_PID', 'MERCURY_DAEMON_OWNER_FD', 'NODE_OPTIONS']) delete env[key]
  spawnSync(NODE, [DIST, 'daemon', 'stop'], { env, timeout: 15_000, stdio: 'pipe', windowsHide: true })
}

async function runCapture(opts: {
  name: string
  dir: string
  cwd: string
  env: NodeJS.ProcessEnv
  total: number
  sends: Array<Record<string, unknown>>
  readyText: string | string[]
  readyPeer?: string
  budgetMs: number
}): Promise<{ code: number | null; text: string; capture: CaptureOutput; frame: (label?: string) => string }> {
  const captureOf = (name: string) => join(opts.dir, `${name}-capture.json`)
  const output = captureOf(opts.name)
  const config = join(opts.dir, `${opts.name}-config.json`)
  writeFileSync(
    config,
    JSON.stringify({
      argv: [NODE, DIST],
      cwd: opts.cwd,
      cols: 120,
      rows: 40,
      out: output,
      total: opts.total,
      sends: opts.sends,
      readyText: opts.readyText,
      readyPeer: opts.readyPeer === undefined ? undefined : captureOf(opts.readyPeer),
    }),
  )
  const ran = await new Promise<{ code: number | null; text: string }>(done => {
    const child = spawn(PYTHON, [ENGINE, config], { cwd: REPO, env: opts.env, windowsHide: true })
    let text = ''
    child.stdout.on('data', chunk => {
      text += String(chunk)
    })
    child.stderr.on('data', chunk => {
      text += String(chunk)
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), vshotBudgetMs(opts.budgetMs))
    child.on('close', code => {
      clearTimeout(timer)
      done({ code, text })
    })
  })
  const capture = existsSync(output) ? (JSON.parse(readFileSync(output, 'utf8')) as CaptureOutput) : {}
  const marks = new Map((capture.marks ?? []).map(mark => [mark.label, textOf(mark.grid)] as const))
  return {
    code: ran.code,
    text: ran.text,
    capture,
    frame: (label?: string) => (label === undefined ? textOf(capture.grid) : (marks.get(label) ?? '')),
  }
}

try {
  section('§1 — daemon boot held back 20 s: shows live wait progress after 2 s and succeeds where 10 s count failed')
  {
    const legDir = join(SCRATCH, 'leg1')
    const home = join(legDir, 'home')
    const work = join(legDir, 'work')
    for (const d of [legDir, home, work]) mkdirSync(d, { recursive: true })
    seedFirstRun(home, [work])
    const spawnLog = join(legDir, 'spawns.jsonl')
    const api = await startFixtureApi([{ kind: 'text', text: 'HELD_START_20S_OK' }])
    try {
      const env = cleanBaseEnv(home, api.url, {
        MERCURY_DAEMON_PERSIST: '1',
        PROOF_DAEMON_HOLD_MS: '20000',
        PROOF_SPAWN_LOG: spawnLog,
      })
      const run = await runCapture({
        name: 'leg1',
        dir: legDir,
        cwd: work,
        env,
        total: 350,
        budgetMs: 90_000,
        sends: [
          { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 3, data: '\r', mark: 'boot-menu' },
          { awaitText: 'starting the daemon', requireAwait: true, awaitSettleTicks: 2, data: '', mark: 'wait-notice' },
          { awaitText: 'waited', requireAwait: true, awaitSettleTicks: 2, data: 'hello', mark: 'typed-during-wait' },
          { afterPrevTicks: 3, data: '\r', mark: 'sent-during-wait' },
        ],
        readyText: 'HELD_START_20S_OK',
      })
      const spawns = readSpawnEvents(spawnLog)
      const entered = spawns.filter(e => e.event === 'entered')
      const waitFrame = run.frame('wait-notice')
      const finalFrame = run.frame()
      const daemonState = readJson(join(home, 'daemon', 'daemon.json'))
      check('20 s held daemon start completes and delivers the turn (red on 10 s ladder)', run.code === 0 && finalFrame.includes('HELD_START_20S_OK'), `code=${run.code} end=${run.capture.endReason} final=${finalFrame.slice(-300)} err=${run.text.slice(-300)}`)
      check('wait longer than 2 s shows what it waits for and how long it waited', /starting the daemon \(pid \d+\) — waited \d+s/.test(waitFrame), waitFrame.slice(-300))
      check('only one daemon process was spawned for the held start', entered.length === 1 && daemonState?.pid === entered[0]?.pid, `entered=${JSON.stringify(entered)} statePid=${String(daemonState?.pid)}`)
      check('daemon.starting.lock is removed once the daemon is usable', !existsSync(join(home, 'daemon', 'daemon.starting.lock')), 'daemon.starting.lock still present')
    } finally {
      stopDaemon(home)
      await api.close()
    }
  }

  section('§2 — daemon exiting during boot fails within 1 s of exit, naming exit code and last logged line')
  {
    const legDir = join(SCRATCH, 'leg2')
    const home = join(legDir, 'home')
    const work = join(legDir, 'work')
    for (const d of [legDir, home, work]) mkdirSync(d, { recursive: true })
    seedFirstRun(home, [work])
    const spawnLog = join(legDir, 'spawns.jsonl')
    const api = await startFixtureApi([])
    try {
      const env = cleanBaseEnv(home, api.url, {
        PROOF_DAEMON_HOLD_MS: '1500',
        PROOF_DAEMON_EXIT_CODE: '42',
        PROOF_DAEMON_EXIT_LINE: 'boom-at-boot-forensics: config store locked',
        PROOF_SPAWN_LOG: spawnLog,
      })
      const run = await runCapture({
        name: 'leg2',
        dir: legDir,
        cwd: work,
        env,
        total: 150,
        budgetMs: 45_000,
        sends: [
          { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 3, data: '\r', mark: 'boot-menu' },
          { awaitText: 'exited with code 42', requireAwait: true, awaitSettleTicks: 0, data: '', mark: 'exit-failure' },
        ],
        readyText: 'exited with code 42',
      })
      const spawns = readSpawnEvents(spawnLog)
      const exiting = spawns.filter(e => e.event === 'exiting').at(-1)
      const receiptTs = run.capture.sendReceipts?.[1]?.ts
      const reactionMs = exiting !== undefined && receiptTs !== undefined ? receiptTs - exiting.at : null
      const failFrame = run.frame('exit-failure')
      check('crashed daemon surfaces failure naming exit code 42 and last log line', run.code === 0 && failFrame.includes('exited with code 42') && failFrame.includes('boom-at-boot-forensics'), `code=${run.code} frame=${failFrame.slice(-400)} err=${run.text.slice(-300)}`)
      check(`failure lands within 1 s of the daemon exiting (${String(reactionMs)} ms, not waiting out the limit)`, reactionMs !== null && reactionMs < 1_000, `reactionMs=${String(reactionMs)} spawns=${JSON.stringify(spawns)}`)
      check('daemon.starting.lock is removed after failed boot', !existsSync(join(home, 'daemon', 'daemon.starting.lock')), 'daemon.starting.lock still present')
    } finally {
      stopDaemon(home)
      await api.close()
    }
  }

  section('§3 — two clients started together during a held boot end on one daemon')
  {
    const legDir = join(SCRATCH, 'leg3')
    const home = join(legDir, 'home')
    const work = join(legDir, 'work')
    for (const d of [legDir, home, work]) mkdirSync(d, { recursive: true })
    seedFirstRun(home, [work])
    const spawnLog = join(legDir, 'spawns.jsonl')
    const api = await startFixtureApi([
      { kind: 'text', text: 'PAIR_SESSION_OK' },
      { kind: 'text', text: 'PAIR_SESSION_OK' },
    ])
    try {
      const env = cleanBaseEnv(home, api.url, {
        MERCURY_DAEMON_PERSIST: '1',
        PROOF_DAEMON_HOLD_MS: '6000',
        PROOF_SPAWN_LOG: spawnLog,
      })
      const clientSends = [
        { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 2, data: '\r', mark: 'boot-menu' },
        { afterPrevTicks: 10, data: 'hello', mark: 'typed' },
        { afterPrevTicks: 3, data: '\r', mark: 'sent' },
      ]
      const [c1, c2] = await Promise.all([
        runCapture({ name: 'c1', readyPeer: 'c2', dir: legDir, cwd: work, env, total: 250, budgetMs: 75_000, sends: clientSends, readyText: 'PAIR_SESSION_OK' }),
        runCapture({ name: 'c2', readyPeer: 'c1', dir: legDir, cwd: work, env, total: 250, budgetMs: 75_000, sends: clientSends, readyText: 'PAIR_SESSION_OK' }),
      ])
      const spawns = readSpawnEvents(spawnLog)
      const entered = spawns.filter(e => e.event === 'entered')
      const daemonState = readJson(join(home, 'daemon', 'daemon.json'))
      const workersObj = readJson(join(home, 'daemon', 'concourse-workers.json'))
      const workers = Object.values((workersObj?.workers as Record<string, unknown>) ?? {})
      check('both concurrent clients succeed during the held boot', c1.code === 0 && c2.code === 0 && c1.frame().includes('PAIR_SESSION_OK') && c2.frame().includes('PAIR_SESSION_OK'), `c1=${c1.code} (${c1.capture.endReason}) c2=${c2.code} (${c2.capture.endReason})`)
      check('exactly one daemon process was spawned across both clients', entered.length === 1 && daemonState?.pid === entered[0]?.pid, `entered=${JSON.stringify(entered)} statePid=${String(daemonState?.pid)}`)
      check('both sessions landed on that single daemon and start lock is clean', workers.length >= 2 && !existsSync(join(home, 'daemon', 'daemon.starting.lock')), `workers=${workers.length} lockExists=${existsSync(join(home, 'daemon', 'daemon.starting.lock'))}`)
    } finally {
      stopDaemon(home)
      await api.close()
    }
  }

  section('§4 — a receipt asked for while the daemon starts returns to the hint row when the wait line ends')
  {
    const legDir = join(SCRATCH, 'leg4')
    const home = join(legDir, 'home')
    const work = join(legDir, 'work')
    for (const d of [legDir, home, work]) mkdirSync(d, { recursive: true })
    seedFirstRun(home, [work])
    const api = await startFixtureApi([])
    const RECEIPT = 'Default provider set to DeepSeek'
    try {
      const env = cleanBaseEnv(home, api.url, { PROOF_DAEMON_HOLD_MS: '8000' })
      const run = await runCapture({
        name: 'leg4',
        dir: legDir,
        cwd: work,
        env,
        total: 150,
        budgetMs: 60_000,
        sends: [
          { awaitText: 'New Session', requireAwait: true, awaitSettleTicks: 3, data: '\r', mark: 'boot-menu' },
          { awaitText: 'starting the daemon', requireAwait: true, awaitSettleTicks: 1, data: '/defaultprovider deepseek\r', mark: 'asked-during-wait' },
          { afterPrevTicks: 10, data: '', mark: 'wait-holds-the-row' },
          { awaitText: RECEIPT, awaitPattern: RECEIPT, requireAwait: true, awaitSettleTicks: 2, data: '', mark: 'receipt-back' },
        ],
        readyText: RECEIPT,
      })
      const during = run.frame('wait-holds-the-row')
      const back = run.frame('receipt-back')
      check('two seconds after the command the wait line holds the hint row, not the receipt', /starting the daemon \(pid \d+\) — waited \d+s/.test(during) && !during.includes(RECEIPT), during.slice(-300))
      check('when the daemon is up the receipt of the command stands on the hint row and the wait line is gone', run.code === 0 && back.includes(RECEIPT) && !back.includes('starting the daemon'), `code=${run.code} end=${run.capture.endReason} final=${run.frame().slice(-300)} err=${run.text.slice(-300)}`)
    } finally {
      stopDaemon(home)
      await api.close()
    }
  }
} finally {
  removeScratch(SCRATCH)
}

console.log(`\n${'═'.repeat(76)}`)
if (failures === 0) console.log('✅ ALL DAEMON-START-WAIT PROOFS PASS')
else console.log(`❌ ${failures} DAEMON-START-WAIT PROOF(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
