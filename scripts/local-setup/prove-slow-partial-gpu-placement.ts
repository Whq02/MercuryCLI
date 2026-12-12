#!/usr/bin/env bun
import { childEnded } from '../lib/processGroup.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { standInMachineEnv, writeLlamaServerStandIn, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { searchPath } from '../lib/platformPath.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const DIST = resolve(process.env.MERCURY_DIST ?? 'dist/mercury.mjs')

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

const COPYEDIT_Q3 = {
  repo: 'jialinyyzz/humanizer',
  id: 'humanizer-q3-qat',
  file: 'humanizer-12b-Q3-QAT.gguf',
  bytes: 5_587_794_816,
  sha256: '307bbfdf66fb22bf98aaa93fe7d54a713bf167e646073dc0cf10870b1525eb94',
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

function writeLiveStandInLlama(dir: string, opts: { deviceLine: string; capture: string; offloadedLine?: string; projectedMib?: number; totalMib?: number; freeMib?: number; targetMib?: number }): void {
  const script = join(dir, 'stand-in.mjs')
  writeFileSync(join(dir, 'stand-in.json'), JSON.stringify({ targetMib: 205, projectedMib: 1420, totalMib: 2047, freeMib: 1660, ...opts }))
  writeFileSync(
    script,
    `import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
const given = JSON.parse(readFileSync(join(dirname(process.argv[1]), 'stand-in.json'), 'utf8'))
const args = process.argv.slice(2)
const after = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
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
  console.log('  ' + given.deviceLine)
  process.exit(0)
}
if (args.includes('-lv')) {
  const target = Number(after('--fit-target') ?? given.targetMib)
  const proj = given.projectedMib
  const total = given.totalMib
  const free = given.freeMib
  console.error('memory breakdown [MiB]')
  console.error(\`| - CUDA0 (NVIDIA GeForce GTX 965M) | \${total} = \${free} + (0 + 0 + 0) |\`)
  console.error(\`projected to use \${proj} MiB of device memory vs. \${free} MiB of free device memory\`)
  console.error(\`will leave \${Math.max(0, free - proj)} >= \${target} MiB of free device memory\`)
  process.exit(0)
}
appendFileSync(given.capture, JSON.stringify(args) + '\\n')
if (given.offloadedLine) console.error(given.offloadedLine)
const port = Number(after('--port') ?? 8080)
const ctx = Number(after('--ctx-size') ?? after('-c') ?? 32768)
const modelPath = after('--model') ?? after('-m') ?? ''
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') return res.end('{"status":"ok"}')
  if (req.url === '/props') return res.end(JSON.stringify({ model_path: modelPath, default_generation_settings: { n_ctx: ctx } }))
  let body = ''
  req.on('data', chunk => (body += chunk))
  req.on('end', () => {
    if (req.url === '/tokenize') return res.end(JSON.stringify({ tokens: ['a', 'b'] }))
    res.end(JSON.stringify({ content: 'All teams can use the new release of the reporting tool now. Its export function is redesigned, and the dashboard loads in about two seconds instead of nine.', stop_type: 'eos' }))
  })
})
server.listen(port, '127.0.0.1')
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))
`,
  )
  writeLlamaServerStandIn(dir, script)
}

async function runServeAndHealth(dir: string, hfRoot: string, repo: string, context: number, standIn: StandInMachineSpec, deviceLine: string, offloadedLine?: string) {
  const home = join(dir, 'home')
  const cfg = join(dir, 'cfg')
  const bin = join(dir, 'bin')
  const capture = join(dir, 'starts.jsonl')
  mkdirSync(home, { recursive: true })
  mkdirSync(cfg, { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeLiveStandInLlama(bin, { deviceLine, capture, ...(offloadedLine !== undefined ? { offloadedLine } : {}) })
  const port = await freePort()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    MERCURY_CONFIG_DIR: cfg,
    HF_HUB_CACHE: hfRoot,
    PATH: searchPath(bin, dirname(nodeBinPath()), '/usr/bin', '/bin'),
    ...standInMachineEnv(standIn),
  }
  delete env.MERCURY_HOME
  delete env.MERCURY_DIST
  delete env.MERCURY_CRITTER

  let child: ChildProcess | undefined
  let stderr = ''
  try {
    child = spawn(nodeBinPath(), [DIST, '--local-engine', 'serve', repo, '--context', String(context), '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stderr?.on('data', chunk => { stderr += String(chunk) })
    child.stdout?.on('data', chunk => { stderr += String(chunk) })
    const deadline = Date.now() + 20_000
    let health: Record<string, unknown> | undefined
    while (Date.now() < deadline && !childEnded(child)) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })
        if (res.status === 200) {
          health = (await res.json()) as Record<string, unknown>
          break
        }
      } catch {
      }
      await new Promise(r => setTimeout(r, 150))
    }
    const launched = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
    return { health, stderr, argv: launched[0] ?? [] }
  } finally {
    child?.kill('SIGTERM')
    await new Promise(r => setTimeout(r, 200))
    if (child && !childEnded(child)) child.kill('SIGKILL')
  }
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}

const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'partial-gpu-placement-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, QWEN2B)
seedHfStub(hfRoot, QWEN4B)

