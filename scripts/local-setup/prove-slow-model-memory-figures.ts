#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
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

function makePreload(ramGib: number, metalMib: number, chip: string): string {
  return `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
const TOTAL_BYTES = ${ramGib} * 1024 ** 3
const USABLE_BYTES = ${metalMib} * 1024 ** 2
const PAGE_BYTES = 16384
const FREE_PAGES = Math.floor((${ramGib - 2} * 1024 ** 3) / PAGE_BYTES)
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${FREE_PAGES}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
  'Pages purgeable: 0.',
  '',
].join('\\n')
os.totalmem = () => TOTAL_BYTES
os.freemem = () => FREE_PAGES * PAGE_BYTES
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  const argv = Array.isArray(args) ? args : []
  const answer =
    file === '/usr/bin/vm_stat' || file === 'vm_stat'
      ? VM_STAT
      : file === 'osascript' && argv.some(arg => String(arg).includes('recommendedMaxWorkingSetSize'))
        ? \`\${USABLE_BYTES} ${chip}\\n\`
        : file === 'sysctl' && argv.includes('iogpu.wired_limit_mb')
          ? ''
          : file === 'sysctl' && argv.includes('machdep.cpu.brand_string')
            ? '${chip}\\n'
            : undefined
  if (answer !== undefined) {
    if (typeof done === 'function') process.nextTick(() => done(null, answer, ''))
    return undefined
  }
  return realExecFile.apply(this, call)
}
standInExecFile[promisify.custom] = realExecFile[promisify.custom]
childProcess.execFile = standInExecFile
syncBuiltinESMExports()
`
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
  const preload = join(scratch, 'preload.mjs')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(preload, makePreload(spec.ramGib, spec.metalMib, spec.chip))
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
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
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

check('8 GB Mac: Qwen3.5 4B at 32k shows 4.7 GiB (no double-counted 1 GiB Metal margin)', row4b.includes('32k ctx') && row4b.includes('4.7 GiB'), `row4b=${JSON.stringify(row4b)}`)
check('8 GB Mac: Qwen3.5 2B at 128k shows 3.9 GiB (no double-counted 1 GiB Metal margin)', row2b.includes('128k ctx') && row2b.includes('3.9 GiB'), `row2b=${JSON.stringify(row2b)}`)

const mac48 = capturePickerRows('mac48', { ramGib: 48, metalMib: 38338, chip: 'Apple M5 Pro', filter: 'qwen3.8', expectRow: 'Qwen3.8 27B' })
const row27b = mac48.find(line => line.includes('Qwen3.8 27B')) ?? ''

check('48 GB Mac: Qwen3.8 27B at 256k f16+MTP shows 33.7 GiB (matches b13082 32.6 GiB + 1 GiB prompt cache, not 36.7 GiB)', row27b.includes('256k ctx') && row27b.includes('33.7 GiB'), `row27b=${JSON.stringify(row27b)}`)

console.log(`model memory figures: ${failures} failed`)
process.exit(failures ? 1 : 0)
