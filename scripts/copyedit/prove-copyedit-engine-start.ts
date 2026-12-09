#!/usr/bin/env bun
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { standInMachineEnv } from '../lib/localFitFixture.ts'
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

async function runOn(ramGib: number, metalMib: number, freeRamGib: number) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `copyedit-engine-start-${ramGib}-`)))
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
  writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'llama-server'), 0o755)
  try {
    return await withFixtureRunner(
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
        await say('rewrite the release paragraph')
        const said = resultOf(api.messageRequests().filter(request => !request.path.includes('count_tokens')), 'toolu_release')
        const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
        return { used, said, starts }
      },
      {
        env: {
          HOME: home,
          MERCURY_CONFIG_DIR: config,
          PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`,
          STAND_IN_CAPTURE: capture,
          ...standInMachineEnv({ kind: 'mac', ramGib, metalMib, freeRamGib, chip: 'Apple M1' }),
        },
      },
    )
  } finally {
    removeScratch(scratch)
  }
}

const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)

const [air, mac16] = await Promise.all([runOn(8, 5461, 6), runOn(16, 10923, 12)])

const airArgs = air.starts[0] ?? []
check('8 GiB Mac: engine taken from the bank and rewrite returned', air.used.includes('Copyedit is on with') && air.said.includes(REWRITTEN), `${air.used.slice(0, 150)} · ${air.said.slice(0, 150)}`)
check('8 GiB Mac: Copyedit starts with --n-gpu-layers all and no prompt cache (--cache-ram 0, never the 8 GiB default)', air.starts.length === 1 && flagOf(airArgs, '-c') === '4096' && flagOf(airArgs, '--n-gpu-layers') === 'all' && flagOf(airArgs, '--cache-ram') === '0', JSON.stringify(airArgs))

const mac16Args = mac16.starts[0] ?? []
check('16 GiB Mac: Copyedit starts with --n-gpu-layers all and no prompt cache (--cache-ram 0) though more than 1 GiB of headroom remains', mac16.starts.length === 1 && flagOf(mac16Args, '-c') === '4096' && flagOf(mac16Args, '--n-gpu-layers') === 'all' && flagOf(mac16Args, '--cache-ram') === '0', JSON.stringify(mac16Args))

console.log(`copyedit engine start: ${failures} failed`)
process.exit(failures ? 1 : 0)
