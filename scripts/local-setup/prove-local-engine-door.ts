#!/usr/bin/env bun
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { builtRun, builtWorld } from '../lib/builtProduct.ts'
import { standInMachineEnv, writeLlamaServerStandIn, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const WAIT_MS = 90_000
const QWEN2B = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
  bytes: 1_280_835_840,
}
const MAC_8GB = { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1' } as const
const STAND_IN = `import { appendFileSync, statSync } from 'node:fs'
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
  const model = args[args.indexOf('--model') + 1]
  const found = statSync(model, { throwIfNoEntry: false })
  note({ asked: 'start', args, model, bytes: found?.size ?? null, ino: found?.ino ?? null })
  if (found === undefined) {
    console.error("error: failed to load model '" + model + "'")
    process.exit(1)
  }
  process.exit(42)
}
`

type World = ReturnType<typeof builtWorld>
type Start = { asked: 'start'; args: string[]; model: string; bytes: number | null; ino: number | null }
type Row = { asked: 'list-devices' } | Start
type Ran = { status: number | null; out: string; rows: Row[]; starts: Start[] }

let failures = 0
const claim = (rule: string) => (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${rule}`}`)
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

function sparse(path: string, bytes: number): void {
  mkdirSync(dirname(path), { recursive: true })
  const fd = openSync(path, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
}

function cacheOf(dir: string, bytes: number): { root: string; blob: string; snapshot: string } {
  const root = join(dir, 'hf')
  const base = join(root, `models--${QWEN2B.repo.replace('/', '--')}`)
  const blob = join(base, 'blobs', QWEN2B.sha256)
  sparse(blob, bytes)
  return { root, blob, snapshot: join(base, 'snapshots', QWEN2B.revision, QWEN2B.file) }
}

async function engine(root: string, argv: string[], opts: { world?: World; machine?: StandInMachineSpec; devices?: 'never' | 'answer' } = {}): Promise<Ran> {
  const made = opts.world ?? builtWorld()
  const bin = join(made.home, 'bin')
  const capture = join(made.home, 'asked.jsonl')
  mkdirSync(bin, { recursive: true })
  const script = join(bin, 'stand-in.mjs')
  writeFileSync(script, STAND_IN)
  writeLlamaServerStandIn(bin, script)
  const ran = await builtRun(['--local-engine', ...argv], {
    world: made,
    timeoutMs: WAIT_MS,
    env: {
      USERPROFILE: made.home,
      HF_HUB_CACHE: root,
      HF_ENDPOINT: 'http://127.0.0.1:1',
      STAND_IN_CAPTURE: capture,
      STAND_IN_DEVICES: opts.devices ?? 'answer',
      PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
      ...standInMachineEnv(opts.machine ?? MAC_8GB),
    },
  })
  const rows = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Row) : []
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, rows, starts: rows.filter((row): row is Start => row.asked === 'start') }
}

