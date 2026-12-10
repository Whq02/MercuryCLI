#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { standInMachineEnv, writeLlamaServerStandIn, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = resolve(process.env.MERCURY_DIST ?? 'dist/mercury.mjs')

const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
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

function seedHfStub(hfRoot: string): void {
  const base = join(hfRoot, `models--${QWEN2B.repo.replace('/', '--')}`)
  const blobDir = join(base, 'blobs')
  const snapDir = join(base, 'snapshots', QWEN2B.revision)
  mkdirSync(blobDir, { recursive: true })
  mkdirSync(snapDir, { recursive: true })
  for (const target of [join(blobDir, QWEN2B.sha256), join(snapDir, QWEN2B.file)]) {
    const fd = openSync(target, 'w')
    ftruncateSync(fd, QWEN2B.bytes)
    closeSync(fd)
  }
}

function writeStandIn(dir: string): void {
  const script = join(dir, 'stand-in.mjs')
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --fit on --fit-target --fit-ctx --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  console.log('Available devices:')
  console.log('  MTL0: Apple M1 (5461 MiB, 5461 MiB free)')
  process.exit(0)
}
if (args.includes('-lv')) {
  process.exit(1)
}
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(args) + '\\n')
process.exit(42)
`,
  )
  writeLlamaServerStandIn(dir, script)
}

async function runServe(dir: string, hfRoot: string, standIn: StandInMachineSpec) {
  const home = join(dir, 'home')
  const cfg = join(dir, 'cfg')
  const bin = join(dir, 'bin')
  const capture = join(dir, 'starts.jsonl')
  mkdirSync(home, { recursive: true })
  mkdirSync(cfg, { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeStandIn(bin)
  const port = await freePort()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    MERCURY_CONFIG_DIR: cfg,
    HF_HUB_CACHE: hfRoot,
    STAND_IN_CAPTURE: capture,
    PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
    ...standInMachineEnv(standIn),
  }
  delete env.MERCURY_HOME
  delete env.MERCURY_DIST
  delete env.MERCURY_CRITTER
  return await new Promise<{ status: number | null; out: string; starts: string[][] }>(resolveRun => {
    const child = spawn(nodeBinPath(), [DIST, '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    child.stdout?.on('data', chunk => { out += String(chunk) })
    child.stderr?.on('data', chunk => { out += String(chunk) })
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    child.once('exit', code => {
      clearTimeout(timer)
      const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
      resolveRun({ status: code, out, starts })
    })
  })
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'serve-memory-gate-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot)

try {
  const [short, critical, warning] = await Promise.all([
    runServe(join(scratch, 'short'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 0.8, chip: 'Apple M1', memoryPressureLevel: 1 }),
    runServe(join(scratch, 'critical'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1', memoryPressureLevel: 4 }),
    runServe(join(scratch, 'warning'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1', memoryPressureLevel: 2 }),
  ])

  check(
    'on an 8 GB Mac with 0.8 GiB free, mercury --local-engine serve of Qwen3.5 2B at 32k says what is short and that the start is refused, and starts no llama-server',
    short.status === 1 && short.starts.length === 0 && short.out.includes('free 0.9 GiB more') && short.out.includes('the start is refused until that much is free'),
    `status=${short.status} starts=${short.starts.length} out=${short.out.slice(0, 300)}`,
  )
  check(
    'with 6.0 GiB free and macOS at critical memory pressure (level 4), it refuses and starts no llama-server',
    critical.status === 1 && critical.starts.length === 0 && critical.out.includes('macOS reports critical memory pressure right now'),
    `status=${critical.status} starts=${critical.starts.length} out=${critical.out.slice(0, 300)}`,
  )
  check(
    'with 6.0 GiB free and macOS at warning memory pressure (level 2), it starts llama-server',
    warning.starts.length === 1,
    `status=${warning.status} starts=${warning.starts.length} out=${warning.out.slice(0, 300)}`,
  )
} finally {
  removeScratch(scratch)
}

console.log(`serve memory gate: ${failures} failed`)
process.exit(failures ? 1 : 0)
