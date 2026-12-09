#!/usr/bin/env bun
import { builtRun } from '../lib/builtProduct.ts'

const WHERE = 'the reasoning_effort sent to Mistral is chosen by buildMistralExtras in src/models/roads/mistral/mistralCallModel.ts from the levels in the model\'s pin in src/models/facts/pins/mistralPins.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; reasoning_effort?: unknown }
const seen: Body[] = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    if (request.method !== 'POST') return Response.json({ object: 'list', data: ['mistral-large-4', 'mistral-small-2603'].map(id => ({ id, object: 'model', created: 1_780_000_000, max_context_length: 1_000_000, capabilities: { completion_chat: true, function_calling: true, reasoning: true, vision: true } })) })
    const body = (await request.json()) as Body
    seen.push(body)
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
  },
})

const asks: Array<[string, string]> = [['mistral-large-4', 'max'], ['mistral-large-4', 'medium'], ['mistral-small-2603', 'max'], ['mistral-small-2603', 'medium']]
try {
  const runs = await Promise.all(asks.map(([model, effort]) => builtRun(['run', '--model', model, '--effort', effort, '--format', 'rows', `Say done on ${model} at ${effort}.`], {
    env: { MISTRAL_API_KEY: 'proof-key-mistral-not-real', MERCURY_MISTRAL_API_BASE: `http://127.0.0.1:${server.port}/v1`, MERCURY_TOOL_SEARCH: 'off' },
    timeoutMs: 60_000,
  })))
  for (const [index, run] of runs.entries()) check(`the run on ${asks[index]!.join(' at ')} ends`, run.status === 0, run.stderr)
  const sent = (model: string, effort: string): unknown => seen.find(body => JSON.stringify(body).includes(`Say done on ${model} at ${effort}.`))?.reasoning_effort
  check('Mistral Large 4, which takes low, medium and high, is sent high for max', sent('mistral-large-4', 'max') === 'high', JSON.stringify(sent('mistral-large-4', 'max')))
  check('Mistral Large 4 is sent medium as asked', sent('mistral-large-4', 'medium') === 'medium', JSON.stringify(sent('mistral-large-4', 'medium')))
  check('Mistral Small 4, which takes none and high, is sent high for max', sent('mistral-small-2603', 'max') === 'high', JSON.stringify(sent('mistral-small-2603', 'max')))
  check('Mistral Small 4 is sent high for medium, its one level above none', sent('mistral-small-2603', 'medium') === 'high', JSON.stringify(sent('mistral-small-2603', 'medium')))
} finally {
  server.stop(true)
}
console.log(`mistral effort levels: ${failures} failed`)
process.exit(failures ? 1 : 0)
