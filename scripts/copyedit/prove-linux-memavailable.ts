#!/usr/bin/env bun
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { skipProof } from '../lib/captureDriver.ts'
import { writeLlamaServerStandIn } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

if (process.platform === 'win32') skipProof('copyedit/prove-linux-memavailable', 'it makes the whole product believe it runs on Linux, then macOS, and that product starts a llama-server named without .exe, which Windows cannot start; the MemAvailable and purgeable readings are proven on those systems')

const ENGINE = 'humanizer-iq2-xs-qat'
const REPO = 'jialinyyzz/humanizer'
const FILE = 'humanizer-12b-IQ2_XS-QAT.gguf'
const BYTES = 3_893_632_896
const SHA256 = '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5'
const PARAGRAPH = 'The new release of the reporting tool is now available for all teams. The export function has been redesigned, and the dashboard now loads in about two seconds instead of nine.'

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
if (args.includes('--help') || args.includes('--list-devices')) {
  process.exit(0)
}
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(args) + '\\n')
const after = name => args[args.indexOf(name) + 1]
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') return res.end('{"status":"ok"}')
  if (req.url === '/props') return res.end(JSON.stringify({ model_path: after('-m') }))
  let body = ''
  req.on('data', chunk => (body += chunk))
  req.on('end', () => {
    const asked = JSON.parse(body)
    if (req.url === '/tokenize') return res.end(JSON.stringify({ tokens: String(asked.content).split(/\\s+/).filter(Boolean) }))
    res.end(JSON.stringify({ content: 'All teams can use the new release of the reporting tool now. Its export function is redesigned, and the dashboard loads in about two seconds instead of nine.', stop_type: 'eos' }))
  })
})
server.listen(Number(after('--port')), '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
`

const WARM_LINUX = `import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
const TOTAL_BYTES = 16 * 1024 ** 3
const MEM_FREE = Math.round(0.5 * 1024 ** 3)
os.totalmem = () => TOTAL_BYTES
os.freemem = () => MEM_FREE
const realReadFileSync = fs.readFileSync
fs.readFileSync = function (...call) {
  if (String(call[0]) === '/proc/meminfo') {
    return 'MemTotal:       16777216 kB\\nMemFree:          524288 kB\\nMemAvailable:   12582912 kB\\n'
  }
  return realReadFileSync.apply(this, call)
}
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  if (file === 'nvidia-smi' || file === 'rocm-smi' || file === 'vulkaninfo') {
    if (typeof done === 'function') process.nextTick(() => done(null, '', ''))
    return undefined
  }
  return realExecFile.apply(this, call)
}
standInExecFile[promisify.custom] = realExecFile[promisify.custom]
childProcess.execFile = standInExecFile
syncBuiltinESMExports()
`

const DARWIN_PURGEABLE = `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
const TOTAL_BYTES = 8 * 1024 ** 3
const USABLE_BYTES = 5_726_633_984
const PAGE_BYTES = 16384
const FREE_PAGES = Math.floor((3.0 * 1024 ** 3) / PAGE_BYTES)
const PURGEABLE_PAGES = Math.floor((2.0 * 1024 ** 3) / PAGE_BYTES)
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${FREE_PAGES}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
  \`Pages purgeable: \${PURGEABLE_PAGES}.\`,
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
        : file === 'sysctl' && (argv.includes('iogpu.wired_limit_mb') || argv.includes('machdep.cpu.brand_string'))
          ? ''
          : file === '/usr/sbin/sysctl' && argv.includes('kern.memorystatus_vm_pressure_level')
            ? '1\\n'
            : file === 'nvidia-smi'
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

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` — ${detail}`}`)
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

async function runScenario(label: string, preloadSource: string): Promise<{ starts: string[]; said: string }> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `copyedit-mem-${label}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const capture = join(scratch, 'starts.jsonl')
  const bankModel = join(home, 'mercury-model-bank', REPO.replace('/', '--'))
  const weights = join(bankModel, FILE)
  mkdirSync(join(config, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  mkdirSync(bin, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, BYTES)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${SHA256}  ${FILE}\n`)
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ models: { [`${REPO}\n${FILE}`]: { path: bankModel, bytes: BYTES, verifiedAt: new Date().toISOString(), sha256: SHA256, check: 'manifest' } } }))
  writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
  const preload = join(scratch, 'preload.mjs')
  writeFileSync(preload, preloadSource)
  writeLlamaServerStandIn(bin, join(scratch, 'stand-in.mjs'))

  try {
    let starts: string[] = []
    let said = ''
    await withFixtureRunner(
      [
        { kind: 'tool_use', id: 'toolu_mem', name: 'Copyedit', input: { text: PARAGRAPH }, whenSaid: 'rewrite the release paragraph' },
        { kind: 'text', text: 'noted', whenSaid: 'rewrite the release paragraph' },
      ],
      async (runner, api) => {
        let turn = 0
        const say = async (words: string): Promise<string> => {
          turn++
          await runner.prompt(words)
          const row = await runner.waitFor(`turn ${turn}`, candidate => candidate.type === 'outcome' && (candidate as { turn?: number }).turn === turn, 60_000)
          return JSON.stringify(row)
        }
        await say(`/copyedit use ${ENGINE}`)
        await say('rewrite the release paragraph')
        said = resultOf(api.messageRequests().filter(request => !request.path.includes('count_tokens')), 'toolu_mem')
        starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean) : []
      },
      { env: { HOME: home, MERCURY_CONFIG_DIR: config, PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`, STAND_IN_CAPTURE: capture, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` } },
    )
    return { starts, said }
  } finally {
    removeScratch(scratch)
  }
}

const linux = await runScenario('linux', WARM_LINUX)
check('warm Linux box (0.5 GiB MemFree, 12.0 GiB MemAvailable) starts Copyedit instead of refusing', linux.starts.length === 1 && linux.said.includes('<prose>'), `starts=${linux.starts.length} said=${linux.said.slice(0, 300)}`)

const darwin = await runScenario('darwin', DARWIN_PURGEABLE)
check('8 GiB Mac with 3.0 GiB free + 2.0 GiB purgeable (5.0 GiB wide) starts Copyedit instead of refusing', darwin.starts.length === 1 && darwin.said.includes('<prose>'), `starts=${darwin.starts.length} said=${darwin.said.slice(0, 300)}`)

console.log(`linux MemAvailable + darwin purgeable: ${failures} failed`)
process.exit(failures ? 1 : 0)
