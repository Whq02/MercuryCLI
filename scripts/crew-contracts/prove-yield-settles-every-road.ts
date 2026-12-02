#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const HOME = mkdtempSync(join(tmpdir(), 'yield-every-road-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_HOME = HOME
process.env.MERCURY_DAEMON_DIR = join(HOME, 'daemon')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.OPENAI_API_KEY = 'fixture-openai-key'
process.env.MERCURY_OPENAI_API_BASE = 'https://openai.fixture.invalid/v1'
process.env.ZAI_API_KEY = 'fixture-zai-key'
process.env.MERCURY_ZAI_API_BASE = 'https://zai.fixture.invalid/v4'
process.env.MOONSHOT_API_KEY = 'fixture-moonshot-key'
process.env.MERCURY_MOONSHOT_API_BASE = 'https://moonshot.fixture.invalid/v1'
process.env.GEMINI_API_KEY = 'fixture-gemini-key'
process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
process.env.MERCURY_STREAM_IDLE_TIMEOUT_MS = '5000'
for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MAX_RETRIES', 'MERCURY_MODEL', 'NODE_ENV', 'GOOGLE_API_KEY', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_AUTH_SCOPE_DIR', 'MERCURY_COMPAT_API_KEY']) delete process.env[name]
writeFileSync(join(HOME, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'api-key' }))

const WHERE = 'fix: each lane marks the row when its provider\'s finish was neither a tool call nor a stop (cutFinish, set where the lane stamps its stop reason: src/models/roads/openai/call-model/attemptSettle.ts, openaicompat/chat-call-model/attempt.ts, zai/zaiCallModel.ts), a note a lane mints carries roadNote, and standsClean in src/engine/loop/turn/afterTools.ts refuses a response that carries either mark'
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 700)} — ${WHERE}`}`)
}

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const t = await import('../core-runtime/turnScenarios.ts')
const { runToolCalls } = await import('../../src/engine/loop/turn/runToolCalls.ts')
const { afterTools } = await import('../../src/engine/loop/turn/afterTools.ts')
const { anthropicCallModel } = await import('../../src/models/roads/anthropic/streamCore.ts')
const { openaiCallModel } = await import('../../src/models/roads/openai/openaiCallModel.ts')
const { __resetOpenaiCatalogueForTest } = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const { zaiCallModel } = await import('../../src/models/roads/zai/zaiCallModel.ts')
const { geminiCallModel } = await import('../../src/models/roads/gemini/geminiCallModel.ts')
const { compatChatCallModel } = await import('../../src/models/roads/openaicompat/compatChatCallModel.ts')
const { moonshotLaneProfile } = await import('../../src/models/roads/moonshot/moonshotCallModel.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { getSchemaBoundStructuredOutputTool } = await import('../../src/tools/structured-output/StructuredOutputTool.ts')
const { CREWMATE_OUTCOME_SCHEMA } = await import('../../src/tools/structured-output/crewmateOutcome.ts')
const { settledAnswerField } = await import('../../src/tools/crewmate/structuredResult.ts')
import type { AssistantMessage, Message } from '../../src/engine/message-shapes/message.ts'

type Row = Record<string, unknown>
const f = t.fixtures
const TOOL = 'StructuredOutput'
const WORDS = 'ROAD-REPORT-WORDS'
const OUTCOME = { outcome: 'done', summary: 'the road helper is done', findings: [], unresolved: [], checks: [], recommendedNextAction: '' }
const ARGS = JSON.stringify(OUTCOME)
const bound = getSchemaBoundStructuredOutputTool(CREWMATE_OUTCOME_SCHEMA)
if (!bound.ok) throw new Error(bound.error)
const user = (content: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
const paramsFor = (model: string): Row => ({
  messages: [user('Report and call the tool.')],
  systemPrompt: asSystemPrompt(['Only answer the request.']),
  thinkingConfig: { type: 'disabled' },
  tools: [bound.tool],
  signal: new AbortController().signal,
  options: { model, querySource: 'agent:builtin:mercury-crew', agentId: 'a-road-fixture', onWait: () => {}, isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] },
})

const sse = (frames: string[]): Response => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_road_fixture' } })
}
const data = (body: unknown): string => `data: ${JSON.stringify(body)}\n\n`
const chatFrames = (model: string, finish: string): string[] => [
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant', content: WORDS }, finish_reason: null }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_road_1', type: 'function', function: { name: TOOL, arguments: ARGS } }] }, finish_reason: null }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: finish }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 } }),
  'data: [DONE]\n\n',
]
const responsesFrames = (terminal: 'response.completed' | 'response.incomplete'): string[] => {
  const message = { id: 'msg_road_1', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
  const call = { id: 'fc_road_1', type: 'function_call', call_id: 'call_road_1', name: TOOL, arguments: '' }
  const usage = { input_tokens: 120, output_tokens: 30, input_tokens_details: { cached_tokens: 0 } }
  return [
    data({ type: 'response.created', response: { id: 'resp_road_1', status: 'in_progress', output: [] } }),
    data({ type: 'response.output_item.added', output_index: 0, item: message }),
    data({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_road_1', content_index: 0, delta: WORDS }),
    data({ type: 'response.output_text.done', output_index: 0, item_id: 'msg_road_1', content_index: 0, text: WORDS }),
    data({ type: 'response.output_item.done', output_index: 0, item: { ...message, status: 'completed', content: [{ type: 'output_text', text: WORDS, annotations: [] }] } }),
    data({ type: 'response.output_item.added', output_index: 1, item: call }),
    data({ type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'fc_road_1', delta: ARGS }),
    data({ type: 'response.function_call_arguments.done', output_index: 1, item_id: 'fc_road_1', arguments: ARGS }),
    data({ type: 'response.output_item.done', output_index: 1, item: { ...call, arguments: ARGS } }),
    data({ type: terminal, response: { id: 'resp_road_1', status: terminal === 'response.completed' ? 'completed' : 'incomplete', ...(terminal === 'response.incomplete' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), output: [], usage } }),
  ]
}
const geminiFrames = (finishReason: string): string[] => [
  data({ candidates: [{ content: { role: 'model', parts: [{ text: WORDS }, { functionCall: { name: TOOL, args: OUTCOME } }] }, finishReason }], usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30 } }),
]
const anthropicFrames = (model: string, stop: string): string[] => {
  const event = (name: string, body: unknown): string => `event: ${name}\ndata: ${JSON.stringify(body)}\n\n`
  const usage = { input_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }
  return [
    event('message_start', { type: 'message_start', message: { id: 'msg_road_fixture', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } }),
    event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: WORDS } }),
    event('content_block_stop', { type: 'content_block_stop', index: 0 }),
    event('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_road_1', name: TOOL, input: {} } }),
    event('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ARGS } }),
    event('content_block_stop', { type: 'content_block_stop', index: 1 }),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { ...usage, output_tokens: 40 } }),
    event('message_stop', { type: 'message_stop' }),
  ]
}

