#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const at = process.argv.indexOf('--dist')
const DIST = resolve(at >= 0 ? process.argv[at + 1]! : (process.env.MERCURY_DIST ?? 'dist/mercury.mjs'))
const RULE = 'runServe in src/models/local-engine/server/serve.ts places the snapshot path through ggufLaunchFile of src/models/local-engine/server/pull.ts before llama.cpp is started'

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

function cacheOf(dir: string, bytes: number): { root: string; blob: string; snapshot: string } {
  const root = join(dir, 'hf')
  const base = join(root, `models--${QWEN2B.repo.replace('/', '--')}`)
  const blob = join(base, 'blobs', QWEN2B.sha256)
  mkdirSync(dirname(blob), { recursive: true })
  const fd = openSync(blob, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
  return { root, blob, snapshot: join(base, 'snapshots', QWEN2B.revision, QWEN2B.file) }
}

function writeStandIn(bin: string): void {
  const script = join(bin, 'stand-in.mjs')
  writeFileSync(
    script,
    `import { appendFileSync, statSync } from 'node:fs'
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
if (args.includes('-lv')) process.exit(1)
const model = args[args.indexOf('--model') + 1]
const found = statSync(model, { throwIfNoEntry: false })
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify({ model, bytes: found?.size ?? null, ino: found?.ino ?? null }) + '\\n')
if (found === undefined) {
  console.error("error: failed to load model '" + model + "'")
  process.exit(1)
}
process.exit(42)
`,
  )
  writeLlamaServerStandIn(bin, script)
}

type Ran = { status: number | null; out: string; starts: Array<{ model: string; bytes: number | null; ino: number | null }> }

async function engine(dir: string, root: string, argv: string[]): Promise<Ran> {
  const home = join(dir, 'home')
  const cfg = join(dir, 'cfg')
  const bin = join(dir, 'bin')
  const capture = join(dir, 'starts.jsonl')
  for (const made of [home, cfg, bin]) mkdirSync(made, { recursive: true })
  writeStandIn(bin)
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    MERCURY_CONFIG_DIR: cfg,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    HF_HUB_CACHE: root,
    HF_ENDPOINT: 'http://127.0.0.1:1',
    STAND_IN_CAPTURE: capture,
    PATH: [bin, dirname(nodeBinPath()), ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin'])].join(delimiter),
    ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1' }),
  }
  return await new Promise<Ran>(done => {
    const child = spawn(nodeBinPath(), [DIST, '--local-engine', ...argv], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    child.stdout.on('data', chunk => (out += String(chunk)))
    child.stderr.on('data', chunk => (out += String(chunk)))
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
    child.once('exit', code => {
      clearTimeout(timer)
      const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Ran['starts'][number]) : []
      done({ status: code, out, starts })
    })
  })
}

const serveArgs = async (): Promise<string[]> => ['serve', QWEN2B.repo, '--context', '32768', '--port', String(await freePort())]

if (!existsSync(DIST)) {
  console.error(`x built bundle absent: ${DIST}; run bun run build.ts first`)
  process.exit(2)
}
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'gguf-blob-')))
try {
  const whole = cacheOf(join(scratch, 'whole'), QWEN2B.bytes)
  const listed = await engine(join(scratch, 'whole'), whole.root, ['models'])
  check('a whole blob with no snapshot folder is listed as on disk', listed.status === 0 && listed.out.includes(`${QWEN2B.repo}:`) && listed.out.split('\n').find(line => line.startsWith(QWEN2B.repo))!.endsWith('on disk'), listed.out.slice(0, 300))
  const blobBefore = statSync(whole.blob)
  const served = await engine(join(scratch, 'whole'), whole.root, await serveArgs())
  const start = served.starts.at(-1)
  check('serve starts llama.cpp on a model file that is there, with every byte of the blob', start !== undefined && start.model === whole.snapshot && start.bytes === QWEN2B.bytes, `llama.cpp was started ${served.starts.length} time(s)${start !== undefined ? ` on ${start.model} (${start.bytes === null ? 'no such file' : `${start.bytes} bytes`})` : ''} · ${served.out.slice(-300)}`)
  check('nothing was downloaded or rewritten: the blob is the file it was', statSync(whole.blob).ino === blobBefore.ino && statSync(whole.blob).mtimeMs === blobBefore.mtimeMs && statSync(whole.snapshot, { throwIfNoEntry: false })?.size === QWEN2B.bytes, `blob inode ${blobBefore.ino} → ${statSync(whole.blob).ino} · snapshot ${statSync(whole.snapshot, { throwIfNoEntry: false })?.size ?? 'absent'}`)

  if (process.platform !== 'win32') {
    const dangling = cacheOf(join(scratch, 'dangling'), QWEN2B.bytes)
    mkdirSync(dirname(dangling.snapshot), { recursive: true })
    symlinkSync('../../blobs/gone', dangling.snapshot)
    const relinked = await engine(join(scratch, 'dangling'), dangling.root, await serveArgs())
    check('a snapshot link that points at nothing is replaced before llama.cpp is started', relinked.starts.at(-1)?.bytes === QWEN2B.bytes && !existsSync(join(dirname(dangling.blob), 'gone')), `started on ${relinked.starts.at(-1)?.model} (${relinked.starts.at(-1)?.bytes ?? 'no such file'}) · ${relinked.out.slice(-300)}`)
  }

  const part = cacheOf(join(scratch, 'part'), QWEN2B.bytes - 1)
  const refused = await engine(join(scratch, 'part'), part.root, await serveArgs())
  check('a blob one byte short is still refused as not in the cache, and llama.cpp is not started', refused.status === 1 && refused.starts.length === 0 && refused.out.includes('is not in the Hugging Face cache'), `status ${refused.status} · starts ${refused.starts.length} · ${refused.out.slice(0, 300)}`)
} finally {
  removeScratch(scratch)
}

console.log(`gguf blob without snapshot: ${failures} failed`)
process.exit(failures ? 1 : 0)
