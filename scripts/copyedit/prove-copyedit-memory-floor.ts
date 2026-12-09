#!/usr/bin/env bun
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { standInMachineEnv } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = 'jialinyyzz/humanizer'
const PARAGRAPH = 'The new release of the reporting tool is now available for all teams. The export function has been redesigned, and the dashboard now loads in about two seconds instead of nine.'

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
    res.end(JSON.stringify({ content: 'All teams can use the new release of the reporting tool now. Its export function is redesigned, and the dashboard loads in about two seconds instead of nine.', stop_type: 'eos' }))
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

function toolNamesOf(requests: Array<{ body: unknown }>): string[] {
  const names = new Set<string>()
  for (const request of requests) {
    const tools = (request.body as { tools?: Array<{ name?: string }> } | null)?.tools ?? []
    for (const tool of tools) {
      if (typeof tool.name === 'string') names.add(tool.name)
    }
  }
  return [...names]
}

type Machine = { ramGib: number; metalMib: number; freeRamGib: number }
type Engine = { id: string; size: string; bytes: number; sha256: string }

async function rewriteOn(machine: Machine, engine: Engine): Promise<{ used: string; said: string; starts: string[]; tools: string[] }> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'copyedit-memory-floor-')))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const capture = join(scratch, 'starts.jsonl')
  const file = `humanizer-12b-${engine.size}.gguf`
  const bankModel = join(home, 'mercury-model-bank', REPO.replace('/', '--'))
  const weights = join(bankModel, file)
  mkdirSync(join(config, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  mkdirSync(bin, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, engine.bytes)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${engine.sha256}  ${file}\n`)
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ models: { [`${REPO}\n${file}`]: { path: bankModel, bytes: engine.bytes, verifiedAt: new Date().toISOString(), sha256: engine.sha256, check: 'manifest' } } }))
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
        const used = await say(`/copyedit use ${engine.id}`)
        await say('rewrite the release paragraph')
        const messageReqs = api.messageRequests().filter(request => !request.path.includes('count_tokens'))
        const said = resultOf(messageReqs, 'toolu_release')
        const tools = toolNamesOf(messageReqs)
        const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean) : []
        return { used, said, starts, tools }
      },
      {
        env: {
          HOME: home,
          MERCURY_CONFIG_DIR: config,
          PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`,
          STAND_IN_CAPTURE: capture,
          ...standInMachineEnv({ kind: 'mac', ramGib: machine.ramGib, metalMib: machine.metalMib, freeRamGib: machine.freeRamGib, chip: 'Apple M1' }),
        },
      },
    )
  } finally {
    removeScratch(scratch)
  }
}

const [air, sixteen, twentyFour] = await Promise.all([
  rewriteOn({ ramGib: 8, metalMib: 5461, freeRamGib: 4.4 }, { id: 'humanizer-iq2-xs-qat', size: 'IQ2_XS-QAT', bytes: 3_893_632_896, sha256: '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5' }),
  rewriteOn({ ramGib: 16, metalMib: 10923, freeRamGib: 10.4 }, { id: 'humanizer-q6-k', size: 'Q6_K', bytes: 10_029_799_584, sha256: 'c98f03bb9e71456181f99b0e1d3391e07ce1afc357f9db4c33d6d379b8dd9f0d' }),
  rewriteOn({ ramGib: 24, metalMib: 16384, freeRamGib: 10.4 }, { id: 'humanizer-q6-k', size: 'Q6_K', bytes: 10_029_799_584, sha256: 'c98f03bb9e71456181f99b0e1d3391e07ce1afc357f9db4c33d6d379b8dd9f0d' }),
])

check('the IQ2_XS-QAT engine is taken from the bank on an 8 GiB Mac', air.used.includes('Copyedit is on with'), air.used.slice(0, 300))
check('Copyedit stays in the session tool list even when live free memory is below the engine floor', air.tools.includes('Copyedit'), air.tools.join(', '))
check('on an 8 GiB Mac with 4.4 GiB free, less than the 4.6 GiB llama.cpp b13082 allocates for IQ2_XS-QAT (MTL0 + Host), Copyedit does not start the engine', air.starts.length === 0, air.starts.join(' · ').slice(0, 300))
check('the refusal names the 4.6 GiB IQ2_XS-QAT needs and the 4.4 GiB free', air.said.includes('Humanizer · IQ2_XS-QAT needs 4.6 GiB free and 4.4 GiB is free right now'), air.said.slice(0, 400))

check('on a 16 GiB Mac (10.7 GiB Metal working set), Q6_K is refused at /copyedit use because 10.0 GiB + 1.0 GiB Metal fit target > 10.7 GiB', sixteen.used.includes('pick a smaller engine in /copyedit') && sixteen.starts.length === 0, sixteen.used.slice(0, 300))

check('on a 24 GiB Mac, Q6_K is taken from the bank', twentyFour.used.includes('Copyedit is on with'), twentyFour.used.slice(0, 300))
check('on a 24 GiB Mac with 10.4 GiB free, less than Q6_K needs, Copyedit does not start the engine', twentyFour.starts.length === 0 && twentyFour.said.includes('10.4 GiB is free right now'), twentyFour.said.slice(0, 400))

console.log(`copyedit memory floor: ${failures} failed`)
process.exit(failures ? 1 : 0)
