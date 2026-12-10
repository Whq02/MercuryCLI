#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { withLiveRunner } from '../lib/builtProduct.ts'
import { HANDOFF_ASK_MARK } from '../lib/fixtureApi.ts'

const DEFAULTS_SOURCE = 'https://developers.openai.com/api/docs/guides/prompt-caching (read 2026-12-09)'
const DEFAULTS_QUOTE = 'Organizations _without_ Zero Data Retention enabled default to `24h`. Organizations _with_ Zero Data Retention enabled default to `in_memory`.'
const WHERE = `the OpenAI Responses request is built by buildOpenaiResponsesRequest in src/models/roads/openai/responsesBridge.ts, called from src/models/roads/openai/call-model/prepareTurn.ts; Mercury sends neither prompt_cache_retention nor prompt_cache_options, so on GPT-5.5 and earlier the organization's own default applies: "${DEFAULTS_QUOTE}" (${DEFAULTS_SOURCE}); on GPT-5.6 and later the lifetime is the 30-minute default, or the ttl openaiSystemText.ts puts on the prefix breakpoint when routing.openai.promptCacheTtl is 12h`
const MODELS = ['gpt-5.5', 'gpt-5.5-pro', 'gpt-5.4', 'gpt-5.2', 'gpt-4.1', 'gpt-5.6-sol', 'gpt-6-sol']

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; prompt_cache_retention?: unknown; prompt_cache_options?: unknown }
const seen: Body[] = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    if (request.method === 'GET') return Response.json({ data: MODELS.map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true, context_window: 200_000 })) })
    const raw = await request.text()
    const body = JSON.parse(raw) as Body
    if (raw.includes(HANDOFF_ASK_MARK)) return Response.json({ error: { message: 'no note in this fixture' } }, { status: 400 })
    seen.push(body)
    const events = [{ type: 'response.created', response: { id: randomUUID(), model: body.model } }, { type: 'response.output_text.delta', delta: 'complete' }, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 3, input_tokens_details: { cached_tokens: 10 } } } }]
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
  },
})

try {
  const outcomes = await withLiveRunner(
    async runner => {
      const statuses: Array<string | undefined> = []
      for (const [index, model] of MODELS.entries()) {
        if (index > 0) await runner.request('session/set_model', { model })
        await runner.prompt(`Answer complete, turn ${index + 1}.`)
        statuses.push(((await runner.waitFor(`turn ${index + 1} on ${model} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string }).status)
      }
      return statuses
    },
    { argv: ['--model', MODELS[0]!], env: { OPENAI_API_KEY: 'proof-key-openai-not-real', MERCURY_OPENAI_API_BASE: `http://127.0.0.1:${server.port}/v1` } },
  )
  check(`a turn on each of ${MODELS.join(', ')} with an API key completes`, outcomes.length === MODELS.length && outcomes.every(status => status === 'completed'), JSON.stringify(outcomes))
  check('every model was asked', MODELS.every(model => seen.some(body => body.model === model)), JSON.stringify(seen.map(body => body.model)))
  const carried = seen.filter(body => body.prompt_cache_retention !== undefined || body.prompt_cache_options !== undefined)
  check('no request carries prompt_cache_retention or prompt_cache_options', carried.length === 0, JSON.stringify(carried.map(body => [body.model, body.prompt_cache_retention ?? null, body.prompt_cache_options ?? null])))
} finally {
  server.stop(true)
}
console.log(`openai cache retention: ${failures} failed`)
process.exit(failures ? 1 : 0)
