#!/usr/bin/env bun
import { spawn } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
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

const HUMANIZER_IQ2 = {
  repo: 'jialinyyzz/humanizer',
  id: 'humanizer-iq2-xs-qat',
  file: 'humanizer-12b-IQ2_XS-QAT.gguf',
  bytes: 3_893_632_896,
  sha256: '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5',
}

const PARAGRAPH = 'The new release of the reporting tool is now available for all teams. The export function has been redesigned.'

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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'start-gate-enforced-')))
const hfRoot = join(scratch, 'hf')
seedHfStub(hfRoot, QWEN2B)

try {
  const ceDir = join(scratch, 'copyedit-short')
  const ceHome = join(ceDir, 'home')
  const ceCfg = join(ceHome, '.mercury')
  const ceBin = join(ceDir, 'bin')
  const ceCapture = join(ceDir, 'starts.jsonl')
  const bankModel = join(ceHome, 'mercury-model-bank', HUMANIZER_IQ2.repo.replace('/', '--'))
  const weights = join(bankModel, HUMANIZER_IQ2.file)
  mkdirSync(join(ceCfg, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  mkdirSync(ceBin, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, HUMANIZER_IQ2.bytes)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${HUMANIZER_IQ2.sha256}  ${HUMANIZER_IQ2.file}\n`)
  writeFileSync(join(ceCfg, 'host', 'bank.json'), JSON.stringify({ models: { [`${HUMANIZER_IQ2.repo}\n${HUMANIZER_IQ2.file}`]: { path: bankModel, bytes: HUMANIZER_IQ2.bytes, verifiedAt: new Date().toISOString(), sha256: HUMANIZER_IQ2.sha256, check: 'manifest' } } }))
  writeStandIn(ceBin)

  const [serveShort, serveCrit, serveWarn, ceRun] = await Promise.all([
    runServe(join(scratch, 'serve-short'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 0.8, chip: 'Apple M1', memoryPressureLevel: 1 }),
    runServe(join(scratch, 'serve-crit'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1', memoryPressureLevel: 4 }),
    runServe(join(scratch, 'serve-warn'), hfRoot, { kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 6.0, chip: 'Apple M1', memoryPressureLevel: 2 }),
    withFixtureRunner(
      [
        { kind: 'tool_use', id: 'toolu_ce_short', name: 'Copyedit', input: { text: PARAGRAPH }, whenSaid: 'rewrite' },
        { kind: 'text', text: 'noted', whenSaid: 'rewrite' },
      ],
      async (runner, api) => {
        let turn = 0
        const say = async (words: string): Promise<string> => {
          turn++
          await runner.prompt(words)
          const row = await runner.waitFor(`turn ${turn}`, candidate => candidate.type === 'outcome' && (candidate as { turn?: number }).turn === turn, 60_000)
          return JSON.stringify(row)
        }
        const used = await say(`/copyedit use ${HUMANIZER_IQ2.id}`)
        await say('rewrite')
        const said = resultOf(api.messageRequests().filter(r => !r.path.includes('count_tokens')), 'toolu_ce_short')
        const starts = existsSync(ceCapture) ? readFileSync(ceCapture, 'utf8').split('\n').filter(Boolean) : []
        return { used, said, starts }
      },
      {
        env: {
          HOME: ceHome,
          USERPROFILE: ceHome,
          MERCURY_CONFIG_DIR: ceCfg,
          STAND_IN_CAPTURE: ceCapture,
          PATH: [ceBin, ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin', dirname(nodeBinPath())])].join(delimiter),
          ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 0.9, chip: 'Apple M1' }),
        },
      },
    ),
  ])

  check(
    'mercury --local-engine serve at 0.8 GiB free refuses in the shared words and spawns 0 llama-server, and normal memory pressure (level 1) is no evidence of room',
    serveShort.status === 1 && serveShort.starts.length === 0 && serveShort.out.includes('free 0.9 GiB more') && serveShort.out.includes('the start is refused until that much is free'),
    `status=${serveShort.status} starts=${serveShort.starts.length} out=${serveShort.out.slice(0, 300)}`,
  )
  check(
    'macOS critical memory pressure (level 4) refuses even with 6.0 GiB free and spawns 0 llama-server',
    serveCrit.status === 1 && serveCrit.starts.length === 0 && serveCrit.out.includes('critical memory pressure'),
    `status=${serveCrit.status} starts=${serveCrit.starts.length} out=${serveCrit.out.slice(0, 300)}`,
  )
  check(
    'macOS warning memory pressure (level 2) with 6.0 GiB free still admits and spawns llama-server',
    serveWarn.starts.length === 1,
    `status=${serveWarn.status} starts=${serveWarn.starts.length} out=${serveWarn.out.slice(0, 300)}`,
  )
  check(
    'Copyedit rewrite at 0.9 GiB free refuses with shared words (free 3.7 GiB more · the start is refused until that much is free) and spawns 0 llama-server',
    ceRun.starts.length === 0 && ceRun.said.includes('free 3.7 GiB more') && ceRun.said.includes('the start is refused until that much is free') && !ceRun.said.includes('<prose>'),
    `starts=${ceRun.starts.length} said=${ceRun.said.slice(0, 350)}`,
  )
} finally {
  removeScratch(scratch)
}

console.log(`start gate enforced: ${failures} failed`)
process.exit(failures ? 1 : 0)
