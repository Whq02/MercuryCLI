#!/usr/bin/env bun
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ENGINE = 'humanizer-iq2-xs-qat'
const REPO = 'jialinyyzz/humanizer'
const FILE = 'humanizer-12b-IQ2_XS-QAT.gguf'
const BYTES = 3_893_632_896
const SHA256 = '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5'
const PARAGRAPH = 'The new release of the reporting tool is now available for all teams. The export function has been redesigned, and the dashboard now loads in about two seconds instead of nine.'
const REWRITTEN = 'All teams can use the new release of the reporting tool now. Its export function is redesigned, and the dashboard loads in about two seconds instead of nine.'

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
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
    res.end(JSON.stringify({ content: ${JSON.stringify(REWRITTEN)}, stop_type: 'eos' }))
  })
})
server.listen(Number(after('--port')), '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
`

const AIR = `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
const TOTAL_BYTES = 8 * 1024 ** 3
const USABLE_BYTES = 5_726_633_984
const PAGE_BYTES = 16384
const FREE_PAGES = Math.floor((6 * 1024 ** 3) / PAGE_BYTES)
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${FREE_PAGES}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-engine-start-')))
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
const air = join(scratch, 'air.mjs')
writeFileSync(air, AIR)
writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
chmodSync(join(bin, 'llama-server'), 0o755)

try {
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_release', name: 'Copyedit', input: { text: PARAGRAPH }, whenSaid: 'rewrite the release paragraph' },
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
      const used = await say(`/copyedit use ${ENGINE}`)
      check('the engine is taken from the bank', used.includes('Copyedit is on with'), used.slice(0, 300))
      await say('rewrite the release paragraph')
      const said = resultOf(api.messageRequests().filter(request => !request.path.includes('count_tokens')), 'toolu_release')
      const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
      const started = starts[0] ?? []
      const flag = (name: string): string | undefined => (started.includes(name) ? started[started.indexOf(name) + 1] : undefined)
      check('the rewrite comes back from the engine', said.includes(REWRITTEN), said.slice(0, 300))
      check('Copyedit starts its engine once, at its window, with every layer on the GPU as Mercury\'s engine does (--n-gpu-layers all)', starts.length === 1 && flag('-c') === '4096' && flag('--n-gpu-layers') === 'all', JSON.stringify(started))
      check("Copyedit's engine keeps the 1 GiB prompt cache Mercury's engine serves with (--cache-ram 1024), not llama-server's 8 GiB default", flag('--cache-ram') === '1024', JSON.stringify(started))
    },
    { env: { HOME: home, MERCURY_CONFIG_DIR: config, PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`, STAND_IN_CAPTURE: capture, NODE_OPTIONS: `--import=${pathToFileURL(air).href}` } },
  )
} finally {
  removeScratch(scratch)
}
console.log(`copyedit engine start: ${failures} failed`)
process.exit(failures ? 1 : 0)
