#!/usr/bin/env bun
import { builtRun } from '../lib/builtProduct.ts'

const WHERE = 'MiniMax-M4\'s thinking dial and effort levels are pinned in src/models/facts/pins/minimaxPins.ts and put on the wire by buildMinimaxExtras in src/models/roads/minimax/minimaxCallModel.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; reasoning_effort?: unknown; thinking?: unknown }
const seen: Body[] = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    if (request.method !== 'POST') return Response.json({ object: 'list', data: [{ id: 'MiniMax-M4', object: 'model', created: 1_790_000_000, owned_by: 'minimax' }] })
    const body = (await request.json()) as Body
    seen.push(body)
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
  },
})

const efforts = ['max', 'medium']
try {
  const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'MiniMax-M4', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
    env: { MINIMAX_API_KEY: 'proof-key-minimax-not-real', MERCURY_MINIMAX_API_BASE: `http://127.0.0.1:${server.port}/v1` },
    timeoutMs: 60_000,
  })))
  for (const [index, run] of runs.entries()) check(`the run on MiniMax-M4 at ${efforts[index]} ends`, run.status === 0, run.stderr)
  const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
  check('MiniMax-M4 is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
  check('MiniMax-M4, which takes low to max, is sent medium as asked', sent('medium')?.reasoning_effort === 'medium', JSON.stringify(sent('medium')?.reasoning_effort))
  check('no MiniMax-M4 request asks to turn thinking off, which it refuses', seen.length === efforts.length && seen.every(body => JSON.stringify(body.thinking ?? null) !== JSON.stringify({ type: 'disabled' })), JSON.stringify(seen.map(body => body.thinking)))
} finally {
  server.stop(true)
}
console.log(`minimax m4 effort: ${failures} failed`)
process.exit(failures ? 1 : 0)
