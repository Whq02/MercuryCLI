#!/usr/bin/env bun
import { isDeepStrictEqual } from 'node:util'
import { fixtureCli } from '../lib/builtProduct.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'

const WHERE = 'the OpenRouter Responses body is built by buildOpenrouterResponsesBody in src/models/roads/openrouter/openrouterResponsesTransport.ts; the chat body by streamCompatChat in src/models/roads/openaicompat/compatChatClient.ts; rebuild with bun run build.ts after a change'
const TOOL = 'StructuredOutput'
const PARENT = 'OR-FORCED-PARENT-ASK'
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }
const ANSWER = { answer: 'the forced hand-back arrived' }
const CONFLICT = 'tool_choice conflicts with openrouter:tool_search. Deferred tools are revealed through tool_choice, so it must be omitted or set to {"type": "allowed_tools", ...}.'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 900)} — ${WHERE}`}`)
}

type Body = { model?: string; tools?: Array<{ type?: string; name?: string; defer_loading?: boolean; function?: { name?: string } }>; tool_choice?: unknown }
const seen: Array<{ path: string; body: Body; status: number }> = []
const sse = (events: unknown[]): Response => new Response(`${events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const named = (choice: unknown): string | undefined => {
  const c = choice as { type?: string; mode?: string; tools?: Array<{ name?: string }>; function?: { name?: string } } | undefined
  if (c?.type === 'allowed_tools' && c.mode === 'required') return c.tools?.[0]?.name
  return c?.type === 'function' ? c.function?.name : undefined
}

const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
  const path = new URL(req.url).pathname
  if (req.method !== 'POST') return path.endsWith('/models') ? Response.json({ data: [] }) : Response.json({}, { status: 404 })
  const body = await req.json() as Body
  const searched = body.tools?.some(tool => tool.type === 'openrouter:tool_search') === true
  const choice = body.tool_choice as { type?: string } | string | undefined
  if (searched && choice !== undefined && choice !== 'auto' && (typeof choice !== 'object' || choice.type !== 'allowed_tools')) {
    seen.push({ path, body, status: 400 })
    return Response.json({ error: { code: 400, message: CONFLICT } }, { status: 400 })
  }
  seen.push({ path, body, status: 200 })
  const call = named(choice)
  if (path.endsWith('/responses')) {
    const id = `resp-${seen.length}`
    const output = call === undefined
      ? [{ type: 'response.output_text.delta', delta: 'CHILD-PROSE' }]
      : [
          { type: 'response.output_item.added', item: { type: 'function_call', id: `fc-${id}`, call_id: `call-${id}`, name: call } },
          { type: 'response.output_item.done', item: { type: 'function_call', id: `fc-${id}`, call_id: `call-${id}`, name: call, arguments: JSON.stringify(ANSWER) } },
        ]
    return sse([{ type: 'response.created', response: { id, model: body.model } }, ...output, { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 4 } } }])
  }
  const delta = call === undefined ? { role: 'assistant', content: 'CHILD-PROSE' } : { role: 'assistant', tool_calls: [{ index: 0, id: `call-${seen.length}`, type: 'function', function: { name: call, arguments: JSON.stringify(ANSWER) } }] }
  return sse([{ id: 'chat', model: body.model, choices: [{ index: 0, delta, finish_reason: null }] }, { id: 'chat', choices: [{ index: 0, delta: {}, finish_reason: call === undefined ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 4 } }])
} })

type Road = { label: string; model: string; env: Record<string, string>; path: string; expected: unknown; searched: boolean }
const roads: Road[] = [
  { label: 'a Claude model on the Responses road', model: 'openrouter/anthropic/claude-sonnet-4.6', env: {}, path: '/responses', expected: { type: 'allowed_tools', mode: 'required', tools: [{ type: 'function', name: TOOL }] }, searched: true },
  { label: 'a non-Claude model with thinking off on the Responses road', model: 'openrouter/openai/gpt-4o-mini', env: { MERCURY_THINKING_BUDGET: '0' }, path: '/responses', expected: { type: 'allowed_tools', mode: 'required', tools: [{ type: 'function', name: TOOL }] }, searched: true },
  { label: 'the chat road (deferral off)', model: 'openrouter/openai/gpt-4o-mini', env: { MERCURY_THINKING_BUDGET: '0', MERCURY_TOOL_DEFER: '0' }, path: '/chat/completions', expected: { type: 'function', function: { name: TOOL } }, searched: false },
]

const launch = (road: Road): Promise<{ status: number | null; stderr: string; tail: string }> => {
  const turns: ScriptedTurn[] = [
    { kind: 'tool_use', name: 'Crewmate', id: 'or-forced-launch', input: { description: 'forced hand-back', prompt: `OR-FORCED-BRIEF ${road.model}`, output_schema: SCHEMA, model: road.model }, whenSaid: PARENT },
    { kind: 'text', text: 'PARENT-DONE', whenSaid: PARENT },
  ]
  return fixtureCli(turns, ['run', '--allowed-tools', 'Crewmate', '--sovereign', '--format', 'rows', PARENT], {
    env: { OPENROUTER_API_KEY: 'proof-key-openrouter-not-real', MERCURY_OPENROUTER_API_BASE: `http://127.0.0.1:${server.port}/api/v1`, ...road.env },
    timeoutMs: 60_000,
  }).then(answer => ({ status: answer.status, stderr: answer.stderr, tail: answer.api.requests.at(-1)?.raw ?? '' }))
}

