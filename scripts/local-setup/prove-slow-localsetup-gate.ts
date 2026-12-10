#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { standInMachineEnv, writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('localsetup-gate')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

function buildQwen06bGguf(): Buffer {
  const parts: Buffer[] = []
  const u32 = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(n, 0)
    return b
  }
  const u64 = (n: number) => {
    const b = Buffer.alloc(8)
    b.writeBigUInt64LE(BigInt(n), 0)
    return b
  }
  const str = (s: string) => {
    const data = Buffer.from(s, 'utf8')
    return Buffer.concat([u64(data.length), data])
  }
  const kvs: Array<[string, number, Buffer]> = [
    ['general.architecture', 8, str('qwen3')],
    ['qwen3.context_length', 4, u32(40_960)],
    ['qwen3.block_count', 4, u32(28)],
    ['qwen3.attention.head_count', 4, u32(16)],
    ['qwen3.attention.head_count_kv', 4, u32(8)],
    ['qwen3.embedding_length', 4, u32(1024)],
  ]
  parts.push(Buffer.from('GGUF', 'ascii'), u32(3), u64(0), u64(kvs.length))
  for (const [key, type, val] of kvs) parts.push(str(key), u32(type), val)
  return Buffer.concat(parts)
}

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
if (args.includes('--version')) {
  console.error('version: 13082 (5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --n-gpu-layers all --cache-ram --no-webui --sleep-idle-seconds')
  process.exit(0)
}
if (args.includes('-lv')) {
  const ctx = Number(after('--ctx-size') ?? 40960)
  const cache = after('--cache-type-k') ?? 'f16'
  let proj = 4400
  if (ctx >= 40960 && cache === 'q8_0') proj = 2970
  else if (ctx >= 40960 && cache === 'q4_0') proj = 2100
  else if (ctx <= 32768 && cache === 'f16') proj = 3500
  else if (ctx <= 32768 && cache === 'q8_0') proj = 2350
  else if (ctx <= 32768 && cache === 'q4_0') proj = 1536
  const meets = proj + 1024 <= 5461
  console.error('memory breakdown [MiB]')
  console.error('| - MTL0 (Apple M1) | 5461 = 5461 + (0 + 0 + 0) |')
  console.error(\`projected to use \${proj} MiB of device memory vs. 5461 MiB of free device memory\`)
  console.error(meets ? \`will leave \${5461 - proj} >= 1024 MiB of free device memory\` : 'cannot meet free memory target of 1024 MiB')
  process.exit(0)
}
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(args) + '\\n')
const port = Number(after('--port') ?? 8080)
const ctx = Number(after('--ctx-size') ?? 32768)
const alias = after('--alias') ?? 'Qwen3-0.6B-Q4_K_M'
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') return res.end('{"status":"ok"}')
  if (req.url === '/props') return res.end(JSON.stringify({ default_generation_settings: { n_ctx: ctx } }))
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: alias, meta: { n_ctx_train: 40960 } }] }))
  res.end('{}')
})
server.listen(port, '127.0.0.1')
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0))
`

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
}
const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)

