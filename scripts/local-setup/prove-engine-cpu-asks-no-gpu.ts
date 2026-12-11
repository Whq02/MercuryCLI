#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const at = process.argv.indexOf('--dist')
const DIST = resolve(at >= 0 ? process.argv[at + 1]! : (process.env.MERCURY_DIST ?? 'dist/mercury.mjs'))
const RULE = 'runServe (src/models/local-engine/server/serve.ts) hands its --backend to resolveLlamaServer (src/models/local-engine/server/llama.ts), which reads --list-devices only for a start that may use a GPU'
const WAIT_MS = 90_000

const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${RULE}`}`)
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

const STAND_IN = `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
const note = row => appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(row) + '\\n')
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --device none --n-gpu-layers all --fit on --fit-target --fit-ctx --cache-ram --no-webui')
  process.exit(0)
}
if (args.includes('--list-devices')) {
  note({ asked: 'list-devices' })
  if (process.env.STAND_IN_DEVICES === 'never') setInterval(() => undefined, 1000)
  else {
    console.log('Available devices:')
    console.log('  MTL0: Apple M1 (5461 MiB, 5461 MiB free)')
    process.exit(0)
  }
} else if (args.includes('-lv')) process.exit(1)
else {
  note({ asked: 'start', args })
  process.exit(42)
}
`

type Row = { asked: 'list-devices' } | { asked: 'start'; args: string[] }

async function serve(dir: string, root: string, backend: 'cpu' | 'auto', devices: 'never' | 'answer'): Promise<{ rows: Row[]; out: string }> {
  const home = join(dir, 'home')
  const cfg = join(dir, 'cfg')
  const bin = join(dir, 'bin')
  const capture = join(dir, 'asked.jsonl')
  for (const made of [home, cfg, bin]) mkdirSync(made, { recursive: true })
  const script = join(bin, 'stand-in.mjs')
  writeFileSync(script, STAND_IN)
  writeLlamaServerStandIn(bin, script)
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    MERCURY_CONFIG_DIR: cfg,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    HF_HUB_CACHE: root,
    HF_ENDPOINT: 'http://127.0.0.1:1',
    STAND_IN_CAPTURE: capture,
    STAND_IN_DEVICES: devices,
    PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
    ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1' }),
  }
  const child = spawn(nodeBinPath(), [DIST, '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(await freePort()), '--backend', backend], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true })
  let out = ''
  child.stdout.on('data', chunk => (out += String(chunk)))
  child.stderr.on('data', chunk => (out += String(chunk)))
  const rows = (): Row[] => (existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(text => JSON.parse(text) as Row) : [])
  const settled = (): boolean => rows().some(row => row.asked === 'start') || (devices === 'never' && rows().some(row => row.asked === 'list-devices'))
  const deadline = Date.now() + WAIT_MS
  while (!settled() && child.exitCode === null && Date.now() < deadline) await new Promise(done => setTimeout(done, 25))
  if (child.exitCode === null) {
    const gone = new Promise(done => child.once('exit', done))
    try {
      if (process.platform === 'win32' || child.pid === undefined) child.kill('SIGKILL')
      else process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
    await gone
  }
  return { rows: rows(), out }
}

if (!existsSync(DIST)) {
  console.error(`x built bundle absent: ${DIST}; run bun run build.ts first`)
  process.exit(2)
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'engine-cpu-')))
try {
  const root = join(scratch, 'hf')
  const base = join(root, `models--${QWEN2B.repo.replace('/', '--')}`)
  for (const target of [join(base, 'blobs', QWEN2B.sha256), join(base, 'snapshots', QWEN2B.revision, QWEN2B.file)]) {
    mkdirSync(dirname(target), { recursive: true })
    const fd = openSync(target, 'w')
    ftruncateSync(fd, QWEN2B.bytes)
    closeSync(fd)
  }
  const asks = (rows: Row[]): string => rows.map(row => row.asked).join(' → ') || 'nothing'

  const cpu = await serve(join(scratch, 'cpu'), root, 'cpu', 'never')
  const cpuStart = cpu.rows.find(row => row.asked === 'start')
  check('--backend cpu starts llama.cpp on the CPU without asking it for its devices, though that question would never be answered', cpuStart !== undefined && cpuStart.asked === 'start' && cpuStart.args.join(' ').includes('--device none') && !cpu.rows.some(row => row.asked === 'list-devices'), `llama-server was asked: ${asks(cpu.rows)} · ${cpu.out.slice(-200)}`)

  const auto = await serve(join(scratch, 'auto'), root, 'auto', 'answer')
  const autoStart = auto.rows.find(row => row.asked === 'start')
  check('--backend auto still asks for the devices first and starts on the GPU they name', auto.rows[0]?.asked === 'list-devices' && autoStart !== undefined && autoStart.asked === 'start' && autoStart.args.join(' ').includes('--n-gpu-layers all'), `llama-server was asked: ${asks(auto.rows)} · ${auto.out.slice(-200)}`)
} finally {
  removeScratch(scratch)
}

console.log(`engine cpu asks no gpu: ${failures} failed`)
process.exit(failures ? 1 : 0)