try {
  const runs = await Promise.all(roads.map(launch))
  roads.forEach((road, index) => {
    console.log(`\n── a crewmate's forced hand-back on ${road.label} (${road.model}) ──`)
    const run = runs[index]!
    const asks = seen.filter(row => row.path.endsWith(road.path) && row.body.model === road.model.slice('openrouter/'.length))
    const forced = asks.filter(row => row.body.tool_choice !== undefined && row.body.tool_choice !== 'auto')
    check('the run settles', run.status === 0, `exit ${String(run.status)} ${run.stderr.slice(-600)}`)
    check('the last repair turn is the one forced request, and no other request carries a tool choice', forced.length === 1 && asks.indexOf(forced[0]!) === 2, `tool_choice per request: ${asks.map(row => JSON.stringify(row.body.tool_choice) ?? 'none').join(' ')}`)
    check(`it names ${TOOL} in the form this road documents: ${JSON.stringify(road.expected)}`, isDeepStrictEqual(forced[0]?.body.tool_choice, road.expected), `sent ${JSON.stringify(forced[0]?.body.tool_choice)}`)
    const tools = forced[0]?.body.tools ?? []
    check(road.searched ? 'beside it the body still carries openrouter:tool_search first and the deferred tools' : 'the chat body carries no openrouter:tool_search, which chat refuses', road.searched ? tools[0]?.type === 'openrouter:tool_search' && tools.some(tool => tool.defer_loading === true) : !tools.some(tool => tool.type === 'openrouter:tool_search'), `tools[0] ${JSON.stringify(tools[0])?.slice(0, 120)}; ${tools.filter(tool => tool.defer_loading === true).length} deferred`)
    check('OpenRouter refuses none of the requests', asks.every(row => row.status === 200), `statuses ${asks.map(row => row.status).join(' ')}`)
    check(`the crewmate answers through the forced ${TOOL} and its launch comes back repaired`, run.tail.includes('structured status=\\"repaired\\"') && run.tail.includes(ANSWER.answer), `the launch came back ${/structured status=\\"(\w+)\\"/.exec(run.tail)?.[0] ?? 'with no structured status'}`)
  })
} catch (error) {
  check('the three runs ended', false, String(error))
} finally {
  server.stop(true)
}
console.log(failures ? `\nFAIL openrouter-forced-choice: ${failures} failed` : '\nPASS openrouter-forced-choice')
process.exit(failures ? 1 : 0)
