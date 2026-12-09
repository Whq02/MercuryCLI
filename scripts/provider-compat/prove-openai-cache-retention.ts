#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { withLiveRunner } from '../lib/builtProduct.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

const WHERE = 'the field policy is openaiCacheRetention and rejectOpenaiCacheRetention in src/models/roads/openai/openaiCacheRetention.ts; the one retry is in the OpenAI Responses road beside it'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; prompt_cache_retention?: unknown }
const seen: Array<{ endpoint: string; body: Body }> = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const [, endpoint = ''] = new URL(request.url).pathname.split('/')
    if (request.method === 'GET') return Response.json({ data: ['gpt-5.5', 'gpt-5.6-sol', 'gpt-4.1'].map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high', 'max'], visibility: 'list', supported_in_api: true, context_window: 200_000 })) })
    const raw = await request.text()
    const body = JSON.parse(raw) as Body
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no note in this fixture' } }, { status: 400 })
    seen.push({ endpoint, body })
    if (endpoint === 'unrelated') return Response.json({ error: { message: 'Invalid unrelated field', code: 'invalid_request_error' } }, { status: 400 })
    if (endpoint === 'reject' && body.prompt_cache_retention !== undefined) return Response.json({ error: { message: 'Unsupported parameter prompt_cache_retention', param: 'prompt_cache_retention', code: 'invalid_request_error' } }, { status: 400 })
    const events = [{ type: 'response.created', response: { id: randomUUID(), model: body.model } }, { type: 'response.output_text.delta', delta: 'complete' }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 3, input_tokens_details: { cached_tokens: 10 } } } }]
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})
type Outcome = { status?: string }

function session(endpoint: string, models: string[]): Promise<Outcome[]> {
  return withLiveRunner(
    async runner => {
      const outcomes: Outcome[] = []
      for (const [index, model] of models.entries()) {
        if (index > 0 && model !== models[index - 1]) await runner.request('session/set_model', { model })
        await runner.prompt(`Answer complete, turn ${index + 1}.`)
        outcomes.push((await runner.waitFor(`turn ${index + 1} on ${endpoint} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as Outcome)
      }
      return outcomes
    },
    { argv: ['--model', models[0]!], env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/${endpoint}/v1` } },
  )
}
const fields = (endpoint: string): unknown[] => seen.filter(entry => entry.endpoint === endpoint).map(entry => entry.body.prompt_cache_retention ?? null)

try {
  const [, , refused, unrelated] = await Promise.all([session('documented', ['gpt-5.5']), session('other', ['gpt-5.6-sol']), session('reject', ['gpt-5.5', 'gpt-5.5', 'gpt-4.1']), session('unrelated', ['gpt-5.6-sol'])])
  check('a documented API-key model asks for 24h retention', JSON.stringify(fields('documented')) === '["24h"]', JSON.stringify(fields('documented')))
  check('a model whose page lists another cache policy gets no retention field', JSON.stringify(fields('other')) === '[null]', JSON.stringify(fields('other')))
  const rejected = seen.filter(entry => entry.endpoint === 'reject').map(entry => entry.body)
  check('a field refusal is retried once without the field and remembered for the next turn on that model', JSON.stringify(fields('reject').slice(0, 3)) === '["24h",null,null]', JSON.stringify(fields('reject')))
  check('the refused field costs no answer: both turns complete', refused[0]?.status === 'completed' && refused[1]?.status === 'completed', JSON.stringify(refused))
  if (rejected.length > 1) {
    const { prompt_cache_retention: _, ...first } = rejected[0]!
    check('the retry keeps every other request byte', JSON.stringify(first) === JSON.stringify(rejected[1]))
  }
  check('one model refusal never disables another documented model: gpt-4.1 asks again', fields('reject')[3] === '24h' && rejected[3]?.model === 'gpt-4.1', JSON.stringify(rejected.map(body => [body.model, body.prompt_cache_retention ?? null])))
  check('an unrelated 400 is not retried as a cache refusal', fields('unrelated').length === 1 && unrelated[0]?.status !== 'completed', JSON.stringify({ fields: fields('unrelated'), outcome: unrelated }))
} finally {
  server.stop(true)
}
console.log(`openai cache retention: ${failures} failed`)
process.exit(failures ? 1 : 0)
