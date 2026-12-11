#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { screenReads, standInMachineEnv, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('default-window-starts')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

function makeStandInLlama(deviceLine?: string): string {
  return `const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --fit on --fit-target --fit-ctx --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  console.log('Available devices:')
  ${deviceLine ? `console.log(${JSON.stringify(`  ${deviceLine}`)})` : ''}
  process.exit(0)
}
process.exit(0)
`
}

function captureRowAndCard(name: string, standIn: StandInMachineSpec, deviceLine: string | undefined, filter: string, expectRow: string, settled: string): string[] {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `default-win-${name}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(join(scratch, 'stand-in.mjs'), makeStandInLlama(deviceLine))
  writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'llama-server'), 0o755)
  writeFileSync(
    cfg,
    JSON.stringify({
      argv: [nodeBinPath(), DIST, '--chat'],
      sends: [
        { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
        { atTick: 110, awaitText: 'Type a prompt', awaitSettleTicks: 4, requireAwait: true, data: '/model' + ENTER },
        { atTick: 170, awaitText: 'Mercury · model', awaitSettleTicks: 4, requireAwait: true, data: filter },
        { atTick: 230, awaitText: expectRow, awaitPattern: settled, awaitSettleTicks: 6, requireAwait: true, mark: 'filtered', data: '' },
      ],
      total: 260,
      readyText: 'Mercury · model',
      cols: 120,
      rows: 40,
      out: grid,
      title: `default-win-${name}`,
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
      ...standInMachineEnv(standIn),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER
    spawnSync(driver.python, [VSHOT, cfg], { encoding: 'utf-8', cwd: ROOT, timeout: vshotBudgetMs(150_000), env })
    type Grid = Array<Array<{ c: string }>>
    const payload = existsSync(grid) ? (JSON.parse(readFileSync(grid, 'utf8')) as { grid?: Grid; marks?: Array<{ label: string; grid: Grid }> }) : {}
    return (payload.marks?.find(m => m.label === 'filtered')?.grid ?? payload.grid ?? []).map(r => r.map(c => c.c).join(''))
  } finally {
    removeScratch(scratch)
  }
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const airTight = captureRowAndCard(
  'air-1gb-free',
  { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 1.0, chip: 'Apple M1' },
  'MTL0: Apple M1 (5461 MiB, 5461 MiB free)',
  'qwen3.5-2b',
  'Qwen3.5 2B',
  screenReads([['Qwen3.5 2B', '32k ctx']], ['free 0.7 GiB more']),
)
const airTightRow = airTight.find(l => l.includes('Qwen3.5 2B')) ?? ''
const airTightScreen = airTight.join('\n')
check('8 GB Air at 1.0 GiB free defaults Qwen3.5 2B to 32k (smallest window, not 128k) and names the shortfall (free 0.7 GiB more)', airTightRow.includes('32k ctx') && airTightScreen.includes('free 0.7 GiB more'), `row=${JSON.stringify(airTightRow)}`)

const air18 = captureRowAndCard(
  'air-18gb-free',
  { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 1.8, chip: 'Apple M1' },
  'MTL0: Apple M1 (5461 MiB, 5461 MiB free)',
  'qwen3.5-2b',
  'Qwen3.5 2B',
  screenReads([['Qwen3.5 2B', '32k ctx']], ['--prompt-cache-gib 0']),
)
const air18Row = air18.find(l => l.includes('Qwen3.5 2B')) ?? ''
const air18Screen = air18.join('\n')
check('8 GB Air at 1.8 GiB free defaults Qwen3.5 2B to 32k with --prompt-cache-gib 0 (starts, not refused 128k)', air18Row.includes('32k ctx') && air18Screen.includes('--prompt-cache-gib 0') && !air18Screen.includes('refused until'), `row=${JSON.stringify(air18Row)}`)

const win4b = captureRowAndCard(
  'win-gtx965m-4b',
  { kind: 'discrete', platform: 'win32', ramGib: 15.9, freeRamGib: 5.6, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2047 / 1024, freeVramGib: 1660 / 1024 },
  'CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)',
  'qwen3.5-4b',
  'Qwen3.5 4B',
  screenReads([['Qwen3.5 4B', '32k ctx', 'CPU · slow']]),
)
const win4bRow = win4b.find(l => l.includes('Qwen3.5 4B')) ?? ''
check('Windows 16 GB + GTX 965M 2 GB defaults Qwen3.5 4B (CPU) to 32k (never 128k on CPU)', win4bRow.includes('32k ctx') && win4bRow.includes('CPU · slow'), `row=${JSON.stringify(win4bRow)}`)

const linuxCpu4b = captureRowAndCard(
  'linux-cpu-4b',
  { kind: 'cpu', platform: 'linux', ramGib: 16, freeRamGib: 12, chip: 'x86_64 CPU' },
  undefined,
  'qwen3.5-4b',
  'Qwen3.5 4B',
  screenReads([['Qwen3.5 4B', '32k ctx']]),
)
const linuxCpu4bRow = linuxCpu4b.find(l => l.includes('Qwen3.5 4B')) ?? ''
check('Linux 16 GB CPU-only defaults Qwen3.5 4B to 32k (CPU placement never defaults above smallest window)', linuxCpu4bRow.includes('32k ctx') && !linuxCpu4bRow.includes('does not fit'), `row=${JSON.stringify(linuxCpu4bRow)}`)

console.log(`default window starts: ${failures} failed`)
process.exit(failures ? 1 : 0)
