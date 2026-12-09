#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { standInMachineEnv } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('model-gpu-before-install')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'model-gpu-before-install-')))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
const grid = join(scratch, 'grid.json')
const cfg = join(scratch, 'vshot.json')
mkdirSync(join(config, 'daemon'), { recursive: true })
seedFirstRun(config, [ROOT])

writeFileSync(
  cfg,
  JSON.stringify({
    argv: [nodeBinPath(), DIST, '--chat'],
    sends: [
      { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
      { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/model' + ENTER },
      { atTick: 170, awaitText: 'Mercury · model', minTick: 100, awaitSettleTicks: 4, requireAwait: true, mark: 'open', data: 'qwen3.5' },
      { atTick: 230, awaitText: 'Qwen3.5 2B', minTick: 120, awaitSettleTicks: 6, requireAwait: false, mark: 'qwen', data: '' },
    ],
    total: 260,
    readyText: 'Mercury · model',
    cols: 120,
    rows: 40,
    out: grid,
    title: 'model-gpu-before-install',
  }),
)

try {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    MERCURY_CONFIG_DIR: config,
    MERCURY_DAEMON_DIR: join(config, 'daemon'),
    MERCURY_HEALTH_STATE_DIR: join(config, 'health'),
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_OPERATOR: 'sam',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_BOOT_PREFLIGHT: '0',
    MERCURY_LOCAL_PROBE_TARGETS: 'mercury=http://127.0.0.1:1',
    TERM: 'xterm-256color',
    PATH: `${dirname(nodeBinPath())}:/usr/bin:/bin`,
    ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6, chip: 'Apple M1' }),
  }
  delete env.MERCURY_HOME
  delete env.MERCURY_DIST
  delete env.MERCURY_CRITTER

  const res = spawnSync(driver.python, [VSHOT, cfg], {
    encoding: 'utf-8',
    cwd: ROOT,
    timeout: vshotBudgetMs(150_000),
    env,
  })
  const payload = existsSync(grid)
    ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }>; endReason?: string })
    : {}
  const qwenMark = payload.marks?.find(mark => mark.label === 'qwen')
  const lines = qwenMark ? qwenMark.grid.map(row => row.map(cell => cell.c).join('')) : []
  const screen = lines.join('\n')
  const row4b = lines.find(line => line.includes('Qwen3.5 4B')) ?? ''
  const row2b = lines.find(line => line.includes('Qwen3.5 2B')) ?? ''

  check('picker opened and rendered Qwen3.5 4B and Qwen3.5 2B rows', res.status === 0 && row4b !== '' && row2b !== '', `status=${res.status} stderr=${(res.stderr ?? '').slice(-200)}\n${screen.slice(0, 600)}`)
  check('on an 8 GB Mac without llama.cpp installed, Qwen3.5 4B fits at 32k on Metal (not "does not fit")', row4b.includes('32k ctx') && !row4b.includes('does not fit'), `row4b=${JSON.stringify(row4b)}`)
  check('on an 8 GB Mac without llama.cpp installed, Qwen3.5 2B fits at 128k on Metal (not CPU-capped 64k)', row2b.includes('128k ctx') && !row2b.includes('does not fit'), `row2b=${JSON.stringify(row2b)}`)
} finally {
  removeScratch(scratch)
}

console.log(`model GPU before install: ${failures} failed`)
process.exit(failures ? 1 : 0)
