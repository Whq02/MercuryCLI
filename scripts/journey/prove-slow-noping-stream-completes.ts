#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'

const driver = posixCaptureDriverOrSkip('noping-stream-completes')
const REPO = path.resolve(import.meta.dir, '../..')
const DIST = path.join(REPO, 'dist/mercury.mjs')
const VSHOT = path.join(REPO, 'scripts/ui/vshot.py')
const BUN = process.env.BUN || Bun.which('bun') || process.execPath

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}

if (!existsSync(DIST)) {
  console.log('FAIL dist/mercury.mjs missing — run `bun run build.ts` first')
  process.exit(1)
}

const RUN_HOME = path.join(realpathSync(tmpdir()), `mercury-noping-${process.pid}`)
const FIXTURE_CWD = path.join(RUN_HOME, 'work')
const PROBE_KEY = 'sk-ant-noping-probe-key'
rmSync(RUN_HOME, { recursive: true, force: true })
mkdirSync(FIXTURE_CWD, { recursive: true })
writeFileSync(
  path.join(RUN_HOME, '.mercury.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    showCritter: true,
    lastOnboardingVersion: '99.0.0',
    numStartups: 10,
    theme: 'dark',
    projects: { [FIXTURE_CWD]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    customApiKeyResponses: { approved: [PROBE_KEY.slice(-20)], rejected: [] },
  }),
)
writeFileSync(path.join(RUN_HOME, 'settings.json'), JSON.stringify({}))

const captureFile = path.join(RUN_HOME, 'wire.jsonl')
writeFileSync(captureFile, '')
const fixture = spawn(BUN, ['run', path.join(import.meta.dir, 'noping-fixture-server.ts'), captureFile], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, FIXTURE_PORT: '0', FIXTURE_TPS: '40', FIXTURE_TTFB_MS: '350' },
})
const port = await new Promise<number>((resolve, reject) => {
  const killer = setTimeout(() => reject(new Error('fixture never printed PORT')), 15_000)
  let buffer = ''
  fixture.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const m = /PORT (\d+)/.exec(buffer)
    if (m) {
      clearTimeout(killer)
      resolve(Number(m[1]))
    }
  })
  fixture.on('exit', code => reject(new Error(`fixture exited early (${code})`)))
}).catch(err => {
  console.log(`FAIL ${String(err)}`)
  process.exit(1)
})
const base = `http://127.0.0.1:${port}`

const reap = (): void => {
  try {
    fixture.kill('SIGTERM')
  } catch {
  }
  if (failures === 0) {
    try {
      rmSync(RUN_HOME, { recursive: true, force: true })
    } catch {
    }
  } else {
    console.log(`[forensics] world kept: ${RUN_HOME}`)
  }
}
process.on('exit', reap)

console.log('============================================================')
console.log(' no-ping anthropic-dialect stream — completion on trial')
console.log('============================================================')

const out = path.join(RUN_HOME, 'grid.json')
const cfg = {
  argv: ['node', DIST],
  cwd: FIXTURE_CWD,
  sends: [
    { requireAwait: true, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 3, awaitSettleTicks: 2, data: '\r' },
    { requireAwait: true, minTick: 10, awaitText: '? for shortcuts', data: 'stream the plan\r' },
  ],
  readyText: ['re-arm it instantly', '? for shortcuts'],
  stableTicks: 6,
  total: 300,
  cols: 120,
  rows: 36,
  out,
}
const cfgPath = path.join(RUN_HOME, 'cfg.json')
writeFileSync(cfgPath, JSON.stringify(cfg))

const childEnv: NodeJS.ProcessEnv = {
  ...process.env,
  MERCURY_CONFIG_DIR: RUN_HOME,
  ANTHROPIC_API_KEY: PROBE_KEY,
  ANTHROPIC_BASE_URL: base,
  MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_BOOT_PREFLIGHT: '0',
  MERCURY_LIVE_GLYPHS: '0',
  MERCURY_CRITTER_GAZE: '0',
  MERCURY_TURN_RECEIPT: '0',
  MERCURY_VERIFY_EVIDENCE: '0',
  MERCURY_HEALTH_STATE_DIR: path.join(RUN_HOME, 'health-state'),
  MERCURY_DAEMON_DIR: path.join(RUN_HOME, 'daemon'),
  MERCURY_HOME: path.join(RUN_HOME, 'proof-home'),
}
delete childEnv.NODE_ENV
delete childEnv.ANTHROPIC_AUTH_TOKEN

const res = spawnSync(driver.python, [VSHOT, cfgPath], {
  encoding: 'utf-8',
  timeout: vshotBudgetMs(150_000),
  cwd: FIXTURE_CWD,
  env: childEnv,
})
let gridText = ''
if (existsSync(out)) {
  const payload = JSON.parse(readFileSync(out, 'utf8')) as { grid: Array<Array<{ c: string }>> }
  gridText = payload.grid.map(r => r.map(c => c.c || ' ').join('')).join('\n')
}

check(
  'N1 the final paragraph painted to its last line (no mid-paragraph freeze)',
  gridText.includes('re-arm it instantly'),
  `vshot status=${res.status}\n${gridText.split('\n').slice(-14).join('\n')}`,
)
check(
  'N2 the turn settled — no wedged interrupt lift',
  res.status === 0 && gridText.includes('? for shortcuts') && !/esc to interrupt|esc interrupt/i.test(gridText),
  gridText.split('\n').slice(-6).join('\n'),
)

console.log(failures === 0 ? '\nprove-noping-stream-completes: ALL LAWS HOLD' : `\nprove-noping-stream-completes: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
