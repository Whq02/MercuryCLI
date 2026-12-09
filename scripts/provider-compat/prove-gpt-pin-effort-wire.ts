#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { builtRun } from '../lib/builtProduct.ts'

const WHERE = 'a key-road GPT model whose /v1/models row states no reasoning levels takes its effort words and default from its pin in src/models/facts/pins/gptPins.ts (gpt-5.2: none…xhigh, default none, per developers.openai.com/api/docs/models/gpt-5.2), applied by rowAsWireServes in src/models/roads/openai/openaiCatalogue.ts; rebuild with bun run build.ts after a change'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

type Body = { model?: string; reasoning?: { effort?: string } }
const bodies: Body[] = []
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const path = new URL(req.url).pathname
  if (req.method !== 'POST') return path === '/v1/models' ? Response.json({ object: 'list', data: [{ id: 'gpt-5.2', object: 'model', created: 1765411200, owned_by: 'system' }] }) : Response.json({}, { status: 404 })
  const body = await req.json() as Body
  bodies.push(body)
  const events = [{ type: 'response.created', response: { id: randomUUID(), model: body.model } }, { type: 'response.output_text.delta', delta: 'ANSWERED' }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 3 } } }]
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
} })

async function sent(effort?: string): Promise<{ status: number | null; reasoning: unknown }> {
  const before = bodies.length
  const answer = await builtRun(['run', '--model', 'gpt-5.2', '--allowed-tools', 'Glob', '--sovereign', '--format', 'rows', ...(effort === undefined ? [] : ['--effort', effort]), 'GPT-PIN-EFFORT-ASK'], {
    env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` },
    timeoutMs: 60_000,
  })
  return { status: answer.status, reasoning: bodies.slice(before).at(-1)?.reasoning }
}

try {
  const standing = await sent()
  check('gpt-5.2 with no effort asked sends its page default, none', standing.status === 0 && (standing.reasoning as Body['reasoning'])?.effort === 'none', JSON.stringify(standing))
  const high = await sent('high')
  check('gpt-5.2 asked for high effort sends high', high.status === 0 && (high.reasoning as Body['reasoning'])?.effort === 'high', JSON.stringify(high))
  const max = await sent('max')
  check('gpt-5.2 asked for max, which its page does not list, sends its highest, xhigh', max.status === 0 && (max.reasoning as Body['reasoning'])?.effort === 'xhigh', JSON.stringify(max))
} finally {
  server.stop(true)
}

console.log(`${failures ? 'FAIL' : 'PASS'} gpt-pin-effort-wire: ${failures} failed`)
process.exit(failures ? 1 : 0)
