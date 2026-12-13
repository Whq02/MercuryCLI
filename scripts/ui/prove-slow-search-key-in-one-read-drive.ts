#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'

const driver = posixCaptureDriverOrSkip('search-key-in-one-read-drive')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = join(ROOT, 'dist', 'mercury.mjs')
const VSHOT = join(import.meta.dir, 'vshot.py')
const ENTER = '\r'
const ESC = '\x1b'
const HINT = 'what to change: handleInput in src/screen/renderer/elements/AppInputLoop.ts must hand a "/" that begins a run of typed keys to the screen on its own, and let the screen take it before the keys after it, as when the keys come one at a time'

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ' — ' + detail.slice(0, 900) : ''}`)
}

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

const scratch = mkdtempSync(join(tmpdir(), 'search-key-one-read-'))
const home = join(scratch, 'home')
seedFirstRun(home, [ROOT])
mkdirSync(join(home, 'daemon'), { recursive: true })
const grid = join(scratch, 'grid.json')
const cfg = join(scratch, 'vshot.json')

const HELP_GONE = '\\A(?![\\s\\S]*custom-commands)'
const view = (open: string, title: string, typed: string, mark: string, awaitPattern?: string) => [
  { requireAwait: true, awaitText: 'Type a prompt', awaitPattern, awaitSettleTicks: 3, data: open + ENTER },
  { requireAwait: true, awaitText: title, awaitSettleTicks: 4, data: typed },
  { afterPrevTicks: 8, mark, data: ESC },
  { afterPrevTicks: 3, data: ESC },
  { afterPrevTicks: 3, data: ESC },
]

writeFileSync(
  cfg,
  JSON.stringify({
    argv: ['node', DIST, '--chat'],
    sends: [
      { awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
      { requireAwait: true, awaitText: 'Type a prompt', awaitSettleTicks: 3, data: '/help' + ENTER },
      { requireAwait: true, awaitText: 'custom-commands', awaitStableTicks: 2, mark: 'help-one', data: ESC },
      { requireAwait: true, awaitText: 'Type a prompt', awaitPattern: HELP_GONE, data: '/help', enterAfterMs: 2 },
      { requireAwait: true, awaitText: 'custom-commands', awaitStableTicks: 2, mark: 'help-split', data: ESC },
      ...view('/capabilities', 'capability center', '/elixir' + ENTER, 'capabilities', HELP_GONE),
      ...view('/config', 'Mercury · config', '/them', 'config'),
      ...view('/memory', 'Mercury · memory', '/abc', 'memory'),
      ...view('/model', 'Mercury · model', '/son', 'model'),
    ],
    readyText: 'Type a prompt',
    readySettleTicks: 2,
    total: 600,
    progressBudgetTicks: 120,
    cols: 120,
    rows: 40,
    out: grid,
    title: 'search-key-in-one-read',
  }),
)
const res = spawnSync(driver.python, [VSHOT, cfg], {
  encoding: 'utf-8',
  cwd: ROOT,
  timeout: vshotBudgetMs(240_000),
  env: {
    ...process.env,
    MERCURY_CONFIG_DIR: home,
    MERCURY_DAEMON_DIR: join(home, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(home, 'health'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    MERCURY_OPERATOR: 'sam',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_LIVE_GLYPHS: '0',
    MERCURY_BOOT_PREFLIGHT: '0',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    TERM: 'xterm-256color',
  },
})
const marks: Record<string, string> = {}
let endReason = ''
if (existsSync(grid)) {
  const payload = JSON.parse(readFileSync(grid, 'utf8')) as {
    marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }>
    endReason?: string
  }
  for (const m of payload.marks ?? []) marks[m.label] = m.grid.map(row => row.map(c => c.c).join('')).join('\n')
  endReason = payload.endReason ?? ''
}
const shown = (label: string): string => (marks[label] ?? 'never reached').split('\n').filter(row => row.trim() !== '').slice(0, 14).join('\n')
check('the drive delivered: every screen opened and its keys were sent', res.status === 0 && ['capabilities', 'config', 'memory', 'model'].every(label => marks[label] !== undefined), `status=${res.status} end=${endReason} ${(res.stderr ?? '').slice(-300)}`)
for (const [mark, how] of [['help-one', 'in one write'], ['help-split', 'with Return 2 ms later']] as const) {
  const rows = marks[mark] ?? ''
  check(`/help ${how} opens Help, not the first suggestion for a bare slash`, rows.includes('custom-commands') && !rows.includes('OpenAI accounts'), shown(mark))
}
check('/capabilities: "/elixir" and Enter in one read filter the list to the elixir rows and keep the filter', (marks.capabilities ?? '').includes('/ elixir · esc clears') && (marks.capabilities ?? '').includes('Elixir LS'), `${HINT}\n${shown('capabilities')}`)
check('/config: "/them" in one read searches for "them", not "/them"', (marks.config ?? '').includes('/ them') && (marks.config ?? '').includes('Theme') && !(marks.config ?? '').includes('/them'), `${HINT}\n${shown('config')}`)
check('/memory: "/abc" in one read searches for "abc", not "/abc"', (marks.memory ?? '').includes('matches for “abc”') && !(marks.memory ?? '').includes('/abc'), `${HINT}\n${shown('memory')}`)
check('/model: "/son" in one read searches for "son", not "/son"', (marks.model ?? '').includes('/ son') && !(marks.model ?? '').includes('/son'), `${HINT}\n${shown('model')}`)

rmSync(scratch, { recursive: true, force: true })
if (failures > 0) {
  console.log(`\n ❌ search-key-in-one-read — ${failures} failure(s)`)
  process.exit(1)
}
console.log('\n ✅ search-key-in-one-read — a "/" and the words after it in one read open each screen\'s search with those words, as typed one key at a time')
