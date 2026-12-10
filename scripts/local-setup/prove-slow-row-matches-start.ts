#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { standInMachineEnv, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('row-matches-start')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}

const QWEN4B = {
  repo: 'unsloth/Qwen3.5-4B-GGUF',
  file: 'Qwen3.5-4B-Q4_K_M.gguf',
  revision: 'e87f176479d0855a907a41277aca2f8ee7a09523',
  sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
  bytes: 2_740_937_888,
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolvePort(typeof address === 'object' && address !== null ? address.port : 18899))
    })
  })
}

function seedHfStub(hfRoot: string, model: typeof QWEN2B): void {
  const base = join(hfRoot, `models--${model.repo.replace('/', '--')}`)
  const blobDir = join(base, 'blobs')
  const snapDir = join(base, 'snapshots', model.revision)
  mkdirSync(blobDir, { recursive: true })
  mkdirSync(snapDir, { recursive: true })
  for (const target of [join(blobDir, model.sha256), join(snapDir, model.file)]) {
    const fd = openSync(target, 'w')
    ftruncateSync(fd, model.bytes)
    closeSync(fd)
  }
}

function writeStandInLlama(dir: string, deviceLine: string | undefined, capture: string): void {
  const script = join(dir, 'stand-in.mjs')
  const bin = join(dir, 'llama-server')
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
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
if (args.includes('-lv')) {
  process.exit(1)
}
appendFileSync(${JSON.stringify(capture)}, JSON.stringify(args) + '\\n')
process.exit(42)
`,
  )
  writeFileSync(bin, `#!/bin/sh\nexec '${nodeBinPath()}' '${script}' "$@"\n`)
  chmodSync(bin, 0o755)
}

type PlacementKind = 'gpu' | 'gpu-cpu' | 'cpu'

function placementFromCard(lines: readonly string[]): { placement: PlacementKind | 'unknown'; engineLine: string; ctx: number | undefined } {
  const engineLine = lines.find(line => line.includes('served by Mercury') && line.includes('engine')) ?? ''
  const windowLine = lines.find(line => line.includes('window') && line.includes('[')) ?? ''
  const winMatch = /\[(\d+)k\]/.exec(windowLine)
  const ctx = winMatch ? Number(winMatch[1]) * 1024 : undefined
  if (engineLine.includes('+ CPU')) return { placement: 'gpu-cpu', engineLine: engineLine.trim(), ctx }
  if (/\b(?:CUDA|Metal|Vulkan)\b/.test(engineLine)) return { placement: 'gpu', engineLine: engineLine.trim(), ctx }
  if (/\bCPU\b/.test(engineLine)) return { placement: 'cpu', engineLine: engineLine.trim(), ctx }
  return { placement: 'unknown', engineLine: engineLine.trim(), ctx }
}