try {
  const gtx965m: StandInMachineSpec = { kind: 'discrete', platform: 'win32', ramGib: 15.9, freeRamGib: 7.1, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2047 / 1024, freeVramGib: 1660 / 1024 }
  const devLine = 'CUDA0: NVIDIA GeForce GTX 965M (2047 MiB, 1660 MiB free)'

  const q2b = await runServeAndHealth(join(scratch, 'q2b'), hfRoot, QWEN2B.repo, 32_768, gtx965m, devLine, 'load_tensors: offloaded 21/29 layers to GPU')
  check(
    'GTX 965M 2 GB + Qwen3.5 2B @ 32k launches llama.cpp with --fit on --fit-target 205 --fit-ctx 32768 (no --n-gpu-layers, no --device none)',
    flagOf(q2b.argv, '--fit') === 'on' && flagOf(q2b.argv, '--fit-target') === '205' && flagOf(q2b.argv, '--fit-ctx') === '32768' && !q2b.argv.includes('--n-gpu-layers') && !q2b.argv.includes('--device'),
    `argv=${JSON.stringify(q2b.argv)}`,
  )
  check(
    'serving line reports CUDA + CPU with the offloaded layer split llama.cpp logged',
    q2b.stderr.includes('CUDA + CPU') && q2b.stderr.includes('21/29 layers on GPU'),
    `stderr=${q2b.stderr.slice(-300)}`,
  )
  check(
    '/health reports backend=cuda, placement=gpu-cpu, and gpu_layers={offloaded:21,total:29}',
    q2b.health?.backend === 'cuda' && q2b.health?.placement === 'gpu-cpu' && (q2b.health?.gpu_layers as { offloaded?: number; total?: number } | undefined)?.offloaded === 21 && (q2b.health?.gpu_layers as { offloaded?: number; total?: number } | undefined)?.total === 29,
    `health=${JSON.stringify(q2b.health)}`,
  )

  const q4b = await runServeAndHealth(join(scratch, 'q4b'), hfRoot, QWEN4B.repo, 32_768, gtx965m, devLine)
  check(
    'GTX 965M 2 GB + Qwen3.5 4B @ 32k (only 38% fits on card) stays CPU-only (--device none) with placement=cpu',
    flagOf(q4b.argv, '--device') === 'none' && q4b.health?.backend === 'cpu' && q4b.health?.placement === 'cpu',
    `argv=${JSON.stringify(q4b.argv)} health=${JSON.stringify(q4b.health)}`,
  )

  const ceDir = join(scratch, 'copyedit-q3')
  const ceHome = join(ceDir, 'home')
  const ceCfg = join(ceHome, '.mercury')
  const ceBin = join(ceDir, 'bin')
  const ceCapture = join(ceDir, 'starts.jsonl')
  const bankModel = join(ceHome, 'mercury-model-bank', COPYEDIT_Q3.repo.replace('/', '--'))
  const weights = join(bankModel, COPYEDIT_Q3.file)
  mkdirSync(join(ceCfg, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  mkdirSync(ceBin, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, COPYEDIT_Q3.bytes)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${COPYEDIT_Q3.sha256}  ${COPYEDIT_Q3.file}\n`)
  writeFileSync(join(ceCfg, 'host', 'bank.json'), JSON.stringify({ models: { [`${COPYEDIT_Q3.repo}\n${COPYEDIT_Q3.file}`]: { path: bankModel, bytes: COPYEDIT_Q3.bytes, verifiedAt: new Date().toISOString(), sha256: COPYEDIT_Q3.sha256, check: 'manifest' } } }))
  writeLiveStandInLlama(ceBin, { deviceLine: 'CUDA0: NVIDIA GeForce RTX 3060 Laptop GPU (6144 MiB, 6144 MiB free)', capture: ceCapture, totalMib: 6144, freeMib: 6144, projectedMib: 5400, targetMib: 614 })
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_ce_partial', name: 'Copyedit', input: { text: 'The new release of the reporting tool is now available for all teams. The export function has been redesigned, and the dashboard now loads in about two seconds instead of nine.' }, whenSaid: 'rewrite' },
      { kind: 'text', text: 'noted', whenSaid: 'rewrite' },
    ],
    async runner => {
      let turn = 0
      const say = async (words: string) => {
        turn++
        await runner.prompt(words)
        await runner.waitFor(`turn ${turn}`, candidate => candidate.type === 'outcome' && (candidate as { turn?: number }).turn === turn, 60_000)
      }
      await say(`/copyedit use ${COPYEDIT_Q3.id}`)
      await say('rewrite')
    },
    {
      env: {
        HOME: ceHome,
        USERPROFILE: ceHome,
        MERCURY_CONFIG_DIR: ceCfg,
        PATH: searchPath(ceBin, '/usr/bin', '/bin', dirname(nodeBinPath())),
        ...standInMachineEnv({ kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce RTX 3060 Laptop GPU', vramGib: 6 }),
      },
    },
  )
  const ceArgs = existsSync(ceCapture) ? (JSON.parse(readFileSync(ceCapture, 'utf8').split('\n').filter(Boolean)[0] ?? '[]') as string[]) : []
  check(
    'Copyedit on Windows 16 GB + 6 GB GPU runs Humanizer Q3-QAT (5.85 GiB vs 5.4 GiB card) with --fit on --fit-target 614 --fit-ctx 4096',
    flagOf(ceArgs, '--fit') === 'on' && flagOf(ceArgs, '--fit-target') === '614' && flagOf(ceArgs, '--fit-ctx') === '4096' && !ceArgs.includes('-ngl') && !ceArgs.includes('--n-gpu-layers'),
    `ceArgs=${JSON.stringify(ceArgs)}`,
  )
} finally {
  removeScratch(scratch)
}

console.log(`partial gpu placement: ${failures} failed`)
process.exit(failures ? 1 : 0)
