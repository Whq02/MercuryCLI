#!/usr/bin/env bun
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { standInMachineEnv } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = 'jialinyyzz/humanizer'
const ENGINE = 'humanizer-iq2-xs-qat'
const FILE = 'humanizer-12b-IQ2_XS-QAT.gguf'
const BYTES = 3_893_632_896
const SHA256 = '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5'
const PARAGRAPH = 'The new release of the reporting tool is now available for all teams.'

const STAND_IN = `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args.includes('--version') || args.includes('--help') || args.includes('--list-devices')) {
  console.error('version: 13082 (build 13082, commit 5c28615)')
  process.exit(0)
}
appendFileSync(process.env.STAND_IN_CAPTURE, JSON.stringify(args) + '\\n')
process.exit(1)
`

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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'free-mem-gap-')))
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
  await withFixtureRunner(
    [
      { kind: 'tool_use', id: 'toolu_gap', name: 'Copyedit', input: { text: PARAGRAPH }, whenSaid: 'rewrite' },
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
      const used = await say(`/copyedit use ${ENGINE}`)
      await say('rewrite')
      const said = resultOf(api.messageRequests().filter(r => !r.path.includes('count_tokens')), 'toolu_gap')
      const starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean) : []
      check('/copyedit use shows the free-memory hint and gap (free 2.8 GiB more) when live free memory is short', used.includes('Copyedit is on with') && used.includes('free 2.8 GiB more') && used.includes('close other apps before a rewrite'), used.slice(0, 400))
      check('Copyedit refusal names the shortfall (free 2.8 GiB more), says the start is refused until that much is free, and starts no llama-server', starts.length === 0 && said.includes('free 2.8 GiB more') && said.includes('the start is refused until that much is free') && !said.includes('<prose>'), said.slice(0, 400))
    },
    {
      env: {
        HOME: home,
        MERCURY_CONFIG_DIR: config,
        PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`,
        STAND_IN_CAPTURE: capture,
        ...standInMachineEnv({ kind: 'mac', ramGib: 8, metalMib: 5461, freeRamGib: 1.8, chip: 'Apple M1' }),
      },
    },
  )
} finally {
  removeScratch(scratch)
}

console.log(`free memory gap words: ${failures} failed`)
process.exit(failures ? 1 : 0)