function placementFromLlamaArgs(argv: readonly string[]): PlacementKind | 'none' {
  if (argv.length === 0) return 'none'
  const devAt = argv.indexOf('--device')
  if (devAt >= 0 && argv[devAt + 1] === 'none') return 'cpu'
  const fitAt = argv.indexOf('--fit')
  if (fitAt >= 0 && argv[fitAt + 1] === 'on') return 'gpu-cpu'
  const nglAt = argv.indexOf('--n-gpu-layers')
  if (nglAt >= 0 && argv[nglAt + 1] === 'all') return 'gpu'
  return 'none'
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

type Case = {
  name: string
  label: string
  model: typeof QWEN2B
  filter: string
  expectRow: string
  standIn: StandInMachineSpec
  deviceLine?: string
}

const CASES: readonly Case[] = [
  {
    name: 'win-gtx965m-2gb',
    label: 'Windows 16 GB + GTX 965M 2 GB (1660 MiB free in llama.cpp) · Qwen3.5 2B',
    model: QWEN2B,
    filter: 'qwen3.5-2b',
    expectRow: 'Qwen3.5 2B',
    standIn: { kind: 'discrete', platform: 'win32', ramGib: 15.9, freeRamGib: 7.1, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2047 / 1024, freeVramGib: 1660 / 1024 },
    deviceLine: 'CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)',
  },
  {
    name: 'win-gtx965m-2gb-est',
    label: 'Windows 16 GB + GTX 965M 2 GB (1998 MiB nvidia-smi estimate, 350 MiB context allowance) · Qwen3.5 2B',
    model: QWEN2B,
    filter: 'qwen3.5-2b',
    expectRow: 'Qwen3.5 2B',
    standIn: { kind: 'discrete', platform: 'win32', ramGib: 15.9, freeRamGib: 7.1, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2048 / 1024, freeVramGib: 1998 / 1024, estimated: true },
    deviceLine: 'CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)',
  },
  {
    name: 'win-rtx3060-6gb',
    label: 'Windows 16 GB + RTX 3060 6 GB (6144 MiB free) · Qwen3.5 4B',
    model: QWEN4B,
    filter: 'qwen3.5-4b',
    expectRow: 'Qwen3.5 4B',
    standIn: { kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce RTX 3060 Laptop GPU', vramGib: 6, freeVramGib: 6 },
    deviceLine: 'CUDA0: NVIDIA GeForce RTX 3060 Laptop GPU (6144 MiB, 6144 MiB free)',
  },
  {
    name: 'mac-8gb',
    label: '8 GB Mac (5461 MiB Metal, 6 GB free) · Qwen3.5 2B',
    model: QWEN2B,
    filter: 'qwen3.5-2b',
    expectRow: 'Qwen3.5 2B',
    standIn: { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6, chip: 'Apple M1' },
    deviceLine: 'MTL0: Apple M1 (5461 MiB, 5461 MiB free)',
  },
  {
    name: 'linux-cpu-16gb',
    label: 'Linux 16 GB CPU-only · Qwen3.5 2B',
    model: QWEN2B,
    filter: 'qwen3.5-2b',
    expectRow: 'Qwen3.5 2B',
    standIn: { kind: 'cpu', platform: 'linux', ramGib: 16, freeRamGib: 12, chip: 'x86_64 CPU' },
  },
]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'row-matches-start-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, QWEN2B)
seedHfStub(hfRoot, QWEN4B)

try {
  for (const item of CASES) {
    const dir = join(scratch, item.name)
    const home = join(dir, 'home')
    const config = join(home, '.mercury')
    const bin = join(dir, 'bin')
    const capture = join(dir, 'starts.jsonl')
    const grid = join(dir, 'grid.json')
    const cfg = join(dir, 'vshot.json')
    mkdirSync(join(config, 'daemon'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    seedFirstRun(config, [ROOT])
    writeStandInLlama(bin, item.deviceLine, capture)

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
      HF_HUB_CACHE: hfRoot,
      TERM: 'xterm-256color',
      PATH: `${bin}:${dirname(nodeBinPath())}:/usr/bin:/bin`,
      ...standInMachineEnv(item.standIn),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER

    writeFileSync(
      cfg,
      JSON.stringify({
        argv: [nodeBinPath(), DIST, '--chat'],
        sends: [
          { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
          { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/model' + ENTER },
          { atTick: 170, awaitText: 'Mercury · model', minTick: 100, awaitSettleTicks: 4, requireAwait: true, data: item.filter },
          { atTick: 230, awaitText: item.expectRow, minTick: 120, awaitSettleTicks: 6, requireAwait: false, mark: 'card', data: '' },
        ],
        total: 260,
        readyText: 'Mercury · model',
        cols: 120,
        rows: 40,
        out: grid,
        title: `row-matches-start-${item.name}`,
      }),
    )

    spawnSync(driver.python, [VSHOT, cfg], { encoding: 'utf-8', cwd: ROOT, timeout: vshotBudgetMs(150_000), env })
    const payload = existsSync(grid)
      ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
      : {}
    const lines = payload.marks?.find(mark => mark.label === 'card')?.grid.map(row => row.map(cell => cell.c).join('')) ?? []
    const card = placementFromCard(lines)

    const port = await freePort()
    const window = card.ctx ?? 32_768
    const serveRes = spawnSync(nodeBinPath(), [DIST, '--local-engine', 'serve', item.model.repo, '--context', String(window), '--port', String(port)], {
      encoding: 'utf8',
      env,
      timeout: 30_000,
    })
    const launched = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
    const startPlacement = placementFromLlamaArgs(launched[0] ?? [])

    check(
      `${item.label}: /model card placement (${card.placement}) matches serve launch (${startPlacement}) at ${window / 1024}k`,
      card.placement !== 'unknown' && startPlacement !== 'none' && card.placement === startPlacement,
      `card="${card.engineLine}" serveArgs=${JSON.stringify(launched[0] ?? [])} serveOut=${(serveRes.stdout + serveRes.stderr).slice(0, 200)}`,
    )
  }
} finally {
  removeScratch(scratch)
}

console.log(`row matches start: ${failures} failed`)
process.exit(failures ? 1 : 0)
