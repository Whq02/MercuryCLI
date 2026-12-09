#!/usr/bin/env bun
import { builtRun, withLiveRunner } from '../lib/builtProduct.ts'

const WHERE = 'a typed Mistral id is matched only against its own road in matchReachableModelName in src/models/catalogue/modelNameRoad.ts, and the reasoning_effort sent is chosen by buildMistralExtras in src/models/roads/mistral/mistralCallModel.ts from the levels in the model\'s pin in src/models/facts/pins/mistralPins.ts'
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
    if (request.method !== 'POST') return Response.json({ object: 'list', data: ['zai-glm-5-4', 'zai-glm-5-3', 'mistral-large-4', 'mistral-small-2603'].map(id => ({ id, object: 'model', created: 1_780_000_000, max_context_length: 1_000_000, capabilities: { completion_chat: true, function_calling: true, reasoning: true, vision: true } })) })
    const body = (await request.json()) as Body
    seen.push(body)
    const usage = JSON.stringify(body).includes(ask('zai-glm-5-4', 'max'))
      ? { prompt_tokens: 1_000_000, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 1_000_000 } }
      : { prompt_tokens: 0, completion_tokens: 0 }
    return sse([{ id: 'fixture', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'done' }, finish_reason: null }] }, { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }])
  },
})

const cliAsks: Array<[string, string]> = [['zai-glm-5-4', 'max'], ['zai-glm-5-3', 'max']]
const effortAsks: Array<[string, string]> = [['zai-glm-5-4', 'medium'], ['mistral-large-4', 'max'], ['mistral-small-2603', 'medium']]
const ask = (model: string, effort: string): string => `Say done on ${model} at ${effort}.`
const env = { MISTRAL_API_KEY: 'proof-key-mistral-not-real', MERCURY_MISTRAL_API_BASE: `http://127.0.0.1:${server.port}/v1`, MERCURY_TOOL_SEARCH: 'off' }
try {
  const cliRuns = []
  for (const [model, effort] of cliAsks) {
    const run = await builtRun(['run', '--model', model, '--effort', effort, '--format', 'rows', ask(model, effort)], { env, timeoutMs: 60_000 })
    cliRuns.push(run)
    check(`the run on ${model} at ${effort} ends`, run.status === 0, run.stdout.slice(-400) + run.stderr)
  }
  const effortOutcomes = await withLiveRunner(
    async runner => {
      const results: Array<{ status?: string }> = []
      for (const [index, [model, effort]] of effortAsks.entries()) {
        if (index > 0) {
          await runner.request('session/set_model', { model })
          await runner.request('session/set_effort', { effort })
        }
        await runner.prompt(ask(model, effort))
        results.push((await runner.waitFor(`turn ${index + 1} on ${model} at ${effort} ends`, row => row.type === 'outcome' && row.turn === index + 1, 60_000)) as { status?: string })
      }
      return results
    },
    { argv: ['--model', effortAsks[0]![0], '--effort', effortAsks[0]![1]], env },
  )
  for (const [index, outcome] of effortOutcomes.entries()) check(`the run on ${effortAsks[index]!.join(' at ')} ends`, outcome.status === 'completed', JSON.stringify(outcome))
  const body = (model: string, effort: string): Body | undefined => seen.find(sent => JSON.stringify(sent).includes(ask(model, effort)))
  for (const model of ['zai-glm-5-4', 'zai-glm-5-3']) check(`Mistral's ${model}, typed as its id, reaches Mistral under that id, not Z.ai's GLM`, body(model, 'max')?.model === model, JSON.stringify(body(model, 'max')?.model))
  check('GLM-5.4 on Mistral is sent max when max is asked, a level it takes', body('zai-glm-5-4', 'max')?.reasoning_effort === 'max', JSON.stringify(body('zai-glm-5-4', 'max')?.reasoning_effort))
  check('GLM-5.4 on Mistral, which takes low, high and max, is sent low for medium, the nearest level below', body('zai-glm-5-4', 'medium')?.reasoning_effort === 'low', JSON.stringify(body('zai-glm-5-4', 'medium')?.reasoning_effort))
  check('Mistral Large 4, which takes low, medium and high, is sent high for max', body('mistral-large-4', 'max')?.reasoning_effort === 'high', JSON.stringify(body('mistral-large-4', 'max')?.reasoning_effort))
  check('Mistral Small 4, which takes none and high, is sent high for medium', body('mistral-small-2603', 'medium')?.reasoning_effort === 'high', JSON.stringify(body('mistral-small-2603', 'medium')?.reasoning_effort))
  const outcome = (cliRuns[0]?.stdout ?? '').split('\n').filter(line => line.includes('"type":"outcome"')).map(line => JSON.parse(line) as { cost_usd?: number }).at(-1)
  check('a million cached input tokens on GLM-5.4 cost Mistral\'s $0.14, not Z.ai\'s $0.26', outcome?.cost_usd !== undefined && Math.abs(outcome.cost_usd - 0.14) < 1e-9, JSON.stringify(outcome?.cost_usd))
} finally {
  server.stop(true)
}
console.log(`mistral effort levels: ${failures} failed`)
process.exit(failures ? 1 : 0)
