#!/usr/bin/env bun
import { chmodSync, closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withFixtureRunner } from '../lib/builtProduct.ts'
import { standInMachineEnv, type StandInMachineSpec } from '../lib/localFitFixture.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const REPO = 'jialinyyzz/humanizer'
const PARAGRAPH = 'The new release of the reporting tool is now available for all teams. The export function has been redesigned, and the dashboard now loads in about two seconds instead of nine.'

const MODELS = {
  iq2: {
    id: 'humanizer-iq2-xs-qat',
    file: 'humanizer-12b-IQ2_XS-QAT.gguf',
    bytes: 3_893_632_896,
    sha256: '383e5ca8f1f48ab5f65013adbc1965fa70d1d1afa6c45d932c34b854e38edbb5',
  },
  q3: {
    id: 'humanizer-q3-qat',
    file: 'humanizer-12b-Q3-QAT.gguf',
    bytes: 5_587_794_816,
    sha256: '307bbfdf66fb22bf98aaa93fe7d54a713bf167e646073dc0cf10870b1525eb94',
  },
  q4: {
    id: 'humanizer-q4-k-m',
    file: 'humanizer-12b-Q4_K_M.gguf',
    bytes: 7_625_160_864,
    sha256: '2229574dec5178629575ee4a153dfee7d9e924ab997d0ad9d2ac622b67e44834',
  },
} as const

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

async function runCase(name: string, model: (typeof MODELS)[keyof typeof MODELS], machine: StandInMachineSpec): Promise<{ starts: string[][]; useOut: string; said: string }> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), `copyedit-win-cpu-${name}-`)))
  const home = join(scratch, 'home')
  const config = join(home, '.mercury')
  const bin = join(scratch, 'bin')
  const capture = join(scratch, 'starts.jsonl')
  const bankModel = join(home, 'mercury-model-bank', REPO.replace('/', '--'))
  const weights = join(bankModel, model.file)
  mkdirSync(join(config, 'host'), { recursive: true })
  mkdirSync(bankModel, { recursive: true })
  mkdirSync(bin, { recursive: true })
  const fd = openSync(weights, 'w')
  ftruncateSync(fd, model.bytes)
  closeSync(fd)
  const minuteAgo = new Date(Date.now() - 60_000)
  utimesSync(weights, minuteAgo, minuteAgo)
  writeFileSync(join(bankModel, 'SHA256SUMS'), `${model.sha256}  ${model.file}\n`)
  writeFileSync(join(config, 'host', 'bank.json'), JSON.stringify({ models: { [`${REPO}\n${model.file}`]: { path: bankModel, bytes: model.bytes, verifiedAt: new Date().toISOString(), sha256: model.sha256, check: 'manifest' } } }))
  writeFileSync(join(scratch, 'stand-in.mjs'), STAND_IN)
  writeFileSync(join(bin, 'llama-server'), `#!/bin/sh\nexec '${nodeBinPath()}' '${join(scratch, 'stand-in.mjs')}' "$@"\n`)
  chmodSync(join(bin, 'llama-server'), 0o755)

  try {
    let starts: string[][] = []
    let useOut = ''
    let said = ''
    await withFixtureRunner(
      [
        { kind: 'tool_use', id: 'toolu_ce', name: 'Copyedit', input: { text: PARAGRAPH }, whenSaid: 'rewrite the release paragraph' },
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
        useOut = await say(`/copyedit use ${model.id}`)
        await say('rewrite the release paragraph')
        said = resultOf(api.messageRequests().filter(request => !request.path.includes('count_tokens')), 'toolu_ce')
        starts = existsSync(capture) ? readFileSync(capture, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]) : []
      },
      { env: { HOME: home, MERCURY_CONFIG_DIR: config, PATH: `${bin}:/usr/bin:/bin:${dirname(nodeBinPath())}`, STAND_IN_CAPTURE: capture, ...standInMachineEnv(machine) } },
    )
    return { starts, useOut, said }
  } finally {
    removeScratch(scratch)
  }
}

const [win2Iq2, win6Q3, win6Iq2, win8Q4, linuxCpu] = await Promise.all([
  runCase('win2-iq2', MODELS.iq2, { kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce GTX 965M', vramGib: 2047 / 1024, freeVramGib: 1660 / 1024 }),
  runCase('win6-q3', MODELS.q3, { kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce RTX 3060 Laptop GPU', vramGib: 6 }),
  runCase('win6-iq2', MODELS.iq2, { kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce RTX 3060 Laptop GPU', vramGib: 6 }),
  runCase('win8-q4', MODELS.q4, { kind: 'discrete', platform: 'win32', ramGib: 16, freeRamGib: 12, gpuName: 'NVIDIA GeForce RTX 4060 Laptop GPU', vramGib: 8 }),
  runCase('linux-cpu', MODELS.iq2, { kind: 'cpu', platform: 'linux', ramGib: 16, freeRamGib: 12 }),
])
const flagOf = (argv: readonly string[], name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
check('Windows 16 GB + 2 GB GPU runs Humanizer IQ2_XS-QAT (only 33% fits card) on CPU with -ngl 0 --no-repack', win2Iq2.starts.length === 1 && win2Iq2.starts[0]!.includes('-ngl') && win2Iq2.starts[0]!.includes('0'), `starts=${JSON.stringify(win2Iq2.starts)} use=${win2Iq2.useOut.slice(-300)} said=${win2Iq2.said.slice(0, 200)}`)
check('Windows 16 GB + 6 GB GPU runs Humanizer Q3-QAT (5.85 GiB vs 5.4 GiB card) partly on GPU with --fit on --fit-target 614', win6Q3.starts.length === 1 && flagOf(win6Q3.starts[0]!, '--fit') === 'on' && flagOf(win6Q3.starts[0]!, '--fit-target') === '614' && !win6Q3.starts[0]!.includes('-ngl'), `starts=${JSON.stringify(win6Q3.starts)} use=${win6Q3.useOut.slice(-300)} said=${win6Q3.said.slice(0, 200)}`)
check('Windows 16 GB + 6 GB GPU keeps Humanizer IQ2_XS-QAT (4.27 GiB <= 5.4 GiB VRAM) whole on GPU with --n-gpu-layers all', win6Iq2.starts.length === 1 && flagOf(win6Iq2.starts[0]!, '--n-gpu-layers') === 'all', `starts=${JSON.stringify(win6Iq2.starts)} use=${win6Iq2.useOut.slice(-300)} said=${win6Iq2.said.slice(0, 200)}`)
check('Windows 16 GB + 8 GB GPU runs Humanizer Q4_K_M (7.74 GiB vs 7.2 GiB card) partly on GPU with --fit on --fit-target 819', win8Q4.starts.length === 1 && flagOf(win8Q4.starts[0]!, '--fit') === 'on' && flagOf(win8Q4.starts[0]!, '--fit-target') === '819' && !win8Q4.starts[0]!.includes('-ngl'), `starts=${JSON.stringify(win8Q4.starts)} use=${win8Q4.useOut.slice(-300)} said=${win8Q4.said.slice(0, 200)}`)
check('Linux 16 GB CPU-only box passes -ngl 0 --no-repack when starting Copyedit', linuxCpu.starts.length === 1 && linuxCpu.starts[0]!.includes('-ngl') && linuxCpu.starts[0]!.includes('0'), `starts=${JSON.stringify(linuxCpu.starts)} use=${linuxCpu.useOut.slice(-300)} said=${linuxCpu.said.slice(0, 200)}`)

console.log(`copyedit windows GPU & CPU-only: ${failures} failed`)
process.exit(failures ? 1 : 0)
