#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { standInMachineEnv } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('localsetup-one-limit')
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'localsetup-one-limit-')))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
const bin = join(scratch, 'bin')
const grid = join(scratch, 'grid.json')
const cfg = join(scratch, 'vshot.json')
mkdirSync(join(config, 'daemon'), { recursive: true })
mkdirSync(bin, { recursive: true })
seedFirstRun(config, [ROOT])
writeFileSync(join(bin, 'ollama'), '#!/bin/sh\necho "ollama version is 0.6.0"\n')
chmodSync(join(bin, 'ollama'), 0o755)

writeFileSync(
  cfg,
  JSON.stringify({
    argv: [nodeBinPath(), DIST, '--chat'],
    sends: [
      { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
      { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/localsetup' + ENTER },
      { atTick: 200, awaitText: 'OLLAMA', minTick: 110, awaitSettleTicks: 6, requireAwait: true, mark: 'setup', data: '' },
    ],
    total: 240,
    readyText: 'THIS MAC',
    cols: 120,
    rows: 40,
    out: grid,
    title: 'localsetup-one-limit',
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
    MERCURY_LOCAL_PROBE_TARGETS: 'mercury=http://127.0.0.1:1',
    MERCURY_CRITTER_IDLE: '0',
    MERCURY_CRITTER_GAZE: '0',
    MERCURY_CRITTER_SLEEP: '0',
    MERCURY_LIVE_CLOCK: '0',
    MERCURY_BOOT_PREFLIGHT: '0',
    TERM: 'xterm-256color',
    PATH: `${bin}:${dirname(nodeBinPath())}:/usr/bin:/bin`,
    ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 2.0, chip: 'Apple M1' }),
  }
  delete env.MERCURY_HOME
  delete env.MERCURY_DIST
  delete env.MERCURY_CRITTER

  spawnSync(driver.python, [VSHOT, cfg], { encoding: 'utf-8', cwd: ROOT, timeout: vshotBudgetMs(150_000), env })
  const payload = existsSync(grid)
    ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
    : {}
  const lines = payload.marks?.find(m => m.label === 'setup')?.grid.map(r => r.map(c => c.c).join('')) ?? []
  const machineLine = lines.find(l => l.includes('THIS MAC')) ?? ''
  const ollamaLine = lines.find(l => l.includes('OLLAMA')) ?? ''

  check('/localsetup machine line shows 5.3 GiB for models on 8 GB Mac', machineLine.includes('5.3 GiB for models'), `machineLine=${JSON.stringify(machineLine.trim())}`)
  check('/localsetup Ollama row measures against the same 5.3 GiB (not 6.0 GiB METAL_DEFAULT_WORKING_SET)', ollamaLine.includes('5.3 GiB') && !ollamaLine.includes('6.0 GiB'), `ollamaLine=${JSON.stringify(ollamaLine.trim())}`)
} finally {
  removeScratch(scratch)
}

console.log(`localsetup one limit: ${failures} failed`)
process.exit(failures ? 1 : 0)
