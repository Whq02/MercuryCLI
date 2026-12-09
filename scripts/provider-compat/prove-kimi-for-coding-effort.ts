#!/usr/bin/env bun
import { builtRun } from '../lib/builtProduct.ts'

const WHERE = 'the levels kimi-for-coding takes are pinned in src/models/facts/pins/kimiPins.ts and put on the wire by buildMoonshotExtras in src/models/roads/openaicompat/compatWire.ts'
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
    if (request.method !== 'POST') return Response.json({ object: 'list', data: [{ id: 'kimi-for-coding', object: 'model', created: 1_790_000_000, owned_by: 'moonshot', context_length: 1_048_576, supports_reasoning: true }] })
    const body = (await request.json()) as Body
    seen.push(body)
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
  },
})

const efforts = ['max', 'medium']
try {
  const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'kimi-for-coding', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
    env: { MOONSHOT_API_KEY: 'proof-key-moonshot-not-real', MERCURY_MOONSHOT_API_BASE: `http://127.0.0.1:${server.port}/v1` },
    timeoutMs: 60_000,
  })))
  for (const [index, run] of runs.entries()) check(`the run on kimi-for-coding at ${efforts[index]} ends`, run.status === 0, run.stderr)
  const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
  check('kimi-for-coding is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
  check('kimi-for-coding, which takes low, high and max, is sent high for medium, as Kimi maps it', sent('medium')?.reasoning_effort === 'high', JSON.stringify(sent('medium')?.reasoning_effort))
} finally {
  server.stop(true)
}
console.log(`kimi-for-coding effort: ${failures} failed`)
process.exit(failures ? 1 : 0)
