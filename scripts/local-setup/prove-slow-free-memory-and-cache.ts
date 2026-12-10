#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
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

const HUMANIZER_IQ2 = {
  repo: 'jialinyyzz/humanizer',
  id: 'humanizer-iq2-xs-qat',
  file: 'humanizer-12b-IQ2_XS-QAT.gguf',
  bytes: 3_893_632_896,
  sha256: '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5',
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

function writeStandInLlama(dir: string, capture: string): void {
  const script = join(dir, 'stand-in.mjs')
  writeFileSync(join(dir, 'stand-in.json'), JSON.stringify({ capture }))
  writeFileSync(
    script,
    `import { appendFileSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
const { capture } = JSON.parse(readFileSync(join(dirname(process.argv[1]), 'stand-in.json'), 'utf8'))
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
  console.log('  MTL0: Apple M1 (5461 MiB, 5461 MiB free)')
  process.exit(0)
}
if (args.includes('-lv')) {
  process.exit(1)
}
appendFileSync(capture, JSON.stringify(args) + '\\n')
if (args.includes('-m')) {
  const port = Number(after('--port') ?? 8080)
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/health') return res.end('{"status":"ok"}')
    if (req.url === '/props') return res.end(JSON.stringify({ model_path: after('-m') }))
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      if (req.url === '/tokenize') return res.end(JSON.stringify({ tokens: ['a', 'b'] }))
      res.end(JSON.stringify({ content: 'All teams can use the new release of the reporting tool now. Its export function is redesigned, and the dashboard loads in about two seconds instead of nine.', stop_type: 'eos' }))
    })
  })
  server.listen(port, '127.0.0.1')
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))
} else {
  process.exit(42)
}
`,
  )
  writeLlamaServerStandIn(dir, script)
}

function makeDarwinVmStatPreload(spec: { freeGib: number; inactiveGib: number; speculativeGib: number; purgeableGib: number; fileBackedGib: number; activeGib: number }): string {
  const page = 16384
  const pages = (gib: number) => Math.floor((gib * 1024 ** 3) / page)
  const vmStat = [
    `Mach Virtual Memory Statistics: (page size of ${page} bytes)`,
    `Pages free: ${pages(spec.freeGib)}.`,
    `Pages active: ${pages(spec.activeGib)}.`,
    `Pages inactive: ${pages(spec.inactiveGib)}.`,
    `Pages speculative: ${pages(spec.speculativeGib)}.`,
    `Pages purgeable: ${pages(spec.purgeableGib)}.`,
    `File-backed pages: ${pages(spec.fileBackedGib)}.`,
    `Anonymous pages: ${Math.max(0, pages(spec.activeGib) + pages(spec.inactiveGib) + pages(spec.speculativeGib) - pages(spec.fileBackedGib))}.`,
    '',
  ].join('\n')
  return `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
os.totalmem = () => 8 * 1024 ** 3
os.freemem = () => ${pages(spec.freeGib) * page}
const VM_STAT = ${JSON.stringify(vmStat)}
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  const argv = Array.isArray(args) ? args : []
  const answer =
    file === '/usr/bin/vm_stat' || file === 'vm_stat'
      ? VM_STAT
      : file === 'osascript' && argv.some(arg => String(arg).includes('recommendedMaxWorkingSetSize'))
        ? \`\${5461 * 1024 ** 2} Apple M1\\n\`
        : file === 'sysctl' || file === '/usr/sbin/sysctl'
          ? ''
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

type Block = { type?: string; tool_use_id?: string; content?: unknown }
function resultOf(requests: Array<{ body: unknown }>, id: string): string {
  for (const request of requests) {
    for (const message of (request.body as { messages?: Array<{ content?: unknown }> } | null)?.messages ?? []) {
      if (!Array.isArray(message.content)) continue
      const found = (message.content as Block[]).find(block => block.type === 'tool_result' && block.tool_use_id === id)
      if (found) return typeof found.content === 'string' ? found.content : JSON.stringify(found.content)
    }
  }
  return ''
}

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}
const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'free-mem-cache-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, QWEN2B)

try {
  async function serveAtFree(label: string, freeRamGib: number): Promise<string[]> {
    const dir = join(scratch, label)
    const home = join(dir, 'home')
    const cfg = join(dir, 'cfg')
    const bin = join(dir, 'bin')
    const capture = join(dir, 'starts.jsonl')
    mkdirSync(home, { recursive: true })
    mkdirSync(cfg, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeStandInLlama(bin, capture)
    const port = await freePort()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOCALAPPDATA: join(home, 'AppData', 'Local'),
      MERCURY_CONFIG_DIR: cfg,
      HF_HUB_CACHE: hfRoot,
      PATH: searchPath(bin, dirname(nodeBinPath()), '/usr/bin', '/bin'),
      ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib, chip: 'Apple M1' }),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER
    spawnSync(nodeBinPath(), [DIST, '--local-engine', 'serve', QWEN2B.repo, '--context', '32768', '--port', String(port)], { encoding: 'utf8', env, timeout: 20_000 })
    return existsSync(capture) ? (JSON.parse(readFileSync(capture, 'utf8').split('\n').filter(Boolean)[0] ?? '[]') as string[]) : []
  }

  const at18 = await serveAtFree('mac8-18', 1.8)
  check('8 GB Mac at 1.8 GiB free sizes Qwen3.5 2B @ 32k prompt cache to --cache-ram 0', flagOf(at18, '--cache-ram') === '0', `argv=${JSON.stringify(at18)}`)

  const at20 = await serveAtFree('mac8-20', 2.0)
  check('8 GB Mac at 2.0 GiB free sizes Qwen3.5 2B @ 32k prompt cache to --cache-ram 256', flagOf(at20, '--cache-ram') === '256', `argv=${JSON.stringify(at20)}`)

  const at60 = await serveAtFree('mac8-60', 6.0)
  check('8 GB Mac at 6.0 GiB free sizes Qwen3.5 2B @ 32k prompt cache to --cache-ram 1024', flagOf(at60, '--cache-ram') === '1024', `argv=${JSON.stringify(at60)}`)

  async function copyeditWithVmStat(label: string, spec: Parameters<typeof makeDarwinVmStatPreload>[0]) {
    const dir = join(scratch, label)
    const home = join(dir, 'home')
    const cfg = join(home, '.mercury')
    const bin = join(dir, 'bin')
    const capture = join(dir, 'starts.jsonl')
    const bankModel = join(home, 'mercury-model-bank', HUMANIZER_IQ2.repo.replace('/', '--'))
    const weights = join(bankModel, HUMANIZER_IQ2.file)
    mkdirSync(join(cfg, 'host'), { recursive: true })
    mkdirSync(bankModel, { recursive: true })
    mkdirSync(bin, { recursive: true })
    const fd = openSync(weights, 'w')
    ftruncateSync(fd, HUMANIZER_IQ2.bytes)
    closeSync(fd)
    const minuteAgo = new Date(Date.now() - 60_000)
    utimesSync(weights, minuteAgo, minuteAgo)
    writeFileSync(join(bankModel, 'SHA256SUMS'), `${HUMANIZER_IQ2.sha256}  ${HUMANIZER_IQ2.file}\n`)
    writeFileSync(join(cfg, 'host', 'bank.json'), JSON.stringify({ models: { [`${HUMANIZER_IQ2.repo}\n${HUMANIZER_IQ2.file}`]: { path: bankModel, bytes: HUMANIZER_IQ2.bytes, verifiedAt: new Date().toISOString(), sha256: HUMANIZER_IQ2.sha256, check: 'manifest' } } }))
    writeStandInLlama(bin, capture)
    const preload = join(dir, 'vmstat.mjs')
    writeFileSync(preload, makeDarwinVmStatPreload(spec))
    let said = ''
    await withFixtureRunner(
      [
        { kind: 'tool_use', id: 'toolu_vm', name: 'Copyedit', input: { text: 'The new release of the reporting tool is now available for all teams.' }, whenSaid: 'rewrite' },
        { kind: 'text', text: 'noted', whenSaid: 'rewrite' },
      ],
      async (runner, api) => {
        let turn = 0
        const say = async (words: string) => {
          turn++
          await runner.prompt(words)
          await runner.waitFor(`turn ${turn}`, candidate => candidate.type === 'outcome' && (candidate as { turn?: number }).turn === turn, 60_000)
        }
        await say(`/copyedit use ${HUMANIZER_IQ2.id}`)
        await say('rewrite')
        said = resultOf(api.messageRequests().filter(r => !r.path.includes('count_tokens')), 'toolu_vm')
      },
      { env: { HOME: home, MERCURY_CONFIG_DIR: cfg, PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } },
    )
    const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean) : []
    return { said, starts }
  }

  if (process.platform === 'win32') noteProofSkip('local-setup/prove-slow-free-memory-and-cache, its macOS vm_stat legs', 'they make the whole product believe it runs on macOS, and that product starts a llama-server named without .exe, which Windows cannot start; the vm_stat reading is proven on macOS')
  else {
    const swapAir = await copyeditWithVmStat('air-anon-inactive', { freeGib: 0.15, inactiveGib: 1.60, speculativeGib: 0.05, purgeableGib: 0.05, fileBackedGib: 0.80, activeGib: 1.05 })
    check(
      'macOS no-swap measure excludes anonymous inactive pages (reports 1.0 GiB free, not 1.8/1.9 GiB wide)',
      swapAir.starts.length === 0 && swapAir.said.includes('1.0 GiB is free right now'),
      `starts=${swapAir.starts.length} said=${swapAir.said.slice(0, 300)}`,
    )
  
    const warmCacheAir = await copyeditWithVmStat('air-warm-filecache', { freeGib: 1.0, inactiveGib: 4.0, speculativeGib: 0.2, purgeableGib: 0.2, fileBackedGib: 4.0, activeGib: 0.6 })
    check(
      'macOS no-swap measure still counts reclaimable file-backed cache + purgeable (5.2 GiB free starts Copyedit)',
      warmCacheAir.starts.length === 1 && warmCacheAir.said.includes('<prose>'),
      `starts=${warmCacheAir.starts.length} said=${warmCacheAir.said.slice(0, 300)}`,
    )
  }
} finally {
  removeScratch(scratch)
}

console.log(`free memory and cache: ${failures} failed`)
process.exit(failures ? 1 : 0)
