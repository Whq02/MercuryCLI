#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { posixCaptureDriverOrSkip, vshotBudgetMs } from '../lib/captureDriver.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { BOOT_FACE_READY } from '../lib/bootFace.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const driver = posixCaptureDriverOrSkip('gguf-cache-ram')
const ROOT = resolve(import.meta.dir, '..', '..')
const DIST = resolve(process.env.MERCURY_DIST ?? join(ROOT, 'dist', 'mercury.mjs'))
const VSHOT = join(ROOT, 'scripts', 'ui', 'vshot.py')
const ENTER = String.fromCharCode(0x0d)

if (!existsSync(DIST)) {
  console.error('dist/mercury.mjs missing — bun run build.ts first')
  process.exit(1)
}

function buildMinimalGguf(): Buffer {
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
    ['general.architecture', 8, str('qwen35')],
    ['qwen35.context_length', 4, u32(262_144)],
    ['qwen35.block_count', 4, u32(32)],
    ['qwen35.attention.head_count', 4, u32(16)],
    ['qwen35.attention.head_count_kv', 4, u32(4)],
    ['qwen35.embedding_length', 4, u32(2560)],
    ['qwen35.full_attention_interval', 4, u32(4)],
  ]
  parts.push(Buffer.from('GGUF', 'ascii'), u32(3), u64(0), u64(kvs.length))
  for (const [key, type, val] of kvs) parts.push(str(key), u32(type), val)
  return Buffer.concat(parts)
}

const PRELOAD_8GB_MAC = `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
const TOTAL_BYTES = 8 * 1024 ** 3
const USABLE_BYTES = 5461 * 1024 ** 2
const PAGE_BYTES = 16384
const FREE_PAGES = Math.floor((6.0 * 1024 ** 3) / PAGE_BYTES)
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${FREE_PAGES}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
  'Pages purgeable: 0.',
  '',
].join('\\n')
os.totalmem = () => TOTAL_BYTES
os.freemem = () => FREE_PAGES * PAGE_BYTES
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  const argv = Array.isArray(args) ? args : []
  const answer =
    file === '/usr/bin/vm_stat' || file === 'vm_stat'
      ? VM_STAT
      : file === 'osascript' && argv.some(arg => String(arg).includes('recommendedMaxWorkingSetSize'))
        ? \`\${USABLE_BYTES} Apple M1\\n\`
        : file === 'sysctl' && argv.includes('iogpu.wired_limit_mb')
          ? ''
          : file === 'sysctl' && argv.includes('machdep.cpu.brand_string')
            ? 'Apple M1\\n'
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

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (5c28615)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('--model --alias --host --port --ctx-size --parallel --jinja --flash-attn on --cache-type-k --cache-type-v --n-gpu-layers all --cache-ram --no-webui --sleep-idle-seconds')
  process.exit(0)
}
if (args.includes('-lv')) {
  const ctx = Number(args[args.indexOf('--ctx-size') + 1] ?? 32768)
  const proj = ctx <= 32768 ? 3788 : ctx <= 65536 ? 4844 : 6956
  const meets = proj + 1024 <= 5461
  console.error('memory breakdown [MiB]')
  console.error('| - MTL0 (Apple M1) | 5461 = 5461 + (0 + 0 + 0) |')
  console.error(\`projected to use \${proj} MiB of device memory vs. 5461 MiB of free device memory\`)
  console.error(meets ? \`will leave \${5461 - proj} >= 1024 MiB of free device memory\` : 'cannot meet free memory target of 1024 MiB')
  process.exit(0)
}
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(args) + '\\n')
const port = Number(args[args.indexOf('--port') + 1] ?? 8080)
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') return res.end('{"status":"ok"}')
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'local-setup-cache-ram-')))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
const bin = join(scratch, 'bin')
const capture = join(scratch, 'starts.jsonl')
const bankDir = join(home, 'mercury-model-bank', 'demo')
const ggufPath = join(bankDir, 'Qwen3.5-4B-Q4_K_M.gguf')
const preload = join(scratch, 'air-8gb.mjs')
const grid = join(scratch, 'grid.json')
const cfg = join(scratch, 'vshot.json')

mkdirSync(join(config, 'daemon'), { recursive: true })
mkdirSync(join(config, 'host'), { recursive: true })
mkdirSync(bin, { recursive: true })
mkdirSync(bankDir, { recursive: true })
seedFirstRun(config, [ROOT])
writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ folder: join(home, 'mercury-model-bank'), models: {} }))
writeFileSync(preload, PRELOAD_8GB_MAC)
writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
chmodSync(join(bin, 'llama-server'), 0o755)
const fd = openSync(ggufPath, 'w')
writeSync(fd, buildMinimalGguf())
ftruncateSync(fd, 2_740_937_888)
closeSync(fd)

writeFileSync(
  cfg,
  JSON.stringify({
    argv: [nodeBinPath(), DIST, '--chat'],
    sends: [
      { atTick: 40, awaitText: '↑↓', awaitPattern: BOOT_FACE_READY, minTick: 20, awaitSettleTicks: 2, requireAwait: true, data: ENTER },
      { atTick: 110, awaitText: 'Type a prompt', minTick: 50, awaitSettleTicks: 4, requireAwait: true, data: '/localsetup' + ENTER },
      { atTick: 190, awaitText: 'Qwen3.5-4B', minTick: 110, awaitSettleTicks: 6, requireAwait: true, mark: 'list', data: '\x1b[B\x1b[B\x1b[B' },
      { afterPrevTicks: 4, data: ENTER },
      { atTick: 260, awaitText: '127.0.0.1', minTick: 200, awaitSettleTicks: 6, requireAwait: false, mark: 'started', data: ENTER },
      { atTick: 320, awaitText: '127.0.0.1', minTick: 250, awaitSettleTicks: 6, requireAwait: false, mark: 'end', data: '' },
    ],
    total: 340,
    readyText: 'THIS MAC',
    cols: 120,
    rows: 40,
    out: grid,
    title: 'gguf-cache-ram',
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
    NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
  }
  delete env.MERCURY_HOME
  delete env.MERCURY_DIST
  delete env.MERCURY_CRITTER

  const res = spawnSync(driver.python, [VSHOT, cfg], {
    encoding: 'utf-8',
    cwd: ROOT,
    timeout: vshotBudgetMs(150_000),
    env,
  })
  const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
  const argv = starts[0] ?? []
  const idx = argv.indexOf('--cache-ram')
  const cacheRamVal = idx >= 0 ? argv[idx + 1] : undefined

  const payload = existsSync(grid)
    ? (JSON.parse(readFileSync(grid, 'utf8')) as { marks?: Array<{ label: string; grid: Array<Array<{ c: string }>> }> })
    : {}
  const markText = (name: string) =>
    payload.marks?.find(m => m.label === name)?.grid.map(r => r.map(c => c.c).join('').trimEnd()).filter(Boolean).join('\n') ?? ''

  check('/localsetup started the banked GGUF llama-server', starts.length >= 1, `status=${res.status} starts=${starts.length}\n${markText('list').slice(0, 2000)}`)
  check('/localsetup passes explicit --cache-ram 512 (not omitted 8 GiB llama.cpp default) on an 8 GB Mac for Qwen3.5-4B 32k', cacheRamVal === '512', `argv=${JSON.stringify(argv)}`)
} finally {
  removeScratch(scratch)
}

console.log(`gguf cache-ram: ${failures} failed`)
process.exit(failures ? 1 : 0)
