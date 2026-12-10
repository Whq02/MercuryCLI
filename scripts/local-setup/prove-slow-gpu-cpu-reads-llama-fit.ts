#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { searchPath } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = resolve(process.env.MERCURY_DIST ?? 'dist/mercury.mjs')
const MIB = 1024 ** 2

const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}

const STAND_IN = `import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const card = JSON.parse(readFileSync(join(dirname(process.argv[1]), 'card.json'), 'utf8'))
const args = process.argv.slice(2)
const after = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const say = line => process.stderr.write(line + '\\n')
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
  console.log('  CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)')
  process.exit(0)
}
const breakdown = (self, model, context, compute, unaccounted) => {
  say('I common_memory_breakdown_print: | memory breakdown [MiB] | total   free    self   model   context   compute    unaccounted |')
  say(\`I common_memory_breakdown_print: |   - CUDA0 (GTX 965M)   |  2047 = 1660 + (\${String(self).padStart(4)} = \${String(model).padStart(5)} + \${String(context).padStart(7)} + \${String(compute).padStart(7)}) + \${String(unaccounted).padStart(12)} |\`)
  say(\`I common_memory_breakdown_print: |   - Host               |                  445 =   397 +       0 +      48                |\`)
}
if (args.includes('-lv')) {
  const target = Number(after('--fit-target') ?? 1024)
  setTimeout(() => {
    say('I cmn  common_fit_a: fitting params to device memory ...')
    breakdown(1698, 1211, 403, 84, -1310)
    say('I common_params_fit_impl: projected to use 1698 MiB of device memory vs. 1660 MiB of free device memory')
    say(\`I common_params_fit_impl: cannot meet free memory target of \${target} MiB, need to reduce device memory by \${1698 + target - 1660} MiB\`)
    if (!args.includes('--fit')) {
      say('W common_fit_params: failed to fit params to free device memory: n_gpu_layers already set by user to -2, abort')
      say('I common_fit_params: fitting params to free memory took 0.55 seconds')
      say('I load_tensors: loading model tensors, this can take a while... (load_mode = mmap)')
      return
    }
    setTimeout(() => {
      breakdown(161, 0, 0, 161, 225)
      breakdown(1538, 1072, 336, 129, -1150)
      breakdown(1430, 968, 332, 129, -1043)
      if (card.fits) {
        say('I common_params_fit_impl:   - CUDA0 (NVIDIA GeForce GTX 965M): 18 layers,   1430 MiB used,    229 MiB free')
        say('I common_fit_params: successfully fit params to free device memory')
      }
      say('I common_fit_params: fitting params to free memory took 3.34 seconds')
      say('I load_tensors: loading model tensors, this can take a while... (load_mode = mmap)')
    }, card.resultAfterMs)
  }, card.firstAfterMs)
  setTimeout(() => process.exit(0), 120_000)
} else {
  appendFileSync(card.capture, JSON.stringify(args) + '\\n')
  process.exit(42)
}
`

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

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)

type Kept = { projectedBytes: number; targetBytes: number; meetsTarget: boolean }

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'gpu-cpu-reads-fit-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, QWEN2B)

try {
  async function serveOnTheCard(name: string, card: { fits: boolean; firstAfterMs: number; resultAfterMs: number }) {
    const dir = join(scratch, name)
    const home = join(dir, 'home')
    const cfg = join(dir, 'cfg')
    const bin = join(dir, 'bin')
    const capture = join(dir, 'launched.jsonl')
    mkdirSync(home, { recursive: true })
    mkdirSync(cfg, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'card.json'), JSON.stringify({ ...card, capture }))
    writeFileSync(join(bin, 'stand-in.mjs'), STAND_IN)
    writeLlamaServerStandIn(bin, join(bin, 'stand-in.mjs'))
    const port = await freePort()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      MERCURY_CONFIG_DIR: cfg,
      HF_HUB_CACHE: hfRoot,
      PATH: searchPath(bin, dirname(nodeBinPath()), '/usr/bin', '/bin'),
      ...standInMachineEnv({ kind: 'discrete', platform: 'win32', ramGib: 15.9, freeRamGib: 7.1, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2047 / 1024, freeVramGib: 1660 / 1024 }),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER
    const began = Date.now()
    const result = spawnSync(nodeBinPath(), [DIST, '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(port)], { encoding: 'utf8', env, timeout: 90_000 })
    const launched = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
    const keptFile = join(cfg, 'local-setup', 'fit-projections.json')
    const kept = existsSync(keptFile) ? Object.values(JSON.parse(readFileSync(keptFile, 'utf8')) as Record<string, Kept>) : []
    return { argv: launched[0] ?? [], kept, output: `${result.stdout}\n${result.stderr}`.trim(), seconds: (Date.now() - began) / 1000 }
  }
  const onGpuAndCpu = (argv: readonly string[]): boolean => flagOf(argv, '--fit') === 'on' && flagOf(argv, '--fit-target') === '205' && flagOf(argv, '--fit-ctx') === '32768' && !argv.includes('--device') && !argv.includes('--n-gpu-layers')
  const keptLines = (kept: readonly Kept[]): string => kept.map(row => `${row.projectedBytes / MIB} MiB · target ${row.targetBytes / MIB} MiB · ${row.meetsTarget ? 'meets' : 'misses'}`).join('; ')

  const fits = await serveOnTheCard('fits', { fits: true, firstAfterMs: 300, resultAfterMs: 1500 })
  check(
    'GTX 965M 2 GB + Qwen3.5 2B @ 32k: llama.cpp\'s projection before its fit misses the 205 MiB target and its fit puts 18 layers on the card, so the start is GPU + CPU (--fit on --fit-target 205 --fit-ctx 32768, no --device none)',
    onGpuAndCpu(fits.argv),
    `argv=${JSON.stringify(fits.argv)} out=${fits.output.slice(-400)}`,
  )
  check(
    'the GPU + CPU projection kept for the next start is the fit\'s own result: 1430 MiB on the card, the target met',
    fits.kept.some(row => row.projectedBytes === 1430 * MIB && row.targetBytes === 205 * MIB && row.meetsTarget),
    `kept: ${keptLines(fits.kept)}`,
  )

  const noFit = await serveOnTheCard('no-fit', { fits: false, firstAfterMs: 300, resultAfterMs: 1500 })
  check(
    'a fit that does not report success leaves the projection before it, and the 2B starts on the CPU (--device none)',
    flagOf(noFit.argv, '--device') === 'none' && !noFit.kept.some(row => row.meetsTarget),
    `argv=${JSON.stringify(noFit.argv)} kept: ${keptLines(noFit.kept)} out=${noFit.output.slice(-400)}`,
  )

  const slow = await serveOnTheCard('slow-fit', { fits: true, firstAfterMs: 12_000, resultAfterMs: 12_000 })
  check(
    `a fit still running when the projection's 20 s are up gives no projection: nothing is kept, so the next start asks again, and this one is GPU + CPU (${slow.seconds.toFixed(1)} s)`,
    onGpuAndCpu(slow.argv) && slow.kept.length === 0,
    `argv=${JSON.stringify(slow.argv)} kept: ${keptLines(slow.kept)} out=${slow.output.slice(-400)}`,
  )
} finally {
  removeScratch(scratch)
}

console.log(`gpu + cpu reads llama.cpp's fit: ${failures} failed`)
process.exit(failures ? 1 : 0)