const serveArgs = async (...more: string[]): Promise<string[]> => ['serve', QWEN2B.repo, '--context', '32768', '--port', String(await freePort()), ...more]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-engine-door-')))
try {
  const cached = cacheOf(join(scratch, 'cached'), QWEN2B.bytes)
  sparse(cached.snapshot, QWEN2B.bytes)
  {
    const check = claim('admitLocalEngineStart in src/models/local-fit/gate.ts admits or refuses a start before runServe (src/models/local-engine/server/serve.ts) spawns llama.cpp')
    const [short, critical, warning] = await Promise.all([
      engine(cached.root, await serveArgs(), { machine: { ...MAC_8GB, freeRamGib: 0.8, memoryPressureLevel: 1 } }),
      engine(cached.root, await serveArgs(), { machine: { ...MAC_8GB, memoryPressureLevel: 4 } }),
      engine(cached.root, await serveArgs(), { machine: { ...MAC_8GB, memoryPressureLevel: 2 } }),
    ])
    check('on an 8 GB Mac with 0.8 GiB free, mercury --local-engine serve of Qwen3.5 2B at 32k says what is short and that the start is refused, and starts no llama-server', short.status === 1 && short.starts.length === 0 && short.out.includes('free 0.9 GiB more') && short.out.includes('the start is refused until that much is free'), `status=${short.status} starts=${short.starts.length} out=${short.out.slice(0, 300)}`)
    check('with 6.0 GiB free and macOS at critical memory pressure (level 4), it refuses and starts no llama-server', critical.status === 1 && critical.starts.length === 0 && critical.out.includes('macOS reports critical memory pressure right now'), `status=${critical.status} starts=${critical.starts.length} out=${critical.out.slice(0, 300)}`)
    check('with 6.0 GiB free and macOS at warning memory pressure (level 2), it starts llama-server', warning.starts.length === 1, `status=${warning.status} starts=${warning.starts.length} out=${warning.out.slice(0, 300)}`)
  }
  {
    const check = claim('runServe (src/models/local-engine/server/serve.ts) hands its --backend to resolveLlamaServer (src/models/local-engine/server/llama.ts), which reads --list-devices only for a start that may use a GPU')
    const asks = (rows: Row[]): string => rows.map(row => row.asked).join(' → ') || 'nothing'
    const cpu = await engine(cached.root, await serveArgs('--backend', 'cpu'), { devices: 'never' })
    const cpuStart = cpu.rows.find(row => row.asked === 'start')
    check('--backend cpu starts llama.cpp on the CPU without asking it for its devices, though that question would never be answered', cpuStart !== undefined && cpuStart.asked === 'start' && cpuStart.args.join(' ').includes('--device none') && !cpu.rows.some(row => row.asked === 'list-devices'), `llama-server was asked: ${asks(cpu.rows)} · ${cpu.out.slice(-200)}`)
    const auto = await engine(cached.root, await serveArgs('--backend', 'auto'))
    const autoStart = auto.rows.find(row => row.asked === 'start')
    check('--backend auto still asks for the devices first and starts on the GPU they name', auto.rows[0]?.asked === 'list-devices' && autoStart !== undefined && autoStart.asked === 'start' && autoStart.args.join(' ').includes('--n-gpu-layers all'), `llama-server was asked: ${asks(auto.rows)} · ${auto.out.slice(-200)}`)
  }
  {
    const check = claim('runServe in src/models/local-engine/server/serve.ts places the snapshot path through ggufLaunchFile of src/models/local-engine/server/pull.ts before llama.cpp is started')
    const whole = cacheOf(join(scratch, 'whole'), QWEN2B.bytes)
    const world = builtWorld()
    const listed = await engine(whole.root, ['models'], { world })
    check('a whole blob with no snapshot folder is listed as on disk', listed.status === 0 && listed.out.includes(`${QWEN2B.repo}:`) && listed.out.split('\n').find(line => line.startsWith(QWEN2B.repo))!.endsWith('on disk'), listed.out.slice(0, 300))
    const blobBefore = statSync(whole.blob)
    const served = await engine(whole.root, await serveArgs(), { world })
    const start = served.starts.at(-1)
    check('serve starts llama.cpp on a model file that is there, with every byte of the blob', start !== undefined && start.model === whole.snapshot && start.bytes === QWEN2B.bytes, `llama.cpp was started ${served.starts.length} time(s)${start !== undefined ? ` on ${start.model} (${start.bytes === null ? 'no such file' : `${start.bytes} bytes`})` : ''} · ${served.out.slice(-300)}`)
    check('nothing was downloaded or rewritten: the blob is the file it was', statSync(whole.blob).ino === blobBefore.ino && statSync(whole.blob).mtimeMs === blobBefore.mtimeMs && statSync(whole.snapshot, { throwIfNoEntry: false })?.size === QWEN2B.bytes, `blob inode ${blobBefore.ino} → ${statSync(whole.blob).ino} · snapshot ${statSync(whole.snapshot, { throwIfNoEntry: false })?.size ?? 'absent'}`)
    if (process.platform !== 'win32') {
      const dangling = cacheOf(join(scratch, 'dangling'), QWEN2B.bytes)
      mkdirSync(dirname(dangling.snapshot), { recursive: true })
      symlinkSync('../../blobs/gone', dangling.snapshot)
      const relinked = await engine(dangling.root, await serveArgs())
      check('a snapshot link that points at nothing is replaced before llama.cpp is started', relinked.starts.at(-1)?.bytes === QWEN2B.bytes && !existsSync(join(dirname(dangling.blob), 'gone')), `started on ${relinked.starts.at(-1)?.model} (${relinked.starts.at(-1)?.bytes ?? 'no such file'}) · ${relinked.out.slice(-300)}`)
    }
    const part = cacheOf(join(scratch, 'part'), QWEN2B.bytes - 1)
    const refused = await engine(part.root, await serveArgs())
    check('a blob one byte short is still refused as not in the cache, and llama.cpp is not started', refused.status === 1 && refused.starts.length === 0 && refused.out.includes('is not in the Hugging Face cache'), `status ${refused.status} · starts ${refused.starts.length} · ${refused.out.slice(0, 300)}`)
  }
} finally {
  removeScratch(scratch)
}

console.log(`local engine door: ${failures} failed`)
process.exit(failures ? 1 : 0)
