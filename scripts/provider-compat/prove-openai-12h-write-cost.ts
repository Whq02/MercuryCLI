#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { builtDist } from '../lib/builtProduct.ts'
import { seedFirstRun } from '../lib/firstRunSeed.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'
import { nodeBinPath } from '../lib/nodeBin.ts'
import { removeScratch } from '../lib/removeScratch.ts'

const MODEL = 'gpt-6-sol'
const PAGE_RULE =
  "multiply ordinary input tokens by the model's input price, `cached_tokens` by its cached-input price, `ttl_30m_tokens` by 1.25× its input price, and `ttl_12h_tokens` by 2.5× its input price"
const WHERE = `parseUsage in src/models/roads/openai/openaiWire.ts reads input_tokens_details.cache_write_tokens_details, mapOpenaiUsageToAnthropic in src/models/roads/openai/call-model/attemptSettle.ts carries ttl_12h_tokens as the write kept longest, and calculateUSDCost in src/models/usage/modelCost.ts prices it; https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-10): "${PAGE_RULE}"`

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Details = { cached_tokens?: number; cache_write_tokens?: number; cache_write_tokens_details?: { ttl_30m_tokens: number; ttl_12h_tokens: number } }
const N = 100_000
const SCENES: Record<string, { input_tokens: number; input_tokens_details: Details }> = {
  plain: { input_tokens: N, input_tokens_details: { cached_tokens: 0 } },
  read: { input_tokens: N, input_tokens_details: { cached_tokens: N } },
  short: { input_tokens: N, input_tokens_details: { cached_tokens: 0, cache_write_tokens: N, cache_write_tokens_details: { ttl_30m_tokens: N, ttl_12h_tokens: 0 } } },
  long: { input_tokens: N, input_tokens_details: { cached_tokens: 0, cache_write_tokens: N, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: N } } },
  page: { input_tokens: 12_000, input_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 7_000, cache_write_tokens_details: { ttl_30m_tokens: 3_000, ttl_12h_tokens: 4_000 } } },
}

const answered: Record<string, number> = {}
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const [, scene = ''] = new URL(request.url).pathname.split('/')
    if (request.method === 'GET') {
      return Response.json({ data: [{ id: MODEL, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 1_050_000 }] })
    }
    const raw = await request.text()
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no handoff' } }, { status: 400 })
    answered[scene] = (answered[scene] ?? 0) + 1
    const id = `resp_${randomUUID()}`
    const events = [
      { type: 'response.created', response: { id, model: MODEL } },
      { type: 'response.output_text.delta', delta: 'OK' },
      { type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] } },
      { type: 'response.completed', response: { id, model: MODEL, usage: { ...SCENES[scene], output_tokens: 0 } } },
    ]
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'openai-12h-cost-')))
const project = join(root, 'project')
mkdirSync(project, { recursive: true })
writeFileSync(join(project, 'README.md'), '# OpenAI 12h write cost proof\n')

async function mercury(scene: string, argv: string[]): Promise<{ status: number; stdout: string }> {
  const home = join(root, scene)
  mkdirSync(home, { recursive: true })
  seedFirstRun(home, [project])
  const node = nodeBinPath()
  const child = Bun.spawn([node, builtDist(), ...argv], {
    cwd: project,
    env: {
      PATH: `/usr/bin:/bin:${dirname(node)}`,
      HOME: root,
      TERM: 'dumb',
      MERCURY_CONFIG_DIR: home,
      MERCURY_DAEMON_DIR: join(home, 'daemon'),
      MERCURY_CREDENTIAL_STORE: 'file',
      MERCURY_LOCAL_PROBE_TARGETS: 'none',
      MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      TMPDIR: tmpdir(),
      OPENAI_API_KEY: 'proof-key-openai-not-real',
      MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/${scene}/v1`,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [status, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
  return { status, stdout }
}

async function turnCost(scene: string): Promise<number> {
  const run = await mercury(scene, ['run', '--model', MODEL, '--format', 'rows', 'Say OK.'])
  const outcome = run.stdout.split('\n').filter(line => line.includes('"type":"outcome"')).map(line => JSON.parse(line) as { cost_usd?: number }).at(-1)
  return run.status === 0 && answered[scene] === 1 && typeof outcome?.cost_usd === 'number' ? outcome.cost_usd : NaN
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))

try {
  const scenes = Object.keys(SCENES)
  const costs = await Promise.all(scenes.map(turnCost))
  const cost: Record<string, number> = Object.fromEntries(scenes.map((scene, index) => [scene, costs[index]!]))
  const told = JSON.stringify({ cost, answered })
  check('each turn exits 0 after one request and its outcome row carries a cost', Object.values(cost).every(Number.isFinite) && cost.plain! > 0 && cost.read! > 0 && cost.read! < cost.plain!, told)
  check('tokens written for 30 minutes cost 1.25× the input price', near(cost.short!, 1.25 * cost.plain!), told)
  check('tokens written for 12 hours cost 2.5× the input price, twice the 30-minute write', near(cost.long!, 2.5 * cost.plain!) && near(cost.long!, 2 * cost.short!), told)
  const byThePage = (1_000 * cost.plain! + 4_000 * cost.read! + 3_000 * 1.25 * cost.plain! + 4_000 * 2.5 * cost.plain!) / N
  check("the page's own usage example (12,000 in: 4,000 read, 3,000 written for 30 minutes, 4,000 for 12 hours) costs what its rule says", near(cost.page!, byThePage), JSON.stringify({ page: cost.page, byThePage }))
  const history = await mercury('page', ['usage', '--history', '--json'])
  const report = JSON.parse(history.stdout || '{}') as { totals?: { turns?: number; costUSD?: number } }
  check('the saved session is priced the same when usage --history reads it back', history.status === 0 && report.totals?.turns === 1 && near(report.totals.costUSD ?? NaN, cost.page!), JSON.stringify({ status: history.status, totals: report.totals ?? null, page: cost.page }))
} finally {
  server.stop(true)
  removeScratch(root)
}

console.log(`\nprove-openai-12h-write-cost: ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