let wire: { chat: string; responses: 'response.completed' | 'response.incomplete'; gemini: string } = { chat: 'tool_calls', responses: 'response.completed', gemini: 'STOP' }
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('http://127.0.0.1:')) return realFetch(input as never, init)
  if (url.includes(':streamGenerateContent')) return sse(geminiFrames(wire.gemini))
  if (url.includes('/models')) return Response.json({ data: [{ id: 'gpt-5.6-sol', supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true }] })
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return Response.json({})
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Row) : {}
  if (url.endsWith('/responses')) return sse(responsesFrames(wire.responses))
  if (url.includes('/chat/completions')) return sse(chatFrames(String(body.model ?? 'm'), wire.chat))
  return Response.json({ error: 'unexpected fixture url' }, { status: 404 })
}) as typeof fetch

async function minted(call: AsyncGenerator<unknown>): Promise<AssistantMessage[]> {
  const rows: AssistantMessage[] = []
  for await (const item of call) if ((item as AssistantMessage).type === 'assistant') rows.push(item as AssistantMessage)
  return rows
}
async function decide(rows: AssistantMessage[], model: string): Promise<{ said: string; answer: string | undefined }> {
  const planted = await t.plantReply({ tools: [{ name: TOOL, result: 'Structured output provided successfully' }], script: [f.yields(...rows)] })
  try {
    let answer: string | undefined
    const settle = settledAnswerField({ source: 'built-in' }, { turns: 0 }, model).settledAnswer
    ;(planted.run.params as Row).settledAnswer = (response: never, results: never): string | undefined => {
      answer = settle?.(response, results)
      return answer
    }
    await t.drain(runToolCalls(planted.run as never, planted.iter as never))
    const out = await t.drain(afterTools(planted.run as never, planted.iter as never))
    return { said: t.reasonOf(out.decision), answer }
  } finally {
    planted.close()
  }
}
const shape = (rows: AssistantMessage[]): string => JSON.stringify(rows.map(row => ({ blocks: (row.message.content as Array<{ type: string }>).map(block => block.type).join('+'), stop: row.message.stop_reason ?? null, error: row.isApiErrorMessage === true, cut: (row as Row).cutFinish ?? null, note: (row as Row).roadNote === true })))

