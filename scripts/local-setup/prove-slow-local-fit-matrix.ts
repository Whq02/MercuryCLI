#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('local-fit-matrix')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)
const ARROW_RIGHT = String.fromCharCode(0x1b) + '[C'

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

const RECORDED_PROJECTIONS_B13082 = {
  llamaBuild: 'b13082',
  llamaCommit: '5c28615b8266246ce5859320fad5ca622682e4aa',
  measuredOn: 'Apple M5 Pro 48 GiB (MTL0 38338 MiB)',
  engine: {
    'qwen3.5-2b': { 32768: 1698, 65536: 2114, 131072: 2946, 262144: 4610 },
    'qwen3.5-4b': { 32768: 3788, 65536: 4844, 131072: 6956, 262144: 11180 },
    'qwen3.8-27b-f16-mtp': { 32768: 17757, 65536: 19992, 131072: 24472, 262144: 33433 },
    'qwen3.8-27b-q8_0-mtp': { 32768: 16963, 65536: 18439, 131072: 21391, 262144: 27295 },
    'nemotron-lightning': { 32768: 23179, 65536: 23403, 131072: 23851, 262144: 24747 },
  },
  copyedit: {
    'humanizer-iq2-xs-qat': { deviceMib: 4375, hostMib: 338 },
    'humanizer-q3-qat': { deviceMib: 5991, hostMib: 338 },
    'humanizer-q4-k-m': { deviceMib: 7926, hostMib: 1091 },
    'humanizer-q6-k': { deviceMib: 10219, hostMib: 1091 },
    'humanizer-q8-0': { deviceMib: 12737, hostMib: 1091 },
  },
} as const

type MachineSpec = {
  platform: 'darwin' | 'linux' | 'win32'
  ramGib: number
  freeRamGib: number
  metalMib?: number
  chip: string
  llamaDeviceLine?: string
  nvidiaSmi?: string
}

function makePreload(spec: MachineSpec): string {
  return `import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
const hostPlatform = process.platform
Object.defineProperty(process, 'platform', { value: ${JSON.stringify(spec.platform)}, configurable: true })
const TOTAL_BYTES = ${spec.ramGib} * 1024 ** 3
const FREE_BYTES = Math.round(${spec.freeRamGib} * 1024 ** 3)
const PAGE_BYTES = 16384
const FREE_PAGES = Math.floor(FREE_BYTES / PAGE_BYTES)
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${FREE_PAGES}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
  'Pages purgeable: 0.',
  '',
].join('\\n')
os.totalmem = () => TOTAL_BYTES
os.freemem = () => ${spec.platform === 'linux' ? 'Math.round(0.5 * 1024 ** 3)' : 'FREE_BYTES'}
const fixPath = p => (hostPlatform !== 'win32' && typeof p === 'string' && p.includes('\\\\') ? p.replace(/\\\\/g, '/') : p)
if (hostPlatform !== 'win32' && ${JSON.stringify(spec.platform)} === 'win32') {
  for (const fn of ['existsSync', 'statSync', 'lstatSync', 'mkdirSync', 'openSync', 'writeFileSync', 'appendFileSync', 'unlinkSync', 'rmSync', 'readdirSync', 'realpathSync', 'chmodSync']) {
    const orig = fs[fn]
    if (typeof orig === 'function') fs[fn] = function (...call) { call[0] = fixPath(call[0]); return orig.apply(this, call) }
  }
  const origRename = fs.renameSync
  fs.renameSync = function (a, b) { return origRename.call(this, fixPath(a), fixPath(b)) }
}
const realReadFileSync = fs.readFileSync
fs.readFileSync = function (...call) {
  call[0] = fixPath(call[0])
  if (String(call[0]) === '/proc/meminfo') {
    const kib = Math.floor(FREE_BYTES / 1024)
    return \`MemTotal: \${Math.floor(TOTAL_BYTES / 1024)} kB\\nMemFree: 524288 kB\\nMemAvailable: \${kib} kB\\n\`
  }
  return realReadFileSync.apply(this, call)
}
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  const argv = Array.isArray(args) ? args : []
  let answer
  if (file === '/usr/bin/vm_stat' || file === 'vm_stat') answer = VM_STAT
  else if (file === 'osascript' && argv.some(arg => String(arg).includes('recommendedMaxWorkingSetSize'))) answer = ${spec.metalMib !== undefined ? `\`${spec.metalMib * 1024 ** 2} ${spec.chip}\\n\`` : "''"}
  else if (file === 'sysctl' && argv.includes('iogpu.wired_limit_mb')) answer = ''
  else if (file === 'sysctl' && argv.includes('machdep.cpu.brand_string')) answer = ${JSON.stringify(`${spec.chip}\n`)}
  else if (file === 'nvidia-smi') answer = ${JSON.stringify(spec.nvidiaSmi ?? '')}
  else if (file === 'rocm-smi' || file === 'vulkaninfo') answer = ''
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

