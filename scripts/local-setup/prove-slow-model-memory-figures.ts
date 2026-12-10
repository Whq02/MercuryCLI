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

const driver = posixCaptureDriverOrSkip('model-memory-figures')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

function makeStandInLlama(metalMib: number, chip: string): string {
  return `const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  console.log('Available devices:')
  console.log('  MTL0: ${chip} (${metalMib} MiB, ${metalMib} MiB free)')
  process.exit(0)
}
process.exit(0)
`
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

function capturePickerRows(name: string, spec: { ramGib: number; metalMib: number; chip: string; filter: string; expectRow: string }): string[] {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `model-mem-${name}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(join(scratch, 'stand-in.mjs'), makeStandInLlama(spec.metalMib, spec.chip))
  writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'llama-server'), 0o755)

  writeFileSync(
    cfg,
    JSON.stringify({
      argv: [nodeBinPath(), DIST, '--chat'],
      sends: [
        { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
        { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/model' + ENTER },
        { atTick: 170, awaitText: 'Mercury · model', minTick: 100, awaitSettleTicks: 4, requireAwait: true, data: spec.filter },
        { atTick: 230, awaitText: spec.expectRow, minTick: 120, awaitSettleTicks: 6, requireAwait: false, mark: 'filtered', data: '' },
      ],
      total: 260,
      readyText: 'Mercury · model',
      cols: 120,
      rows: 40,
      out: grid,
      title: `model-mem-${name}`,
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
      ...standInMachineEnv({ kind: 'mac', ramGib: spec.ramGib, metalMib: spec.metalMib, freeRamGib: spec.ramGib - 2, chip: spec.chip }),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER

    spawnSync(driver.python, [VSHOT, cfg], {
      encoding: 'utf-8',
      cwd: ROOT,
      timeout: vshotBudgetMs(150_000),
      env,
    })
    const payload = existsSync(grid)
      ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
      : {}
    const mark = payload.marks?.find(m => m.label === 'filtered')
    return mark ? mark.grid.map(r => r.map(c => c.c).join('')) : []
  } finally {
    removeScratch(scratch)
  }
}

const mac8 = capturePickerRows('mac8', { ramGib: 8, metalMib: 5461, chip: 'Apple M1', filter: 'qwen3.5', expectRow: 'Qwen3.5 4B' })
const row4b = mac8.find(line => line.includes('Qwen3.5 4B')) ?? ''
const row2b = mac8.find(line => line.includes('Qwen3.5 2B')) ?? ''

check('8 GB Mac: Qwen3.5 4B at 32k shows 4.2 GiB (3.7 GiB + 0.5 GiB prompt cache sized from 647 MiB headroom, no double-counted 1 GiB Metal margin)', row4b.includes('32k ctx') && row4b.includes('4.2 GiB'), `row4b=${JSON.stringify(row4b)}`)
check('8 GB Mac: Qwen3.5 2B at 128k shows 3.9 GiB (no double-counted 1 GiB Metal margin)', row2b.includes('128k ctx') && row2b.includes('3.9 GiB'), `row2b=${JSON.stringify(row2b)}`)

const mac48 = capturePickerRows('mac48', { ramGib: 48, metalMib: 38338, chip: 'Apple M5 Pro', filter: 'qwen3.8', expectRow: 'Qwen3.8 27B' })
const row27b = mac48.find(line => line.includes('Qwen3.8 27B')) ?? ''

check('48 GB Mac: Qwen3.8 27B at 256k f16+MTP shows 33.7 GiB (matches b13082 32.6 GiB + 1 GiB prompt cache, not 36.7 GiB)', row27b.includes('256k ctx') && row27b.includes('33.7 GiB'), `row27b=${JSON.stringify(row27b)}`)

console.log(`model memory figures: ${failures} failed`)
process.exit(failures ? 1 : 0)