type Road = { name: string; model: string; clean: () => AsyncGenerator<unknown>; cuts: Array<{ words: string; make: () => AsyncGenerator<unknown> }> }
const anthropic = (stop: string): AsyncGenerator<unknown> => {
  const model = 'claude-opus-4-6'
  const call = paramsFor(model)
  ;(call.options as Row).fetchOverride = (async () => sse(anthropicFrames(model, stop))) as never
  ;(call.options as Row).maxRetries = 0
  ;(call.options as Row).querySource = 'sdk'
  return anthropicCallModel(call as never) as AsyncGenerator<unknown>
}
const openai = (terminal: typeof wire.responses): AsyncGenerator<unknown> => {
  wire = { ...wire, responses: terminal }
  __resetOpenaiCatalogueForTest()
  return openaiCallModel(paramsFor('gpt-5.6-sol') as never) as AsyncGenerator<unknown>
}
const chat = (lane: 'compat' | 'zai', finish: string): AsyncGenerator<unknown> => {
  wire = { ...wire, chat: finish }
  return (lane === 'zai' ? zaiCallModel(paramsFor('glm-5.3') as never) : compatChatCallModel(moonshotLaneProfile, paramsFor('kimi-k3') as never)) as AsyncGenerator<unknown>
}
const gemini = (finish: string): AsyncGenerator<unknown> => {
  wire = { ...wire, gemini: finish }
  return geminiCallModel(paramsFor('gemini-4-argon') as never) as AsyncGenerator<unknown>
}
const ROADS: Road[] = [
  { name: 'Anthropic', model: 'claude-opus-4-6', clean: () => anthropic('tool_use'), cuts: [{ words: 'stop reason max_tokens', make: () => anthropic('max_tokens') }, { words: 'stop reason refusal', make: () => anthropic('refusal') }] },
  { name: 'OpenAI Responses', model: 'gpt-5.6-sol', clean: () => openai('response.completed'), cuts: [{ words: 'response.incomplete at max_output_tokens', make: () => openai('response.incomplete') }] },
  { name: 'compat chat (Kimi lane)', model: 'kimi-k3', clean: () => chat('compat', 'tool_calls'), cuts: [{ words: 'finish_reason length', make: () => chat('compat', 'length') }, { words: 'an unmapped finish_reason', make: () => chat('compat', 'paused_for_review') }, { words: 'finish_reason content_filter', make: () => chat('compat', 'content_filter') }] },
  { name: 'Z.AI', model: 'glm-5.3', clean: () => chat('zai', 'tool_calls'), cuts: [{ words: 'finish_reason length', make: () => chat('zai', 'length') }, { words: 'finish_reason sensitive', make: () => chat('zai', 'sensitive') }, { words: 'an unmapped finish_reason', make: () => chat('zai', 'paused_for_review') }] },
  { name: 'Gemini', model: 'gemini-4-argon', clean: () => gemini('STOP'), cuts: [{ words: 'finishReason MAX_TOKENS', make: () => gemini('MAX_TOKENS') }] },
]

for (const road of ROADS) {
  console.log(`\n── ${road.name} ──`)
  const rows = await minted(road.clean())
  const calls = rows.flatMap(row => row.message.content as Array<{ type: string; name?: string }>).filter(block => block.type === 'tool_use')
  check('the lane minted the words and one whole StructuredOutput call from its own wire', calls.length === 1 && calls[0]!.name === TOOL && JSON.stringify(rows).includes(WORDS) && rows.every(row => row.isApiErrorMessage !== true), shape(rows))
  const settled = await decide(rows, road.model)
  check('a clean response settles the run on the call, with the words as the answer', settled.said === 'end completed' && settled.answer === WORDS, `${settled.said} · answer ${JSON.stringify(settled.answer)} · ${shape(rows)}`)
  for (const cut of road.cuts) {
    const cutRows = await minted(cut.make())
    const whole = cutRows.flatMap(row => row.message.content as Array<{ type: string; name?: string }>).some(block => block.type === 'tool_use' && block.name === TOOL)
    const went = await decide(cutRows, road.model)
    check(`${cut.words} after a whole call does not settle: the run goes on to another request`, whole && went.said === 'hand_over next_turn' && went.answer === undefined, `${whole ? '' : 'the lane dropped the call · '}${went.said} · answer ${JSON.stringify(went.answer)} · ${shape(cutRows)}`)
    const notes = cutRows.filter(row => (row.message.content as Array<{ type: string; text?: string }>).some(block => block.type === 'text' && /^\[[a-z-]+\] the provider ended this response/.test(block.text ?? '')))
    if (notes.length > 0) check('the note the lane minted about that ending is marked as the road\'s, not the helper\'s words', notes.every(row => (row as Row).roadNote === true), shape(cutRows))
  }
}

globalThis.fetch = realFetch
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