function runLocalSetup06b(label: string, freeRamGib: number) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `localsetup-gate-${label}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const capture = join(scratch, 'starts.jsonl')
  const bankDir = join(home, 'mercury-model-bank', 'demo')
  const ggufPath = join(bankDir, 'Qwen3-0.6B-Q4_K_M.gguf')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  mkdirSync(join(config, 'host'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  mkdirSync(bankDir, { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ folder: join(home, 'mercury-model-bank'), models: {} }))
  writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
  writeLlamaServerStandIn(bin, join(scratch, 'stand-in.mjs'))
  const fd = openSync(ggufPath, 'w')
  writeSync(fd, buildQwen06bGguf())
  ftruncateSync(fd, 397_000_000)
  closeSync(fd)

  writeFileSync(
    cfg,
    JSON.stringify({
      argv: [nodeBinPath(), DIST, '--chat'],
      sends: [
        { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
        { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/localsetup' + ENTER },
        { atTick: 190, awaitText: 'Qwen3-0.6B', minTick: 110, awaitSettleTicks: 6, requireAwait: true, mark: 'list', data: '\x1b[B\x1b[B\x1b[B' },
        { afterPrevTicks: 4, data: ENTER },
        { atTick: 260, awaitText: '32,768', minTick: 200, awaitSettleTicks: 6, requireAwait: false, mark: 'window', data: ENTER },
        { atTick: 320, awaitText: '127.0.0.1', minTick: 250, awaitSettleTicks: 6, requireAwait: false, mark: 'end', data: '' },
      ],
      total: 350,
      readyText: 'THIS MAC',
      cols: 120,
      rows: 40,
      out: grid,
      title: `localsetup-gate-${label}`,
    }),
  )

  try {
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
      TERM: 'xterm-256color',
      STAND_IN_CAPTURE: capture,
      PATH: `${bin}:${dirname(nodeBinPath())}:/usr/bin:/bin`,
      ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib, chip: 'Apple M1' }),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER

    spawnSync(driver.python, [VSHOT, cfg], { encoding: 'utf-8', cwd: ROOT, timeout: vshotBudgetMs(150_000), env })
    const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
    const payload = existsSync(grid)
      ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
      : {}
    const markText = (name: string) =>
      payload.marks?.find(m => m.label === name)?.grid.map(r => r.map(c => c.c).join('').trimEnd()).filter(Boolean).join('\n') ?? ''
    return { starts, windowText: markText('window'), endText: markText('end') }
  } finally {
    removeScratch(scratch)
  }
}

function runCopyeditPickerShort() {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-short-picker-')))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const grid = join(scratch, 'grid.json')
  const cfg = join(scratch, 'vshot.json')
  mkdirSync(join(config, 'daemon'), { recursive: true })
  seedFirstRun(config, [ROOT])
  writeFileSync(
    cfg,
    JSON.stringify({
      argv: [nodeBinPath(), DIST, '--chat'],
      sends: [
        { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
        { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/copyedit' + ENTER },
        { atTick: 200, awaitText: 'Humanizer', minTick: 110, awaitSettleTicks: 6, requireAwait: true, mark: 'copyedit', data: '' },
      ],
      total: 240,
      readyText: 'Copyedit',
      cols: 140,
      rows: 40,
      out: grid,
      title: 'copyedit-short-picker',
    }),
  )
  try {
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
      TERM: 'xterm-256color',
      PATH: `${dirname(nodeBinPath())}:/usr/bin:/bin`,
      ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 0.9, chip: 'Apple M1' }),
    }
    delete env.MERCURY_HOME
    delete env.MERCURY_DIST
    delete env.MERCURY_CRITTER
    spawnSync(driver.python, [VSHOT, cfg], { encoding: 'utf-8', cwd: ROOT, timeout: vshotBudgetMs(150_000), env })
    const payload = existsSync(grid)
      ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
      : {}
    return payload.marks?.find(m => m.label === 'copyedit')?.grid.map(r => r.map(c => c.c).join('')) ?? []
  } finally {
    removeScratch(scratch)
  }
}

const air08 = runLocalSetup06b('air-08', 0.8)
check(
  'Air 01:30 UTC (8 GB Mac, 0.8 GiB free, Qwen3-0.6B): /localsetup refuses with free X GiB more and starts 0 llama-server',
  air08.starts.length === 0 && (air08.endText.includes('free 0.7 GiB more') || air08.windowText.includes('free 0.7 GiB more')) && (air08.endText.includes('refused until that much is free') || air08.windowText.includes('refused until that much is free')),
  `starts=${JSON.stringify(air08.starts)}\nend=${air08.endText.slice(-400)}`,
)

const air18 = runLocalSetup06b('air-18', 1.8)
const air18Argv = air18.starts[0] ?? []
check(
  '8 GB Mac with 1.8 GiB free + Qwen3-0.6B: /localsetup proposes 32,768 (starts now, not 40,960) and sizes --cache-ram 256 from remaining free RAM (not 1024)',
  air18.starts.length === 1 && flagOf(air18Argv, '--ctx-size') === '32768' && flagOf(air18Argv, '--cache-ram') === '256',
  `starts=${JSON.stringify(air18.starts)}\nwindow=${air18.windowText.slice(-300)}`,
)

const ceLines = runCopyeditPickerShort()
const iq2Row = ceLines.find(l => l.includes('IQ2_XS-QAT')) ?? ''
const ceWords = ceLines.map(line => line.replace(/[│╭╮╰╯─]/g, ' ').trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ')
check(
  '/copyedit at 0.9 GiB free does not label IQ2_XS-QAT "fits" beside the 3.7 GiB shortfall: its row reads "free 3.7 GiB" and the line under it says the start is refused, in the words of /model',
  iq2Row.includes('free 3.7 GiB') && !/\bfits\b/.test(iq2Row) && ceWords.includes('needs 4.6 GiB free and 0.9 GiB is free right now (free 3.7 GiB more): the start is refused until that much is free'),
  `row=${JSON.stringify(iq2Row.trim())}\nscreen=${ceWords.slice(0, 900)}`,
)

console.log(`localsetup gate: ${failures} failed`)
process.exit(failures ? 1 : 0)
