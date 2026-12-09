#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = resolve(process.env.MERCURY_DIST ?? 'dist/mercury.mjs')

const NEMOTRON = {
  repo: 'unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF',
  file: 'NVIDIA-Nemotron-3.5-Lightning-30B-A3B-UD-Q4_K_M.gguf',
  revision: 'f2d3fe3694501008786e81e5f20360cbf715496a',
  sha256: 'edcb5d4650796ed2fb412498de6f83b585862312c747ddb74f0ea04b22206181',
  bytes: 25_266_255_936,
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

function seedHfStub(hfRoot: string, model: typeof NEMOTRON): void {
  const base = join(hfRoot, `models--${model.repo.replace('/', '--')}`)
  const blobDir = join(base, 'blobs')
  const snapDir = join(base, 'snapshots', model.revision)
  mkdirSync(blobDir, { recursive: true })
  mkdirSync(snapDir, { recursive: true })
  const blob = join(blobDir, model.sha256)
  const snap = join(snapDir, model.file)
  for (const target of [blob, snap]) {
    const fd = openSync(target, 'w')
    ftruncateSync(fd, model.bytes)
    closeSync(fd)
  }
}

function writeStandIn(
  dir: string,
  spec: { deviceName: string; totalMib: number; freeMib: number; projectedMib: number; meetsTarget: boolean; capture: string },
): string {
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
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  console.log('Available devices:')
  console.log('  CUDA0: ${spec.deviceName} (${spec.totalMib} MiB, ${spec.freeMib} MiB free)')
  process.exit(0)
}
if (args.includes('-lv')) {
  console.error('memory breakdown [MiB]')
  console.error('| - CUDA0 (${spec.deviceName}) | ${spec.totalMib} = ${spec.freeMib} + (0 + 0 + 0) |')
  console.error('projected to use ${spec.projectedMib} MiB of device memory vs. ${spec.freeMib} MiB of free device memory')
  console.error(${spec.meetsTarget ? `'will leave ${spec.freeMib - spec.projectedMib} >= 1024 MiB of free device memory'` : `'cannot meet free memory target of 1024 MiB'`})
  process.exit(0)
}
appendFileSync(${JSON.stringify(spec.capture)}, JSON.stringify(args) + '\\n')
process.exit(42)
`,
  )
  writeFileSync(bin, `#!/bin/sh\nexec '${nodeBinPath()}' '${script}' "$@"\n`)
  chmodSync(bin, 0o755)
  return dir
}

function writeRamPreload(path: string, ramGib: number): string {
  writeFileSync(
    path,
    `import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
const bytes = ${ramGib} * 1024 ** 3
os.totalmem = () => bytes
os.freemem = () => bytes
syncBuiltinESMExports()
`,
  )
  return path
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-fit-card-vram-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, NEMOTRON)
seedHfStub(hfRoot, QWEN4B)

try {
  async function runCase(name: string, opts: { ramGib: number; repo: string; context: number; deviceName: string; totalMib: number; freeMib: number; projectedMib: number; meetsTarget: boolean }) {
    const dir = join(scratch, name)
    const home = join(dir, 'home')
    const cfg = join(dir, 'cfg')
    const bin = join(dir, 'bin')
    const capture = join(dir, 'launched.jsonl')
    mkdirSync(home, { recursive: true })
    mkdirSync(cfg, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeStandIn(bin, { deviceName: opts.deviceName, totalMib: opts.totalMib, freeMib: opts.freeMib, projectedMib: opts.projectedMib, meetsTarget: opts.meetsTarget, capture })
    const preload = writeRamPreload(join(dir, 'preload.mjs'), opts.ramGib)
    const port = await freePort()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      MERCURY_CONFIG_DIR: cfg,
      HF_HUB_CACHE: hfRoot,
      PATH: `${bin}:${dirname(nodeBinPath())}:/usr/bin:/bin`,
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER
    const result = spawnSync(nodeBinPath(), [DIST, '--local-engine', 'serve', opts.repo, '--context', String(opts.context), '--port', String(port)], {
      encoding: 'utf8',
      env,
      timeout: 30_000,
    })
    const launched = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean) : []
    return { status: result.status, output: `${result.stdout}\n${result.stderr}`.trim(), launched }
  }

  const busy24 = await runCase('busy24', {
    ramGib: 16,
    repo: NEMOTRON.repo,
    context: 65536,
    deviceName: 'NVIDIA GeForce RTX 4090',
    totalMib: 24564,
    freeMib: 22500,
    projectedMib: 23403,
    meetsTarget: false,
  })
  check('24 GB CUDA card with 22500 MiB free refuses Nemotron 64k (23403 MiB) and never spawns llama-server', busy24.status === 1 && busy24.launched.length === 0, `status=${busy24.status} launched=${busy24.launched.length} out=${busy24.output.slice(0, 300)}`)

  const projBusy8 = await runCase('proj-busy8', {
    ramGib: 8,
    repo: QWEN4B.repo,
    context: 65536,
    deviceName: 'NVIDIA GeForce RTX 4060 Laptop',
    totalMib: 8188,
    freeMib: 6000,
    projectedMib: 5400,
    meetsTarget: false,
  })
  check('8 GB CUDA card with 6000 MiB free refuses when llama.cpp projects 5400 MiB (+819 MiB reserve > 6000 MiB free)', projBusy8.status === 1 && projBusy8.launched.length === 0 && projBusy8.output.includes('llama.cpp projects'), `status=${projBusy8.status} launched=${projBusy8.launched.length} out=${projBusy8.output.slice(0, 300)}`)

  const idle24 = await runCase('idle24', {
    ramGib: 16,
    repo: NEMOTRON.repo,
    context: 65536,
    deviceName: 'NVIDIA GeForce RTX 4090',
    totalMib: 24564,
    freeMib: 24564,
    projectedMib: 23403,
    meetsTarget: true,
  })
  check('idle 24 GB CUDA card (24564 MiB free) admits Nemotron 64k with --n-gpu-layers all', idle24.launched.length === 1 && idle24.launched[0]!.includes('"--n-gpu-layers","all"'), `status=${idle24.status} launched=${idle24.launched.join(' · ')} out=${idle24.output.slice(0, 300)}`)
} finally {
  removeScratch(scratch)
}

console.log(`discrete card free VRAM: ${failures} failed`)
process.exit(failures ? 1 : 0)