function makeStandInLlama(deviceLine?: string): string {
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
  ${deviceLine ? `console.log(${JSON.stringify(`  ${deviceLine}`)})` : ''}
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

function extractGib(row: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*GiB/.exec(row)
  return m ? Number(m[1]) : undefined
}

function capturePicker(name: string, machine: MachineSpec, filter: string, expectRow: string, extraKeys = ''): { lines: string[]; afterKeys: string[] } {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `fit-matrix-${name}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const winBin = join(home, 'AppData', 'Local', 'Mercury', 'host', 'runtime', 'llama.cpp', 'build', 'bin')
  const preload = join(scratch, 'preload.mjs')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  mkdirSync(winBin, { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(preload, makePreload(machine))
  writeFileSync(join(scratch, 'stand-in.mjs'), makeStandInLlama(machine.llamaDeviceLine))
  const wrapper = `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`
  for (const target of [join(bin, 'llama-server'), join(winBin, 'llama-server.exe')]) {
    writeFileSync(target, wrapper)
    chmodSync(target, 0o755)
  }

  const sends: Array<Record<string, unknown>> = [
    { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
    { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/model' + ENTER },
    { atTick: 170, awaitText: 'Mercury · model', minTick: 100, awaitSettleTicks: 4, requireAwait: true, data: filter },
    { atTick: 230, awaitText: expectRow, minTick: 120, awaitSettleTicks: 6, requireAwait: false, mark: 'filtered', data: extraKeys !== '' ? '\t' : '' },
  ]
  if (extraKeys !== '') {
    sends.push({ afterPrevTicks: 4, data: extraKeys })
    sends.push({ afterPrevTicks: 6, mark: 'afterKeys', data: '' })
  }

  writeFileSync(
    cfg,
    JSON.stringify({
      argv: [nodeBinPath(), DIST, '--chat'],
      sends,
      total: 270,
      readyText: 'Mercury · model',
      cols: 120,
      rows: 40,
      out: grid,
      title: `fit-matrix-${name}`,
    }),
  )

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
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
    const readMark = (label: string) => payload.marks?.find(m => m.label === label)?.grid.map(r => r.map(c => c.c).join('')) ?? []
    return { lines: readMark('filtered'), afterKeys: readMark('afterKeys') }
  } finally {
    removeScratch(scratch)
  }
}

async function copyeditUseVerdict(name: string, machine: MachineSpec, id: string, file: string, bytes: number, sha256: string): Promise<string> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `fit-ce-${name}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bankModel = join(home, 'mercury-model-bank', 'jialinyyzz--humanizer')
  const weights = join(bankModel, file)
  const preload = join(scratch, 'preload.mjs')
  mkdirSync(join(config, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${sha256}  ${file}\n`)
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ models: { [`jialinyyzz/humanizer\n${file}`]: { path: bankModel, bytes, verifiedAt: new Date().toISOString(), sha256, check: 'manifest' } } }))
  writeFileSync(preload, makePreload(machine))
  try {
    let answer = ''
    await withFixtureRunner(
      [{ kind: 'text', text: 'ok' }],
      async runner => {
        await runner.prompt(`/copyedit use ${id}`)
        const row = await runner.waitFor('turn 1', candidate => candidate.type === 'outcome' && (candidate as { turn?: number }).turn === 1, 60_000)
        answer = String((row as { answer?: unknown }).answer ?? JSON.stringify(row))
      },
      { env: { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), MERCURY_CONFIG_DIR: config, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } },
    )
    return answer
  } finally {
    removeScratch(scratch)
  }
}

const MAC16: MachineSpec = { platform: 'darwin', ramGib: 16, freeRamGib: 12, metalMib: 10923, chip: 'Apple M2', llamaDeviceLine: 'MTL0: Apple M2 (10923 MiB, 10923 MiB free)' }
const DISCRETE6: MachineSpec = { platform: 'linux', ramGib: 16, freeRamGib: 12, chip: 'RTX 3060 Laptop', llamaDeviceLine: 'CUDA0: NVIDIA GeForce RTX 3060 Laptop (6144 MiB, 6144 MiB free)', nvidiaSmi: 'NVIDIA GeForce RTX 3060 Laptop, 6144, 6144\n' }
const LINUX24: MachineSpec = { platform: 'linux', ramGib: 64, freeRamGib: 48, chip: 'RTX 4090', llamaDeviceLine: 'CUDA0: NVIDIA GeForce RTX 4090 (24564 MiB, 24564 MiB free)', nvidiaSmi: 'NVIDIA GeForce RTX 4090, 24564, 24564\n' }
const LINUXCPU: MachineSpec = { platform: 'linux', ramGib: 16, freeRamGib: 12, chip: 'x86_64 CPU' }

const q6kMac16 = await copyeditUseVerdict('mac16-q6k', MAC16, 'humanizer-q6-k', 'humanizer-12b-Q6_K.gguf', 10_029_799_584, 'c98f03bb9e71456181f99b0e1d3391e07ce1afc357f9db4c33d6d379b8dd9f0d')
check('16 GB Mac Copyedit refuses Humanizer Q6_K (matches b13082 10219+1024=11243 MiB > 10923 MiB Metal limit)', q6kMac16.includes('pick a smaller engine in /copyedit') && !q6kMac16.includes('Copyedit is on'), q6kMac16.slice(0, 300))

const q4kMac16 = await copyeditUseVerdict('mac16-q4k', MAC16, 'humanizer-q4-k-m', 'humanizer-12b-Q4_K_M.gguf', 7_625_160_864, '2229574dec5178629575ee4a153dfee7d9e924ab997d0ad9d2ac622b67e44834')
check('16 GB Mac Copyedit accepts Humanizer Q4_K_M (matches b13082 7926+1024=8950 MiB <= 10923 MiB)', q4kMac16.includes('Copyedit is on with Humanizer · Q4_K_M'), q4kMac16.slice(0, 300))

const mac16Picker = capturePicker('mac16', MAC16, 'qwen3.5', 'Qwen3.5 4B')
const mac16Row4b = mac16Picker.lines.find(l => l.includes('Qwen3.5 4B')) ?? ''
const mac16Gib4b = extractGib(mac16Row4b)
const expectedMac164b = (RECORDED_PROJECTIONS_B13082.engine['qwen3.5-4b'][131072] + 1024) / 1024
check('16 GB Mac /model: Qwen3.5 4B fits at 128k and displayed GiB matches recorded b13082 projection within 0.2 GiB', mac16Row4b.includes('128k ctx') && mac16Gib4b !== undefined && Math.abs(mac16Gib4b - expectedMac164b) <= 0.2, `row=${JSON.stringify(mac16Row4b)} expected=${expectedMac164b.toFixed(1)}`)

const d6Picker = capturePicker('discrete6', DISCRETE6, 'qwen3.5-4b', 'Qwen3.5 4B', ARROW_RIGHT)
const d6Row4b = d6Picker.lines.find(l => l.includes('Qwen3.5 4B')) ?? ''
const d6AfterRight = d6Picker.afterKeys.find(l => l.includes('Qwen3.5 4B')) ?? ''
const d6Gib4b = extractGib(d6Row4b)
const expectedD64b = RECORDED_PROJECTIONS_B13082.engine['qwen3.5-4b'][65536] / 1024
check('6 GB discrete GPU /model: Qwen3.5 4B defaults to 64k on GPU within 0.2 GiB of b13082', d6Row4b.includes('64k ctx') && !d6Row4b.includes('CPU · slow') && d6Gib4b !== undefined && Math.abs(d6Gib4b - expectedD64b) <= 0.2, `row=${JSON.stringify(d6Row4b)} expected=${expectedD64b.toFixed(1)}`)
check('6 GB discrete GPU /model: stepping Qwen3.5 4B to 128k (overflows 6 GB VRAM) labels it CPU · slow', d6AfterRight.includes('128k ctx') && d6AfterRight.includes('CPU · slow'), `afterRight=${JSON.stringify(d6AfterRight)}`)

const linux24Picker = capturePicker('linux24', LINUX24, 'qwen3.8', 'Qwen3.8 27B')
const linux24Row27b = linux24Picker.lines.find(l => l.includes('Qwen3.8 27B')) ?? ''
const linux24Gib27b = extractGib(linux24Row27b)
const expectedLinux2427b = RECORDED_PROJECTIONS_B13082.engine['qwen3.8-27b-q8_0-mtp'][131072] / 1024
check('Linux 24 GB GPU /model: Qwen3.8 27B defaults to 128k (q8_0) within 0.2 GiB of b13082', linux24Row27b.includes('128k ctx') && !linux24Row27b.includes('CPU · slow') && linux24Gib27b !== undefined && Math.abs(linux24Gib27b - expectedLinux2427b) <= 0.2, `row=${JSON.stringify(linux24Row27b)} expected=${expectedLinux2427b.toFixed(1)}`)

const linuxCpuPicker = capturePicker('linuxcpu', LINUXCPU, 'qwen3.5', 'Qwen3.5 4B')
const linuxCpuRow4b = linuxCpuPicker.lines.find(l => l.includes('Qwen3.5 4B')) ?? ''
check('Linux 16 GB CPU-only /model: Qwen3.5 4B fits at 128k without false CPU-overflow badge', linuxCpuRow4b.includes('128k ctx') && !linuxCpuRow4b.includes('does not fit') && !linuxCpuRow4b.includes('CPU · slow'), `row=${JSON.stringify(linuxCpuRow4b)}`)

console.log(`local-fit matrix (${RECORDED_PROJECTIONS_B13082.llamaBuild}): ${failures} failed`)
process.exit(failures ? 1 : 0)
