#!/usr/bin/env bun
import { builtRun } from '../lib/builtProduct.ts'

const WHERE = 'GLM-5.4\'s effort levels and its thinking lock are pinned in src/models/facts/pins/glmPins.ts and put on the wire by zaiCallModel in src/models/roads/zai/zaiCallModel.ts'
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 600)} — ${WHERE}`}`)
}

type Body = { model?: string; reasoning_effort?: unknown; thinking?: { type?: unknown } }
const seen: Body[] = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    if (request.method !== 'POST') return Response.json({ object: 'list', data: [{ id: 'glm-5.4', object: 'model', owned_by: 'z-ai' }] })
    const body = (await request.json()) as Body
    seen.push(body)
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1 } }])
  },
})

const efforts = ['max', 'medium']
try {
  const runs = await Promise.all(efforts.map(effort => builtRun(['run', '--model', 'glm-5.4', '--effort', effort, '--format', 'rows', `Say done at ${effort}.`], {
    env: { ZAI_API_KEY: 'proof-key-zai-not-real', MERCURY_ZAI_API_BASE: `http://127.0.0.1:${server.port}/api/paas/v4`, MERCURY_ZAI_CODING_API_BASE: `http://127.0.0.1:${server.port}/api/coding/paas/v4` },
    timeoutMs: 60_000,
  })))
  for (const [index, run] of runs.entries()) check(`the run on GLM-5.4 at ${efforts[index]} ends`, run.status === 0, run.stderr)
  const sent = (effort: string): Body | undefined => seen.find(body => JSON.stringify(body).includes(`Say done at ${effort}.`))
  check('GLM-5.4 is sent max when max is asked', sent('max')?.reasoning_effort === 'max', JSON.stringify(sent('max')?.reasoning_effort))
  check('GLM-5.4, which takes low, high and max, is sent low for medium', sent('medium')?.reasoning_effort === 'low', JSON.stringify(sent('medium')?.reasoning_effort))
  check('every GLM-5.4 request has thinking enabled, the only type it takes', seen.length === efforts.length && seen.every(body => body.thinking?.type === 'enabled'), JSON.stringify(seen.map(body => body.thinking)))
} finally {
  server.stop(true)
}
console.log(`zai glm-5.4 wire: ${failures} failed`)
process.exit(failures ? 1 : 0)
