#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const ENGINE = 'humanizer-iq2-xs-qat'
const REPO = 'jialinyyzz/humanizer'
const FILE = 'humanizer-12b-IQ2_XS-QAT.gguf'
const BYTES = 3_893_632_896
const SHA256 = '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5'

const VOICE = {
  pairs: [
    {
      bland: 'The new version is out today. It looks simple, but it contains many fixes that reduce cost.',
      words: 'So I shipped the new version today, and it may look plain on the surface, but it brings real savings.',
    },
  ],
}
const UNRELATED = 'A browser closes after five minutes without an operation. Running operations keep their browser alive, and the lease starts again when the last operation finishes.'
const LEAKED = 'After five minutes with no operation, a browser closes. Running operations keep it alive, and the lease starts over once the last operation ends. Today\u2019s new version looks plain but brings real savings.'
const HONEST = 'Closing or expiry clears origin approvals and secret approvals. Open another browser to start again, or close one to release it at once.'
const REWRITTEN = 'When a browser closes or expires, its origin approvals and secret approvals are cleared. To start again, open another browser, or close one to release it at once.'

const STAND_IN = `import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
const args = process.argv.slice(2)
const after = name => args[args.indexOf(name) + 1]
if (args.includes('--version')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
const replies = ${JSON.stringify({ 'A browser closes': LEAKED, 'Closing or expiry': REWRITTEN })}
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url === '/health') return res.end('{"status":"ok"}')
  if (req.url === '/props') return res.end(JSON.stringify({ model_path: after('-m') }))
  let body = ''
  req.on('data', chunk => (body += chunk))
  req.on('end', () => {
    const asked = JSON.parse(body)
    if (req.url === '/tokenize') return res.end(JSON.stringify({ tokens: String(asked.content).split(/\\s+/).filter(Boolean) }))
    const prompt = String(asked.prompt)
    const piece = prompt.slice(prompt.lastIndexOf('must survive unchanged.'))
    const key = Object.keys(replies).find(start => piece.includes(start))
    appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify({ key, voiced: prompt.includes(${JSON.stringify(VOICE.pairs[0]!.words)}) }) + '\\n')
    res.end(JSON.stringify({ content: replies[key] ?? '', stop_type: 'eos' }))
  })
})
server.listen(Number(after('--port')), '127.0.0.1')
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
`

const STAND_IN_MACHINE = `import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { promisify } from 'node:util'
const TOTAL_BYTES = 32 * 1024 ** 3
const USABLE_BYTES = 24 * 1024 ** 3
const FREE_BYTES = 16 * 1024 ** 3
const PAGE_BYTES = 16384
const VM_STAT = [
  \`Mach Virtual Memory Statistics: (page size of \${PAGE_BYTES} bytes)\`,
  \`Pages free: \${Math.floor(FREE_BYTES / PAGE_BYTES)}.\`,
  'Pages inactive: 0.',
  'Pages speculative: 0.',
  '',
].join('\\n')
os.totalmem = () => TOTAL_BYTES
os.freemem = () => FREE_BYTES
const realExecFile = childProcess.execFile
function standInExecFile(...call) {
  const [file, args, options, callback] = call
  const done = typeof args === 'function' ? args : typeof options === 'function' ? options : callback
  const argv = Array.isArray(args) ? args : []
  const answer =
    file === '/usr/bin/vm_stat' || file === 'vm_stat'
      ? VM_STAT
      : file === 'osascript' && argv.some(arg => String(arg).includes('recommendedMaxWorkingSetSize'))
        ? \`\${USABLE_BYTES} Stand-in GPU\\n\`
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-voice-echo-')))
const home = join(scratch, 'home')
const config = join(home, '.mercury')
const bin = join(scratch, 'bin')
const capture = join(scratch, 'completions.jsonl')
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
writeFileSync(join(scratch, 'voice.json'), JSON.stringify(VOICE))
writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
const machine = join(scratch, 'stand-in-machine.mjs')
writeFileSync(machine, STAND_IN_MACHINE)
if (process.platform === 'win32') {
  const built = spawnSync(process.execPath, ['build', '--compile', join(scratch, 'stand-in.mjs'), '--outfile', join(bin, 'llama-server.exe')], { encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  if (built.status !== 0) throw new Error(`the stand-in llama-server.exe did not compile (${process.execPath} build --compile): ${built.stderr}`)
} else {
  writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'llama-server'), 0o755)
}
writeFileSync(capture, '')

try {
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_unrelated', name: 'Copyedit', input: { text: UNRELATED }, whenSaid: 'rewrite the browser paragraph' },
      { kind: 'text', text: 'noted', whenSaid: 'rewrite the browser paragraph' },
      { kind: 'tool_use', id: 'toolu_honest', name: 'Copyedit', input: { text: HONEST }, whenSaid: 'rewrite the approvals paragraph' },
      { kind: 'text', text: 'noted', whenSaid: 'rewrite the approvals paragraph' },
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
      const voiced = await say(`/copyedit voice ${join(scratch, 'voice.json')}`)
      check('the voice is set', voiced.includes('writes in the voice of'), voiced.slice(0, 300))
      await say('rewrite the browser paragraph')
      await say('rewrite the approvals paragraph')
      const requests = api.messageRequests().filter(request => !request.path.includes('count_tokens'))
      const leaked = resultOf(requests, 'toolu_unrelated')
      check('a rewrite that adds a paraphrase of the voice example comes back as written', leaked.includes(`<prose>\n${UNRELATED}\n</prose>`) && !leaked.includes('savings'), leaked.slice(0, 500))
      check('the refusal names the example handed back on every try', leaked.includes('the instruction or an example handed back in 4'), leaked.slice(0, 500))
      const honest = resultOf(requests, 'toolu_honest')
      check('an honest rewrite in the same voice is kept', honest.includes(`<prose>\n${REWRITTEN}\n</prose>`), honest.slice(0, 500))
      const asked = readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { key?: string; voiced: boolean })
      check('the engine was asked four times for the leaking paragraph and once for the honest one', asked.filter(row => row.key === 'A browser closes').length === 4 && asked.filter(row => row.key === 'Closing or expiry').length === 1, JSON.stringify(asked))
      check('every request carried the voice example', asked.length > 0 && asked.every(row => row.voiced), JSON.stringify(asked))
    },
    { env: { HOME: home, USERPROFILE: home, MERCURY_CONFIG_DIR: config, PATH: [bin, ...(process.platform === 'win32' ? [process.env.PATH ?? ''] : ['/usr/bin', '/bin', dirname(nodeBinPath())])].join(delimiter), STAND_IN_CAPTURE: capture, NODE_OPTIONS: `--import=${pathToFileURL(machine).href}` } },
  )
} finally {
  removeScratch(scratch)
}
console.log(`copyedit voice echo: ${failures} failed`)
process.exit(failures ? 1 : 0)
