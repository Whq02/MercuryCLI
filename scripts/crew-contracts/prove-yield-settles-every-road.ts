#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { proofHome as HOME } from '../lib/hermetic.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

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
process.env.META_API_KEY = 'fixture-meta-key'
process.env.MERCURY_META_API_BASE = 'https://meta.fixture.invalid/v1'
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
await import('../../src/tools/crewmate/CrewmateTool.tsx')
const { settledAnswerField, answerOf } = (await import('../../src/tools/crewmate/structuredResult.ts')) as unknown as { settledAnswerField: typeof import('../../src/tools/crewmate/structuredResult.ts').settledAnswerField; answerOf?: (rows: readonly Message[], contract: { source: 'built-in' | 'dispatch' } | undefined, model: string, completed?: boolean) => string }
const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
const { followUpRowOf, publishCrewmateResult, citingPermissionOf } = (await import('../../src/tools/crewmate/run/repair.ts')) as unknown as { followUpRowOf: typeof import('../../src/tools/crewmate/run/repair.ts').followUpRowOf; publishCrewmateResult: typeof import('../../src/tools/crewmate/run/repair.ts').publishCrewmateResult; citingPermissionOf?: (helper: unknown, launcher: unknown) => unknown }
const { callModelOf, unarmedCrewmateRun } = await import('../../src/tools/crewmate/run/watch.ts')
const { readCrewmateResultFile } = await import('../../src/tools/crewmate/resultFile.ts')
const { productionDeps } = await import('../../src/engine/turn-entry/turnLoopDeps.ts')
const { createAssistantMessage } = await import('../../src/engine/messages/messages.ts')
const { asAgentId } = await import('../../src/sessions/transcripts/ids.ts')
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
const chatFrames = (model: string, finish: string, silent: boolean, twice: boolean): string[] => [
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: silent ? { role: 'assistant' } : { role: 'assistant', content: WORDS }, finish_reason: null }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_road_1', type: 'function', function: { name: TOOL, arguments: ARGS } }] }, finish_reason: null }] }),
  ...(twice ? [data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_road_1', type: 'function', function: { name: TOOL, arguments: ARGS } }] }, finish_reason: null }] })] : []),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: finish }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 } }),
  'data: [DONE]\n\n',
]
const responsesFrames = (terminal: 'response.completed' | 'response.incomplete', said: { phase?: 'commentary' | 'final_answer'; silent: boolean; twice: boolean }): string[] => {
  const message = { id: 'msg_road_1', type: 'message', role: 'assistant', status: 'in_progress', content: [], ...(said.phase !== undefined ? { phase: said.phase } : {}) }
  const call = { id: 'fc_road_1', type: 'function_call', call_id: 'call_road_1', name: TOOL, arguments: '' }
  const again = { ...call, id: 'fc_road_2' }
  const usage = { input_tokens: 120, output_tokens: 30, input_tokens_details: { cached_tokens: 0 } }
  const at = said.silent ? 0 : 1
  return [
    data({ type: 'response.created', response: { id: 'resp_road_1', status: 'in_progress', output: [] } }),
    ...(said.silent
      ? []
      : [
          data({ type: 'response.output_item.added', output_index: 0, item: message }),
          data({ type: 'response.output_text.delta', output_index: 0, item_id: 'msg_road_1', content_index: 0, delta: WORDS }),
          data({ type: 'response.output_text.done', output_index: 0, item_id: 'msg_road_1', content_index: 0, text: WORDS }),
          data({ type: 'response.output_item.done', output_index: 0, item: { ...message, status: 'completed', content: [{ type: 'output_text', text: WORDS, annotations: [] }] } }),
        ]),
    data({ type: 'response.output_item.added', output_index: at, item: call }),
    data({ type: 'response.function_call_arguments.delta', output_index: at, item_id: 'fc_road_1', delta: ARGS }),
    data({ type: 'response.function_call_arguments.done', output_index: at, item_id: 'fc_road_1', arguments: ARGS }),
    data({ type: 'response.output_item.done', output_index: at, item: { ...call, arguments: ARGS } }),
    ...(said.twice
      ? [
          data({ type: 'response.output_item.added', output_index: at + 1, item: again }),
          data({ type: 'response.function_call_arguments.delta', output_index: at + 1, item_id: 'fc_road_2', delta: ARGS }),
          data({ type: 'response.function_call_arguments.done', output_index: at + 1, item_id: 'fc_road_2', arguments: ARGS }),
          data({ type: 'response.output_item.done', output_index: at + 1, item: { ...again, arguments: ARGS } }),
        ]
      : []),
    data({ type: terminal, response: { id: 'resp_road_1', status: terminal === 'response.completed' ? 'completed' : 'incomplete', ...(terminal === 'response.incomplete' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}), output: [], usage } }),
  ]
}
const geminiFrames = (finishReason: string): string[] => [
  data({ candidates: [{ content: { role: 'model', parts: [{ text: WORDS }, { functionCall: { name: TOOL, args: OUTCOME } }] }, finishReason }], usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 30 } }),
]
const anthropicFrames = (model: string, stop: string, cut: boolean): string[] => {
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
    ...(cut
      ? [
          event('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_road_2', name: TOOL, input: {} } }),
          event('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: ARGS.slice(0, 24) } }),
          event('content_block_stop', { type: 'content_block_stop', index: 2 }),
        ]
      : []),
    event('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { ...usage, output_tokens: 40 } }),
    event('message_stop', { type: 'message_stop' }),
  ]
}

let wire: { chat: string; responses: 'response.completed' | 'response.incomplete'; gemini: string; phase?: 'commentary' | 'final_answer'; silent: boolean; twice: boolean; catalogue: 'listed' | 'down' } = { chat: 'tool_calls', responses: 'response.completed', gemini: 'STOP', silent: false, twice: false, catalogue: 'listed' }
const sent: Row[] = []
const FORCED_REFUSAL = 'tool_choice: a forced tool is not supported with this configuration'
let refusesForced = false
const noteSent = async (input: unknown, init?: RequestInit): Promise<void> => {
  const text = input instanceof Request ? await input.clone().text() : typeof init?.body === 'string' ? init.body : ''
  if (text.startsWith('{')) sent.push(JSON.parse(text) as Row)
}
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.startsWith('http://127.0.0.1:')) return realFetch(input as never, init)
  if (url.includes(':streamGenerateContent')) {
    await noteSent(input, init)
    return sse(geminiFrames(wire.gemini))
  }
  if (url.includes('/models')) {
    if (wire.catalogue === 'down') return Response.json({ error: { message: 'the catalogue is down' } }, { status: 503 })
    const ids = url.includes('openai.fixture') ? ['gpt-5.6-sol'] : url.includes('moonshot.fixture') ? ['kimi-k3', 'kimi-k2.6'] : url.includes('zai.fixture') ? ['glm-5.3'] : url.includes('meta.fixture') ? ['muse-fixture-1'] : ['gemini-4-argon']
    return Response.json({ data: ids.map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true })) })
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return Response.json({})
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Row) : {}
  if (url.endsWith('/responses') || url.includes('/chat/completions')) await noteSent(input, init)
  if (refusesForced && typeof body.tool_choice === 'object' && body.tool_choice !== null) return Response.json({ error: { message: FORCED_REFUSAL, type: 'invalid_request_error', code: 'invalid_request_error' } }, { status: 400 })
  if (url.endsWith('/responses')) return sse(responsesFrames(wire.responses, { silent: wire.silent, twice: wire.twice, ...(wire.phase !== undefined ? { phase: wire.phase } : {}) }))
  if (url.includes('/chat/completions')) return sse(chatFrames(String(body.model ?? 'm'), wire.chat, wire.silent, wire.twice))
  return Response.json({ error: 'unexpected fixture url' }, { status: 404 })
}) as typeof fetch

async function minted(call: AsyncGenerator<unknown>): Promise<AssistantMessage[]> {
  const rows: AssistantMessage[] = []
  for await (const item of call) if ((item as AssistantMessage).type === 'assistant') rows.push(item as AssistantMessage)
  return rows
}
const uuidsIn = (events: Array<Row & { kind: string }>): string[] => events.flatMap(event => (typeof (event.message as { uuid?: unknown } | undefined)?.uuid === 'string' ? [(event.message as { uuid: string }).uuid] : []))
async function decide(rows: AssistantMessage[], model: string, source: 'built-in' | 'dispatch' = 'built-in'): Promise<{ said: string; answer: string | undefined; asked: string[]; handedOn: string[] }> {
  const planted = await t.plantReply({ tools: [{ name: TOOL, result: 'Structured output provided successfully' }], script: [f.yields(...rows)] })
  try {
    let answer: string | undefined
    const asked: string[] = []
    const settle = settledAnswerField({ source }, model).settledAnswer
    ;(planted.run.params as Row).settledAnswer = (response: never, results: never): string | undefined => {
      asked.push(...[...(response as Message[]), ...(results as Message[])].map(row => String(row.uuid)))
      answer = settle?.(response, results)
      return answer
    }
    const ran = await t.drain(runToolCalls(planted.run as never, planted.iter as never))
    const out = await t.drain(afterTools(planted.run as never, planted.iter as never))
    return { said: t.reasonOf(out.decision), answer, asked, handedOn: [...uuidsIn(planted.events), ...uuidsIn(ran.events), ...uuidsIn(out.events)] }
  } finally {
    planted.close()
  }
}
const shape = (rows: AssistantMessage[]): string => JSON.stringify(rows.map(row => ({ blocks: (row.message.content as Array<{ type: string }>).map(block => block.type).join('+'), stop: row.message.stop_reason ?? null, error: row.isApiErrorMessage === true, cut: (row as Row).cutFinish ?? null, note: (row as Row).roadNote === true })))

const textsOf = (row: AssistantMessage): Array<{ type: string; text?: string; phase?: string }> => (row.message.content as Array<{ type: string; text?: string; phase?: string }>).filter(block => block.type === 'text')
const notesOf = (rows: AssistantMessage[]): AssistantMessage[] => rows.filter(row => row.isApiErrorMessage !== true && textsOf(row).some(block => (block.text ?? '').trim() !== '' && block.text !== WORDS))
const callsOf = (rows: AssistantMessage[]): Array<{ type: string; id?: string; name?: string }> => rows.flatMap(row => row.message.content as Array<{ type: string; id?: string; name?: string }>).filter(block => block.type === 'tool_use')
const acceptedRow = (id: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Structured output provided successfully' }] } }) as Message
const reportOf = (rows: AssistantMessage[], model: string, source: 'built-in' | 'dispatch' = 'built-in'): string =>
  finalizeCrewmateTool([user('brief'), ...rows, acceptedRow(callsOf(rows)[0]?.id ?? 'no-call')], 'a-road-report', { prompt: 'p', resolvedAgentModel: model, isBuiltInAgent: true, startTime: Date.now() - 50, agentType: 'mercury-crew', isAsync: false, structuredSpec: { mode: 'permissive', source } }).content.map(block => block.text).join('\n')

type Road = { name: string; model: string; clean: () => AsyncGenerator<unknown>; cuts: Array<{ words: string; note: boolean | 'refusal'; make: () => AsyncGenerator<unknown> }> }
const anthropic = (stop: string, cut = false): AsyncGenerator<unknown> => {
  const model = 'claude-opus-4-6'
  const call = paramsFor(model)
  ;(call.options as Row).fetchOverride = (async () => sse(anthropicFrames(model, stop, cut))) as never
  ;(call.options as Row).maxRetries = 0
  ;(call.options as Row).querySource = 'sdk'
  return anthropicCallModel(call as never) as AsyncGenerator<unknown>
}
const openai = (terminal: typeof wire.responses, twice = false): AsyncGenerator<unknown> => {
  wire = { ...wire, responses: terminal, twice }
  __resetOpenaiCatalogueForTest()
  return openaiCallModel(paramsFor('gpt-5.6-sol') as never) as AsyncGenerator<unknown>
}
const chat = (lane: 'compat' | 'zai', finish: string, twice = false): AsyncGenerator<unknown> => {
  wire = { ...wire, chat: finish, twice }
  return (lane === 'zai' ? zaiCallModel(paramsFor('glm-5.3') as never) : compatChatCallModel(moonshotLaneProfile, paramsFor('kimi-k3') as never)) as AsyncGenerator<unknown>
}
const gemini = (finish: string): AsyncGenerator<unknown> => {
  wire = { ...wire, gemini: finish }
  return geminiCallModel(paramsFor('gemini-4-argon') as never) as AsyncGenerator<unknown>
}
const ROADS: Road[] = [
  { name: 'Anthropic', model: 'claude-opus-4-6', clean: () => anthropic('tool_use'), cuts: [{ words: 'stop reason max_tokens', note: false, make: () => anthropic('max_tokens') }, { words: 'stop reason refusal', note: false, make: () => anthropic('refusal') }, { words: 'a second call cut before its arguments closed', note: 'refusal', make: () => anthropic('tool_use', true) }] },
  { name: 'OpenAI Responses', model: 'gpt-5.6-sol', clean: () => openai('response.completed'), cuts: [{ words: 'response.incomplete at max_output_tokens', note: false, make: () => openai('response.incomplete') }, { words: 'a second call under a call id already used', note: 'refusal', make: () => openai('response.completed', true) }] },
  { name: 'compat chat (Kimi lane)', model: 'kimi-k3', clean: () => chat('compat', 'tool_calls'), cuts: [{ words: 'finish_reason length', note: false, make: () => chat('compat', 'length') }, { words: 'an unmapped finish_reason', note: true, make: () => chat('compat', 'paused_for_review') }, { words: 'finish_reason content_filter', note: true, make: () => chat('compat', 'content_filter') }, { words: 'a second call under a call id already used', note: 'refusal', make: () => chat('compat', 'tool_calls', true) }] },
  { name: 'Z.AI', model: 'glm-5.3', clean: () => chat('zai', 'tool_calls'), cuts: [{ words: 'finish_reason length', note: false, make: () => chat('zai', 'length') }, { words: 'finish_reason sensitive', note: true, make: () => chat('zai', 'sensitive') }, { words: 'an unmapped finish_reason', note: true, make: () => chat('zai', 'paused_for_review') }, { words: 'a second call under a call id already used', note: 'refusal', make: () => chat('zai', 'tool_calls', true) }] },
  { name: 'Gemini', model: 'gemini-4-argon', clean: () => gemini('STOP'), cuts: [{ words: 'finishReason MAX_TOKENS', note: false, make: () => gemini('MAX_TOKENS') }, { words: 'finishReason SAFETY', note: true, make: () => gemini('SAFETY') }, { words: 'an unmapped finishReason', note: true, make: () => gemini('PAUSED_FOR_REVIEW') }, { words: 'finishReason MALFORMED_FUNCTION_CALL', note: 'refusal', make: () => gemini('MALFORMED_FUNCTION_CALL') }] },
]
const ENTRY = 'each ending in ROADS (this file) says whether its lane mints a note about it: a lane that stops minting one, or starts, changes that entry in the same commit, and a minted note carries roadNote'
const REFUSED = 'a note about a refused call is the road\'s text on every road: the lane sets roadNote on the row where it sets refusedToolCalls (src/models/roads/anthropic/streamCore.ts at content_block_stop, src/models/roads/openaicompat/chat-call-model/attempt.ts, src/models/roads/zai/zaiCallModel.ts; emitNoteBlock in src/models/roads/openai/call-model/attemptBlocks.ts marks the OpenAI lane\'s)'

for (const road of ROADS) {
  console.log(`\n── ${road.name} ──`)
  const rows = await minted(road.clean())
  const calls = callsOf(rows)
  check('the lane minted the words and one whole StructuredOutput call from its own wire', calls.length === 1 && calls[0]!.name === TOOL && JSON.stringify(rows).includes(WORDS) && rows.every(row => row.isApiErrorMessage !== true), shape(rows))
  const settled = await decide(rows, road.model)
  check('the rows the settle is asked about are the rows the loop handed on, uuid for uuid, so a row the runner already holds is never counted twice', settled.asked.length >= 2 && new Set(settled.asked).size === settled.asked.length && settled.asked.every(uuid => settled.handedOn.includes(uuid)), `asked about ${JSON.stringify(settled.asked)}; handed on ${JSON.stringify(settled.handedOn)} — rowsWith in settledAnswerField (src/tools/crewmate/structuredResult.ts) joins the runner's rows and the loop's by uuid: the loop must hand on the very rows it holds (modelReply and runToolCalls in src/engine/loop/turn), and a lane must not mint a second copy`)
  check('a clean response settles the run on the call, with the words as the answer', settled.said === 'end completed' && settled.answer === WORDS, `${settled.said} · answer ${JSON.stringify(settled.answer)} · ${shape(rows)}`)
  for (const cut of road.cuts) {
    const cutRows = await minted(cut.make())
    const whole = cutRows.flatMap(row => row.message.content as Array<{ type: string; name?: string }>).some(block => block.type === 'tool_use' && block.name === TOOL)
    const went = await decide(cutRows, road.model)
    check(`${cut.words} after a whole call does not settle: the run goes on to another request`, whole && went.said === 'hand_over next_turn' && went.answer === undefined, `${whole ? '' : 'the lane dropped the call · '}${went.said} · answer ${JSON.stringify(went.answer)} · ${shape(cutRows)}`)
    const notes = notesOf(cutRows)
    if (cut.note === 'refusal') {
      check(`the lane says a call was refused at ${cut.words} on a row that names the refused call, and mints no other text`, notes.length === 1 && Array.isArray((notes[0] as Row).refusedToolCalls) && ((notes[0] as Row).refusedToolCalls as unknown[]).length === 1, `${notes.length} note row(s), ${notes.filter(row => Array.isArray((row as Row).refusedToolCalls)).length} naming a refused call · ${shape(cutRows)} — the refused call beside the whole one is what keeps the run from settling (standsClean in src/engine/loop/turn/afterTools.ts tests the response's refused calls)`)
      check('and that note is marked as the road\'s, not the helper\'s words', notes.length === 1 && (notes[0] as Row).roadNote === true, `${notes.filter(row => (row as Row).roadNote === true).length} of ${notes.length} note row(s) marked · ${shape(cutRows)} — ${REFUSED}`)
    }
    else if (cut.note) check(`the lane mints a note about ${cut.words}, and every text it minted is marked as the road's, not the helper's words`, notes.length > 0 && notes.every(row => (row as Row).roadNote === true), `${notes.length} note row(s), ${notes.filter(row => (row as Row).roadNote === true).length} marked · ${shape(cutRows)} — ${ENTRY}`)
    else check(`the lane mints no text of its own about ${cut.words}`, notes.length === 0, `${notes.length} note row(s): ${JSON.stringify(notes.map(row => textsOf(row).map(block => (block.text ?? '').slice(0, 80))))} · ${shape(cutRows)} — ${ENTRY}`)
  }
}
wire = { ...wire, twice: false }

const ANSWER = 'fix: the one answer is defined once, yieldAnswerOf in src/tools/crewmate/structuredResult.ts (own words beside the call; with only commentary beside it, that text followed by a built-in outcome\'s summary; with no text, the summary), and settledAnswerField, finalizeCrewmateTool (src/tools/crewmate/crewmateLifecycle.ts) and the transcript reader read it'
console.log('\n── a report the provider labels commentary arrives whole ──')
{
  wire = { ...wire, responses: 'response.completed', phase: 'commentary', silent: false }
  __resetOpenaiCatalogueForTest()
  const rows = await minted(openaiCallModel(paramsFor('gpt-5.6-sol') as never) as AsyncGenerator<unknown>)
  check('the OpenAI lane carries the message item\'s commentary label onto the text it minted, beside one whole call', callsOf(rows).length === 1 && rows.some(row => textsOf(row).some(block => block.text === WORDS && block.phase === 'commentary')), JSON.stringify(rows.map(row => row.message.content)).slice(0, 400))
  const builtIn = await decide(rows, 'gpt-5.6-sol')
  check('a built-in helper whose report arrives as commentary settles with that text followed by its summary', builtIn.said === 'end completed' && builtIn.answer === `${WORDS}\n${OUTCOME.summary}`, `${builtIn.said} · answer ${JSON.stringify(builtIn.answer)} — ${ANSWER}`)
  const report = reportOf(rows, 'gpt-5.6-sol')
  check('and the caller is handed the same answer: nothing the helper wrote is dropped', report === `${WORDS}\n${OUTCOME.summary}`, `${JSON.stringify(report)} — ${ANSWER}`)
  const explicit = await decide(rows, 'gpt-5.6-sol', 'dispatch')
  check('an explicit-schema helper with commentary alone beside its call is not settled: its closing request is made', explicit.said === 'hand_over next_turn' && explicit.answer === undefined, `${explicit.said} · answer ${JSON.stringify(explicit.answer)}`)
  wire = { ...wire, phase: 'final_answer' }
  __resetOpenaiCatalogueForTest()
  const finalRows = await minted(openaiCallModel(paramsFor('gpt-5.6-sol') as never) as AsyncGenerator<unknown>)
  const final = await decide(finalRows, 'gpt-5.6-sol', 'dispatch')
  check('text the provider labels the final answer settles an explicit-schema helper on those words', final.said === 'end completed' && final.answer === WORDS, `${final.said} · answer ${JSON.stringify(final.answer)}`)
  delete wire.phase
}

const NOTED = 'fix: a lane marks every text it mints itself with roadNote (message.roadNote = true in src/models/roads/openai/call-model/attemptBlocks.ts emitNoteBlock and src/models/roads/openaicompat/chat-call-model/attemptBlocks.ts emitLeadingNotes), and yieldOf in src/tools/crewmate/structuredResult.ts passes over marked rows'
console.log('\n── a note a lane mints beside a silent call is not the helper\'s words ──')
{
  const LEADING = '[moonshot] the model list is unavailable, so the dated pins decide what this model accepts.'
  wire = { ...wire, chat: 'tool_calls', silent: true }
  const compat = await minted(compatChatCallModel({ ...moonshotLaneProfile, leadingNotes: [LEADING] }, paramsFor('kimi-k3') as never) as AsyncGenerator<unknown>)
  check('the compat lane minted its leading note beside one whole call and no words of the helper', callsOf(compat).length === 1 && compat.some(row => textsOf(row).some(block => block.text === LEADING)) && !JSON.stringify(compat).includes(WORDS), shape(compat))
  const compatExplicit = await decide(compat, 'kimi-k3', 'dispatch')
  check('the compat lane\'s leading note does not settle an explicit-schema helper: its closing request is made', compatExplicit.said === 'hand_over next_turn' && compatExplicit.answer === undefined, `${compatExplicit.said} · answer ${JSON.stringify(compatExplicit.answer)} · ${shape(compat)} — ${NOTED}`)
  const compatBuiltIn = await decide(compat, 'kimi-k3')
  check('and a built-in helper beside it settles on its summary alone, which is also what the caller is handed', compatBuiltIn.answer === OUTCOME.summary && reportOf(compat, 'kimi-k3') === OUTCOME.summary, `answer ${JSON.stringify(compatBuiltIn.answer)} · report ${JSON.stringify(reportOf(compat, 'kimi-k3'))} — ${NOTED}`)
  const hooksOf = (source: 'built-in' | 'dispatch'): string => (typeof answerOf === 'function' ? answerOf([user('brief'), ...compat, acceptedRow(callsOf(compat)[0]?.id ?? 'no-call')], { source }, 'kimi-k3') : 'answerOf is not exported')
  check('the end hooks never take that note for the helper\'s answer: none under a caller\'s schema, the summary under the built-in outcome', compat.filter(row => (row as Row).roadNote === true).length > 0 && hooksOf('dispatch') === '' && hooksOf('built-in') === OUTCOME.summary, `${JSON.stringify([hooksOf('dispatch'), hooksOf('built-in')])} — answerOf in src/tools/crewmate/structuredResult.ts says the answer turn.answer, turn.end and crewmate.end carry: the report the caller is handed with the rows a road marked left out`)

  wire = { ...wire, responses: 'response.completed', silent: true, catalogue: 'down' }
  __resetOpenaiCatalogueForTest()
  const open = await minted(openaiCallModel(paramsFor('gpt-5.6-sol') as never) as AsyncGenerator<unknown>)
  check('the OpenAI lane minted a note of its own beside one whole call and no words of the helper', callsOf(open).length === 1 && notesOf(open).length > 0 && !JSON.stringify(open).includes(WORDS), `${shape(open)} · ${JSON.stringify(open.map(row => textsOf(row).map(block => block.text))).slice(0, 300)}`)
  const openExplicit = await decide(open, 'gpt-5.6-sol', 'dispatch')
  check('the OpenAI lane\'s note does not settle an explicit-schema helper: its closing request is made', openExplicit.said === 'hand_over next_turn' && openExplicit.answer === undefined, `${openExplicit.said} · answer ${JSON.stringify(openExplicit.answer)} · ${shape(open)} — ${NOTED}`)
  const openBuiltIn = await decide(open, 'gpt-5.6-sol')
  check('and a built-in helper beside it settles on its summary alone', openBuiltIn.answer === OUTCOME.summary && reportOf(open, 'gpt-5.6-sol') === OUTCOME.summary, `answer ${JSON.stringify(openBuiltIn.answer)} · report ${JSON.stringify(reportOf(open, 'gpt-5.6-sol'))} — ${NOTED}`)
  wire = { ...wire, silent: false, catalogue: 'listed' }
  __resetOpenaiCatalogueForTest()
}

console.log('\n── the last repair turn on every road: forced where the provider can, asked plainly where it cannot, and the result file says which ──')
{
  const LAST = 'fix: followUpRowOf (src/tools/crewmate/run/repair.ts) arms the forced choice on the last repair turn alone, callModelOf (src/tools/crewmate/run/watch.ts) asks the road for it once, each lane settles the ask through settleToolChoice and its row of ROAD_TOOL_RULES (src/models/roads/toolRules.ts: anthropic/stream-core/wireParams.ts, openai/call-model/prepareTurn.ts, openaicompat/chat-call-model/prepare.ts, zai/zaiCallModel.ts) and reports the verdict, a lane that cannot force sends the tool choice its plain turns send (the auto shape each lane hands settleToolChoice), and publishCrewmateResult writes the verdict as repair.finalTurn beside the road'
  type Forcing = { name: string; route: string; model: string; thinking?: boolean; lane: (call: never) => AsyncGenerator<unknown>; options?: () => Row; choiceOf?: (body: Row) => unknown; forces: { wire: unknown } | { why: RegExp } }
  const anthropicOptions = (model: string) => (): Row => ({ fetchOverride: (async (input: unknown, init?: RequestInit) => { await noteSent(input, init); return sse(anthropicFrames(model, 'tool_use')) }) as never, maxRetries: 0, querySource: 'sdk' })
  const FORCINGS: Forcing[] = [
    { name: 'Anthropic, a model that takes a forced choice', route: 'anthropic', model: 'claude-opus-4-6', lane: call => anthropicCallModel(call) as AsyncGenerator<unknown>, options: anthropicOptions('claude-opus-4-6'), forces: { wire: { type: 'tool', name: TOOL } } },
    { name: 'Anthropic, a model that rejects one', route: 'anthropic', model: 'claude-fable-5-1', lane: call => anthropicCallModel(call) as AsyncGenerator<unknown>, options: anthropicOptions('claude-fable-5-1'), forces: { why: /the model rejects a forced tool choice/ } },
    { name: 'OpenAI Responses', route: 'openai', model: 'gpt-5.6-sol', lane: call => openaiCallModel(call) as AsyncGenerator<unknown>, forces: { wire: { type: 'function', name: TOOL } } },
    { name: 'compat chat (Kimi lane), a model with its thinking off', route: 'moonshot', model: 'kimi-k2.6', lane: call => compatChatCallModel(moonshotLaneProfile, call) as AsyncGenerator<unknown>, forces: { wire: { type: 'function', function: { name: TOOL } } } },
    { name: 'compat chat (Kimi lane), the same model thinking', route: 'moonshot', model: 'kimi-k2.6', thinking: true, lane: call => compatChatCallModel(moonshotLaneProfile, call) as AsyncGenerator<unknown>, forces: { why: /Kimi rejects a named tool choice while the model is thinking/ } },
    { name: 'compat chat (Kimi lane), a model that always thinks', route: 'moonshot', model: 'kimi-k3', lane: call => compatChatCallModel(moonshotLaneProfile, call) as AsyncGenerator<unknown>, forces: { why: /Kimi rejects a named tool choice while the model is thinking/ } },
    { name: 'Z.AI', route: 'zai', model: 'glm-5.3', lane: call => zaiCallModel(call) as AsyncGenerator<unknown>, forces: { why: /Z\.AI accepts only tool_choice auto/ } },
    { name: 'Gemini', route: 'gemini', model: 'gemini-4-argon', lane: call => geminiCallModel(call) as AsyncGenerator<unknown>, choiceOf: body => (body.toolConfig as { functionCallingConfig?: unknown } | undefined)?.functionCallingConfig, forces: { wire: { mode: 'ANY', allowedFunctionNames: [TOOL] } } },
  ]
  const prose = (text: string): Message => {
    const message = createAssistantMessage({ content: [{ type: 'text', text, citations: null }] as never }) as Message
    Object.assign((message as { message: Record<string, unknown> }).message, { stop_reason: 'end_turn' })
    return message
  }
  const contract = { schema: CREWMATE_OUTCOME_SCHEMA as Record<string, unknown>, mode: 'strict' as const, source: 'dispatch' as const }
  for (const [at, road] of FORCINGS.entries()) {
    wire = { chat: 'tool_calls', responses: 'response.completed', gemini: 'STOP', silent: false, catalogue: 'listed' }
    __resetOpenaiCatalogueForTest()
    const agentId = asAgentId(`aforce00${at}`)
    const run = unarmedCrewmateRun()
    const repair: { turns: number; finalTurn?: { forced: boolean; why?: string } } = { turns: 0 }
    const rows: Message[] = [user('brief'), prose('FIRST-REPLY-WITH-NO-CALL')]
    const followUp = (): Message | null => followUpRowOf({ agentId, lastAssistant: rows.at(-1), retriedRefusals: new Set(), model: road.model, contract, runRows: rows, swarm: false, run, repair: repair as never })
    const first = followUp()
    const armedEarly = run.forcedTool !== null
    if (first !== null) rows.push(first, prose('SECOND-REPLY-WITH-NO-CALL'))
    const second = followUp()
    const armedLast = run.forcedTool !== null
    if (second !== null) rows.push(second)
    const callOf = (): Row => {
      const call = paramsFor(road.model)
      Object.assign(call.options as Row, road.options?.() ?? {})
      return { ...call, messages: rows, ...(road.thinking === true ? { thinkingConfig: { type: 'adaptive' } } : {}) }
    }
    const choiceOf = road.choiceOf ?? ((body: Row): unknown => body.tool_choice)
    sent.length = 0
    await minted(road.lane(callOf() as never))
    const plain = sent.at(-1)
    sent.length = 0
    const answered = await minted(callModelOf(run, { deps: { ...productionDeps(), callModel: road.lane as never }, agentId })(callOf() as never) as AsyncGenerator<unknown>)
    const last = sent.at(-1)
    const toolsOf = (body: Row | undefined): string => JSON.stringify(body?.tools ?? null)
    console.log(`  ${road.name}: the last repair turn carried ${JSON.stringify(last === undefined ? null : choiceOf(last)) ?? 'no tool choice'}, a plain turn ${JSON.stringify(plain === undefined ? null : choiceOf(plain)) ?? 'no tool choice'}`)
    check(`${road.name}: the forced choice is armed by the second repair turn, never the first`, first !== null && !armedEarly && second !== null && armedLast && repair.turns === 2, `first repair row ${first === null ? 'not owed' : 'owed'}, armed after it: ${armedEarly}; second ${second === null ? 'not owed' : 'owed'}, armed after it: ${armedLast}; turns ${repair.turns}; still armed after the request: ${run.forcedTool !== null} — ${LAST}`)
    if ('wire' in road.forces) check(`${road.name}: the last repair turn names ${TOOL} in the provider's own shape`, last !== undefined && JSON.stringify(choiceOf(last)) === JSON.stringify(road.forces.wire) && JSON.stringify(choiceOf(last)) !== JSON.stringify(plain === undefined ? null : choiceOf(plain)), `the request carried ${JSON.stringify(last === undefined ? null : choiceOf(last))}; expected ${JSON.stringify(road.forces.wire)} — ${LAST}`)
    else check(`${road.name}: the last repair turn asks plainly, as every other turn does`, last !== undefined && plain !== undefined && JSON.stringify(choiceOf(last)) === JSON.stringify(choiceOf(plain)), `the request carried ${JSON.stringify(last === undefined ? null : choiceOf(last))}; a plain turn carries ${JSON.stringify(plain === undefined ? null : choiceOf(plain))} — ${LAST}`)
    check(`${road.name}: the tools are the same bytes on that turn as on a plain one`, last !== undefined && plain !== undefined && toolsOf(last) !== 'null' && toolsOf(last) === toolsOf(plain), `forced ${toolsOf(last).length} bytes, plain ${toolsOf(plain).length} bytes — the forced choice may change the tool choice field and nothing in the tool roster`)
    rows.push(...answered, acceptedRow(callsOf(answered)[0]?.id ?? 'no-call'))
    await publishCrewmateResult({ agentId, agentType: 'mercury-crew', model: road.model, contract, runRows: rows, repair: repair as never, ended: 'completed', permission: getEmptyToolPermissionContext(), strictTool: undefined, engineOf: () => road.model })
    const file = (await readCrewmateResultFile(agentId)) as { status?: string; road?: { route?: string }; repair?: { turns?: number; finalTurn?: { forced?: boolean; why?: string } } } | null
    const said = file?.repair?.finalTurn
    check(`${road.name}: the result file says ${'wire' in road.forces ? 'the last repair turn was forced' : 'the road could not force it, and why'}`, file?.status === 'repaired' && file.road?.route === road.route && file.repair?.turns === 2 && ('wire' in road.forces ? said?.forced === true && said.why === undefined : said?.forced === false && road.forces.why.test(String(said.why))), `file: ${JSON.stringify(file === null ? null : { status: file.status, road: file.road, repair: file.repair })} — ${LAST}`)
  }
}

console.log('\n── a helper never fails because Mercury forced the choice ──')
{
  const NET = 'fix: callModelOf (src/tools/crewmate/run/watch.ts) sends a forced request once more with no tool choice when the provider refuses it before any content (a 4xx other than 401 and 429), repair.finalTurn then says forced: false with the provider\'s words, and the refusal is remembered for that route and model in src/models/roads/toolRules.ts, where settleToolChoice reads it'
  type Refusing = { name: string; model: string; lane: (call: never) => AsyncGenerator<unknown>; options?: () => Row }
  const refusingAnthropic = (model: string) => (): Row => ({
    fetchOverride: (async (input: unknown, init?: RequestInit) => {
      await noteSent(input, init)
      const choice = (sent.at(-1) as { tool_choice?: { type?: string } } | undefined)?.tool_choice
      if (refusesForced && choice?.type === 'tool') return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: FORCED_REFUSAL } }), { status: 400, headers: { 'content-type': 'application/json', 'request-id': 'req_forced_refused' } })
      return sse(anthropicFrames(model, 'tool_use'))
    }) as never,
    maxRetries: 0,
    querySource: 'sdk',
  })
  const REFUSING: Refusing[] = [
    { name: 'Anthropic', model: 'claude-opus-4-6', lane: call => anthropicCallModel(call) as AsyncGenerator<unknown>, options: refusingAnthropic('claude-opus-4-6') },
    { name: 'OpenAI Responses', model: 'gpt-5.6-sol', lane: call => openaiCallModel(call) as AsyncGenerator<unknown> },
    { name: 'compat chat (Kimi lane)', model: 'kimi-k2.6', lane: call => compatChatCallModel(moonshotLaneProfile, call) as AsyncGenerator<unknown> },
  ]
  const proseRow = (text: string): Message => {
    const message = createAssistantMessage({ content: [{ type: 'text', text, citations: null }] as never }) as Message
    Object.assign((message as { message: Record<string, unknown> }).message, { stop_reason: 'end_turn' })
    return message
  }
  const strictContract = { schema: CREWMATE_OUTCOME_SCHEMA as Record<string, unknown>, mode: 'strict' as const, source: 'dispatch' as const }
  const forcedIn = (body: Row | undefined): boolean => typeof body?.tool_choice === 'object' && body.tool_choice !== null
  const lastTurn = async (road: Refusing, id: string, more: { requests?: number; stopping?: AbortController; tails?: Message[][]; closing?: number } = {}): Promise<{ answered: AssistantMessage[]; bodies: Row[]; finalTurn: { forced?: boolean; why?: string } | undefined; threw: number; armed: boolean }> => {
    wire = { chat: 'tool_calls', responses: 'response.completed', gemini: 'STOP', silent: false, catalogue: 'listed' }
    __resetOpenaiCatalogueForTest()
    const run = unarmedCrewmateRun()
    const repair: { turns: number; finalTurn?: { forced: boolean; why?: string } } = { turns: 0 }
    const rows: Message[] = [user('brief'), proseRow('FIRST-REPLY-WITH-NO-CALL')]
    const followUp = (): Message | null => followUpRowOf({ agentId: asAgentId(id), lastAssistant: rows.at(-1), retriedRefusals: new Set(), model: road.model, contract: strictContract, runRows: rows, swarm: false, run, repair: repair as never })
    const first = followUp()
    if (first !== null) rows.push(first, proseRow('SECOND-REPLY-WITH-NO-CALL'))
    const second = followUp()
    if (second !== null) rows.push(second)
    const call = paramsFor(road.model)
    Object.assign(call.options as Row, road.options?.() ?? {})
    sent.length = 0
    const ask = callModelOf(run, { deps: { ...productionDeps(), callModel: road.lane as never }, agentId: asAgentId(id) })
    const answered: AssistantMessage[] = []
    let threw = 0
    for (let n = 0; n < (more.requests ?? 1); n++) {
      try {
        answered.push(...(await minted(ask({ ...call, ...(n === more.closing ? { options: { ...(call.options as Row), toolChoice: { type: 'none' } } } : {}), messages: [...rows, ...(more.tails?.[n] ?? [])], ...(more.stopping !== undefined ? { signal: more.stopping.signal } : {}) } as never) as AsyncGenerator<unknown>)))
      } catch {
        threw++
      }
    }
    return { answered, bodies: [...sent], finalTurn: repair.finalTurn, threw, armed: run.forcedTool !== null }
  }
  for (const [at, road] of REFUSING.entries()) {
    refusesForced = true
    const refused = await lastTurn(road, `arefuse0${at}`)
    const served = refused.answered.filter(row => (row as Row).isApiErrorMessage !== true)
    check(`${road.name}: a forced last turn the provider answers 400 is sent once more with no tool choice, and the helper gets its answer, not the error`, refused.bodies.length === 2 && forcedIn(refused.bodies[0]) && !forcedIn(refused.bodies[1]) && JSON.stringify(refused.bodies[0]!.tools) === JSON.stringify(refused.bodies[1]!.tools) && served.length === refused.answered.length && callsOf(served).length === 1, `${refused.bodies.length} request(s), tool choice ${refused.bodies.map(body => JSON.stringify(body.tool_choice) ?? 'none').join(' then ')}; rows: ${shape(refused.answered)} — ${NET}`)
    check(`${road.name}: the result's repair.finalTurn says it was not forced, in the provider's words`, refused.finalTurn?.forced === false && String(refused.finalTurn.why).includes(FORCED_REFUSAL), `${JSON.stringify(refused.finalTurn)} — ${NET}`)
    const next = await lastTurn(road, `anext000${at}`)
    check(`${road.name}: the next helper on that model is not forced, and its file would say why`, next.bodies.length === 1 && !forcedIn(next.bodies[0]) && next.finalTurn?.forced === false && /in this run of Mercury/.test(String(next.finalTurn.why)) && callsOf(next.answered).length === 1, `${next.bodies.length} request(s), tool choice ${next.bodies.map(body => JSON.stringify(body.tool_choice) ?? 'none').join(' then ')}; finalTurn ${JSON.stringify(next.finalTurn)} — ${NET}`)
    refusesForced = false
  }
  const elsewhere = await lastTurn({ name: 'Anthropic, another model', model: 'claude-opus-4-8', lane: call => anthropicCallModel(call) as AsyncGenerator<unknown>, options: refusingAnthropic('claude-opus-4-8') }, 'aother001')
  check('the refusal is that model\'s alone: another model on the road is still forced', elsewhere.bodies.length === 1 && forcedIn(elsewhere.bodies[0]) && elsewhere.finalTurn?.forced === true, `${elsewhere.bodies.length} request(s), tool choice ${elsewhere.bodies.map(body => JSON.stringify(body.tool_choice) ?? 'none').join(' then ')}; finalTurn ${JSON.stringify(elsewhere.finalTurn)} — ${NET}`)

  const TRUE_REASON = 'fix: callModelOf (src/tools/crewmate/run/watch.ts) writes why a last turn was not forced when the outcome of the request sent again is known (answered: the named choice was what the provider refused; refused again: both refusals and no cause; stopped before an answer: said so), and a forced request the provider refuses for size keeps its choice for the request the engine sends after the fold'
  const OTHER = 'claude-opus-4-8'
  const otherLane = (call: never): AsyncGenerator<unknown> => anthropicCallModel(call) as AsyncGenerator<unknown>
  const refusal = (words: string, id: string): Response => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: words } }), { status: 400, headers: { 'content-type': 'application/json', 'request-id': id } })
  const answering = (answer: (nth: number) => Response | Promise<Response>) => {
    let nth = 0
    return (): Row => ({
      fetchOverride: (async (input: unknown, init?: RequestInit) => {
        await noteSent(input, init)
        return answer(nth++)
      }) as never,
      maxRetries: 0,
      querySource: 'sdk',
    })
  }
  const choices = (bodies: Row[]): string => bodies.map(body => JSON.stringify(body.tool_choice) ?? 'none').join(' then ')
  const UNRELATED = 'messages.3: a fault in the request that has nothing to do with the tool choice'
  const both = await lastTurn({ name: 'Anthropic, refused both ways', model: OTHER, lane: otherLane, options: answering(() => refusal(UNRELATED, 'req_refused_both')) }, 'aboth0001')
  const bothWhy = String(both.finalTurn?.why ?? '')
  check('a last turn refused with the named choice and again without it: the file says both, and does not say the choice was what the provider refused', both.bodies.length === 2 && forcedIn(both.bodies[0]) && !forcedIn(both.bodies[1]) && both.finalTurn?.forced === false && bothWhy.split(UNRELATED).length === 3 && !bothWhy.includes('refused the named tool choice'), `${both.bodies.length} request(s), tool choice ${choices(both.bodies)}; finalTurn ${JSON.stringify(both.finalTurn)} — ${TRUE_REASON}`)
  const afterBoth = await lastTurn({ name: 'Anthropic, after a refusal that was not the choice\'s', model: OTHER, lane: otherLane, options: answering(() => sse(anthropicFrames(OTHER, 'tool_use', false))) }, 'aboth0002')
  check('and the next helper on that model is still forced: a refusal that stands without the choice is not remembered as the choice\'s', afterBoth.bodies.length === 1 && forcedIn(afterBoth.bodies[0]) && afterBoth.finalTurn?.forced === true, `${afterBoth.bodies.length} request(s), tool choice ${choices(afterBoth.bodies)}; finalTurn ${JSON.stringify(afterBoth.finalTurn)} — ${TRUE_REASON}`)
  const stopping = new AbortController()
  const stopped = await lastTurn({ name: 'Anthropic, stopped while the request sent again waits', model: OTHER, lane: otherLane, options: answering(nth => {
    if (nth === 0) return refusal(FORCED_REFUSAL, 'req_refused_then_stopped')
    stopping.abort()
    return new Promise<Response>((_resolve, reject) => setTimeout(() => reject(new DOMException('The operation was aborted.', 'AbortError')), 20))
  }) }, 'astop0001', { stopping })
  const stoppedWhy = String(stopped.finalTurn?.why ?? '')
  check('a helper stopped while the request sent again waits: the file says the choice was refused and that request was not answered', stopped.bodies.length === 2 && stopped.finalTurn?.forced === false && stoppedWhy.includes(FORCED_REFUSAL) && /was not answered/.test(stoppedWhy), `${stopped.bodies.length} request(s), tool choice ${choices(stopped.bodies)}, ${stopped.threw} thrown; finalTurn ${JSON.stringify(stopped.finalTurn)} — ${TRUE_REASON}`)
  const yieldCall = (id: string): Message => createAssistantMessage({ content: [{ type: 'tool_use', id, name: TOOL, input: { outcome: 'done', summary: 'THE-SUMMARY', findings: [], unresolved: [], checks: [], recommendedNextAction: '' } }] as never }) as Message
  const refusedRow = (id: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: '<tool_use_error>Output does not match the required schema: /outcome: must be equal to one of the allowed values</tool_use_error>' }] } }) as Message
  const tooLong = await lastTurn({ name: 'Anthropic, too long once', model: OTHER, lane: otherLane, options: answering(nth => (nth === 0 ? refusal('prompt is too long: 250000 tokens > 200000 maximum', 'req_too_long') : sse(anthropicFrames(OTHER, 'tool_use', false)))) }, 'along0001', { requests: 3, tails: [[], [], [yieldCall('y-long'), acceptedRow('y-long')]] })
  const readAsOverflow = tooLong.answered.some(row => (row as Row).overflowSignal !== undefined)
  check('a forced last turn the provider refuses for size: the request the engine sends after the fold names the tool again, the request after its call is accepted does not, and the file says the turn was forced', readAsOverflow && tooLong.bodies.length === 3 && forcedIn(tooLong.bodies[0]) && forcedIn(tooLong.bodies[1]) && !forcedIn(tooLong.bodies[2]) && !tooLong.armed && tooLong.finalTurn?.forced === true, `the refusal was read as an overflow: ${readAsOverflow}; ${tooLong.bodies.length} request(s), tool choice ${choices(tooLong.bodies)}; finalTurn ${JSON.stringify(tooLong.finalTurn)} — ${TRUE_REASON}`)
  const EVERY_ASK = 'fix: in the last repair turn every request that asks for the call names the tool, from the ask until an outcome call is accepted or something new sends the helper on: callModelOf (src/tools/crewmate/run/watch.ts) keeps run.forcedTool armed across the turn\'s requests and asks yieldAskStands (src/tools/crewmate/structuredResult.ts) about the rows each request carries; each request\'s verdict is written to repair.finalTurn, so the file never says forced of a request that named no tool'
  const toolFrames = (): Response => sse(anthropicFrames(OTHER, 'tool_use', false))
  const emptyReply = (): Response => sse([{ type: 'message_start', message: { id: 'msg_empty', type: 'message', role: 'assistant', model: OTHER, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } }, { type: 'message_stop' }].map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`))
  const nudge = (words: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), isMeta: true, message: { role: 'user', content: words } }) as Message
  const faulted = (): Message => Object.assign(createAssistantMessage({ content: [{ type: 'text', text: 'API Error: Anthropic stream fault after partial content (read-failed) — terminated', citations: null }] as never }) as Message, { isApiErrorMessage: true })
  const afterFault = await lastTurn({ name: 'Anthropic, cut by a stream fault', model: OTHER, lane: otherLane, options: answering(() => toolFrames()) }, 'afault001', { requests: 2, tails: [[], [faulted(), nudge('Your last response was cut off by a stream fault. Continue from where you stopped.')]] })
  check('a forced last turn cut by a stream fault: the request that follows names the tool again, and the file says the turn was forced', afterFault.bodies.length === 2 && forcedIn(afterFault.bodies[0]) && forcedIn(afterFault.bodies[1]) && afterFault.finalTurn?.forced === true, `${afterFault.bodies.length} request(s), tool choice ${choices(afterFault.bodies)}; finalTurn ${JSON.stringify(afterFault.finalTurn)} — ${EVERY_ASK}`)
  const afterEmpty = await lastTurn({ name: 'Anthropic, an empty reply', model: OTHER, lane: otherLane, options: answering(nth => (nth === 0 ? emptyReply() : toolFrames())) }, 'aempty001', { requests: 2, tails: [[], [nudge('Your last response was empty. Give your answer now.')]] })
  check('an empty reply inside a forced last turn: the request that follows names the tool again', afterEmpty.bodies.length === 2 && forcedIn(afterEmpty.bodies[0]) && forcedIn(afterEmpty.bodies[1]) && afterEmpty.finalTurn?.forced === true, `${afterEmpty.bodies.length} request(s), tool choice ${choices(afterEmpty.bodies)}; the first request was answered with ${JSON.stringify(afterEmpty.answered.slice(0, 1).map(row => row.message.content))}; finalTurn ${JSON.stringify(afterEmpty.finalTurn)} — ${EVERY_ASK}`)
  const afterRefusedCall = await lastTurn({ name: 'Anthropic, a call the schema refused', model: OTHER, lane: otherLane, options: answering(() => toolFrames()) }, 'arefcall1', { requests: 2, tails: [[], [yieldCall('y-bad'), refusedRow('y-bad')]] })
  check('a forced call the schema refused: the request that follows names the tool again', afterRefusedCall.bodies.length === 2 && forcedIn(afterRefusedCall.bodies[0]) && forcedIn(afterRefusedCall.bodies[1]) && afterRefusedCall.armed, `${afterRefusedCall.bodies.length} request(s), tool choice ${choices(afterRefusedCall.bodies)}; still armed: ${afterRefusedCall.armed} — ${EVERY_ASK}`)
  const queued = { type: 'attachment', uuid: randomUUID(), timestamp: new Date().toISOString(), attachment: { type: 'queued_command', prompt: 'a board post names this seat' } } as unknown as Message
  const sentOn = await lastTurn({ name: 'Anthropic, sent on by a message', model: OTHER, lane: otherLane, options: answering(() => toolFrames()) }, 'asenton01', { requests: 2, tails: [[], [yieldCall('y-bad2'), refusedRow('y-bad2'), queued]] })
  check('a message that sends the helper on ends the forced turn: the request that follows names no tool', sentOn.bodies.length === 2 && forcedIn(sentOn.bodies[0]) && !forcedIn(sentOn.bodies[1]) && !sentOn.armed, `${sentOn.bodies.length} request(s), tool choice ${choices(sentOn.bodies)}; still armed: ${sentOn.armed} — ${EVERY_ASK}`)
  const laterRefused = await lastTurn({ name: 'Anthropic, the later request refused for the choice', model: 'claude-sonnet-4-5', lane: call => anthropicCallModel(call) as AsyncGenerator<unknown>, options: answering(nth => (nth === 1 ? refusal(FORCED_REFUSAL, 'req_later_refused') : sse(anthropicFrames('claude-sonnet-4-5', 'tool_use', false)))) }, 'alater001', { requests: 2, tails: [[], [yieldCall('y-bad3'), refusedRow('y-bad3')]] })
  check('where the later request cannot carry the choice the file says that request was not forced, with the provider\'s words', laterRefused.bodies.length === 3 && forcedIn(laterRefused.bodies[0]) && forcedIn(laterRefused.bodies[1]) && !forcedIn(laterRefused.bodies[2]) && laterRefused.finalTurn?.forced === false && String(laterRefused.finalTurn.why ?? '').includes(FORCED_REFUSAL), `${laterRefused.bodies.length} request(s), tool choice ${choices(laterRefused.bodies)}; finalTurn ${JSON.stringify(laterRefused.finalTurn)} — ${EVERY_ASK}`)

  const atLimit = await lastTurn({ name: 'Anthropic, the turn limit inside the forced turn', model: OTHER, lane: otherLane, options: answering(() => toolFrames()) }, 'alimit001', { requests: 2, closing: 1, tails: [[], [yieldCall('y-bad4'), refusedRow('y-bad4')]] })
  const choiceIn = (body: Row | undefined): unknown => (body?.tool_choice as { type?: unknown } | undefined)?.type
  check('a closing request at the turn limit goes out as the loop sent it, and the file says that request was not forced, with the reason', atLimit.bodies.length === 2 && choiceIn(atLimit.bodies[0]) === 'tool' && choiceIn(atLimit.bodies[1]) !== 'tool' && atLimit.finalTurn?.forced === false && /turn limit/.test(String(atLimit.finalTurn.why ?? '')), `${atLimit.bodies.length} request(s), tool choice ${choices(atLimit.bodies)}; finalTurn ${JSON.stringify(atLimit.finalTurn)} — fix: where the ask still stands and the loop sent the request with a tool choice of its own (the closing request at the turn limit, which carries none), callModelOf (src/tools/crewmate/run/watch.ts) leaves the request as it is and writes forced: false with that reason through the arm's settled, so the file never reads forced: true for a turn whose last request named no tool`)
  const wrongCall = (at: number): Message => createAssistantMessage({ content: [{ type: 'tool_use', id: `y-wrong-${at}`, name: TOOL, input: { wrong: at } }] as never }) as Message
  const refusedSoFar = (count: number): Message[] => Array.from({ length: count }, (_, at) => [wrongCall(at), refusedRow(`y-wrong-${at}`)]).flat()
  const neverConforms = await lastTurn({ name: 'Anthropic, a new refused payload every time', model: OTHER, lane: otherLane, options: answering(() => toolFrames()) }, 'anever001', { requests: 6, tails: Array.from({ length: 6 }, (_, n) => refusedSoFar(n)) })
  const namedOn = neverConforms.bodies.map(body => choiceIn(body) === 'tool')
  check('a helper that sends a new refused payload every time is asked by name three times in the last repair turn and no more: the request after the third refusal names no tool, and the file says the ask was given up and why', neverConforms.bodies.length === 6 && namedOn.slice(0, 3).every(Boolean) && !namedOn.slice(3).some(Boolean) && !neverConforms.armed && neverConforms.finalTurn?.forced === false && /given up/.test(String(neverConforms.finalTurn.why ?? '')), `${neverConforms.bodies.length} request(s), each after one more refused call; the tool named on: ${namedOn.map(named => (named ? 'yes' : 'no')).join(' ')}; still armed: ${neverConforms.armed}; finalTurn ${JSON.stringify(neverConforms.finalTurn)} — fix: callModelOf (src/tools/crewmate/run/watch.ts) counts the outcome calls refused since the last repair ask (refusedYieldsSinceAsk in src/tools/crewmate/structuredResult.ts) and at FORCED_REFUSALS gives the ask up: it drops the arm, sends the request with no named tool, and writes forced: false with that reason through the arm's settled`)
  const contextWith = (mode: string): { getAppState: () => { toolPermissionContext: { mode: string } } } => ({ getAppState: () => ({ toolPermissionContext: { mode } }) })
  const judgedBy = (helper: unknown): unknown => (citingPermissionOf?.(helper, contextWith('launcher-mode')) as { mode?: unknown } | undefined)?.mode
  check('a helper\'s citations are judged by the helper\'s own permission context where it has one, and by its launcher\'s where it never got one', judgedBy(contextWith('helper-mode')) === 'helper-mode' && judgedBy(undefined) === 'launcher-mode', `with a context of its own: ${JSON.stringify(judgedBy(contextWith('helper-mode')))}; with none: ${JSON.stringify(judgedBy(undefined))} — fix: teardownCrewmateRun (src/tools/crewmate/runCrewmate.ts) hands publishCrewmateResult the permission context citingPermissionOf (src/tools/crewmate/run/repair.ts) picks: the helper\'s own (childContextRef.current), the launcher\'s only when the run ended before the helper had one`)

  const ASK_WORDS = 'fix: repairRowOf (src/tools/crewmate/structuredResult.ts) tells a helper its report stands only when one does (reportStands there, the caller\'s own rule); followUpRowOf (src/tools/crewmate/run/repair.ts) passes it. Where none stands the ask says so, and under the built-in outcome that the summary is then the report'
  const askOf = (rows: Message[], source: 'built-in' | 'dispatch'): string => {
    const row = followUpRowOf({ agentId: asAgentId('aaskwords1'), lastAssistant: rows.at(-1), retriedRefusals: new Set(), model: OTHER, contract: { ...strictContract, source }, runRows: rows, swarm: false, run: unarmedCrewmateRun(), repair: { turns: 0 } as never })
    return row === null ? '' : String((row as { message: { content: unknown } }).message.content)
  }
  const written = askOf([user('brief'), proseRow('THE-REPORT-WRITTEN-FIRST')], 'built-in')
  const wordless = askOf([user('brief'), proseRow('')], 'built-in')
  const wordlessTyped = askOf([user('brief'), proseRow('')], 'dispatch')
  check('a helper that wrote its report is told the report stands', written.includes('Your report stands as written; do not repeat it.') && !written.includes('No report stands'), `${JSON.stringify(written)} — ${ASK_WORDS}`)
  check('a helper that wrote nothing is told no report stands, and that the summary it gives is the report', wordless.includes('No report stands; the summary you give is the report.') && !wordless.includes('Your report stands'), `${JSON.stringify(wordless)} — ${ASK_WORDS}`)
  check('under a caller\'s schema, which has no summary, the ask says only that no report stands', wordlessTyped.includes('No report stands.') && !wordlessTyped.includes('summary') && !wordlessTyped.includes('Your report stands'), `${JSON.stringify(wordlessTyped)} — ${ASK_WORDS}`)
}

console.log('\n── a closing turn carries the tool choice the base carried ──')
{
  const CLOSING = 'fix: responsesToolChoiceField (src/models/roads/toolRules.ts) writes a tool choice on a Responses transport for a named tool alone; a closing turn (tool_choice none) carries none there, as on 1.1.2, and on the Meta lane the table\'s none cell turns it to auto'
  const { compatResponsesTransport } = await import('../../src/models/roads/openaicompat/compatResponsesTransport.ts')
  const { openrouterResponsesTransport } = await import('../../src/models/roads/openrouter/openrouterResponsesTransport.ts')
  const { xaiResponsesTransport } = await import('../../src/models/roads/xai/xaiResponsesTransport.ts')
  const { zenResponsesTransport } = await import('../../src/models/roads/zen/zenResponsesTransport.ts')
  const { metaLaneProfile } = await import('../../src/models/roads/meta/metaCallModel.ts')
  type Transport = { events: AsyncGenerator<unknown> } | undefined
  const optionsOf = (choice: unknown): Row => ({ url: 'https://responses.fixture.invalid/v1/chat/completions', apiKey: 'fixture-key', signal: new AbortController().signal, deferral: { form: 'openrouter-native', deferredNames: new Set<string>(), imagesSupported: true }, request: { model: 'fixture-model', messages: [{ role: 'system', content: 'Only answer.' }, { role: 'user', content: 'Close the run.' }], tools: [{ type: 'function', function: { name: TOOL, description: 'd', parameters: { type: 'object', properties: {} } } }], tool_choice: choice } })
  const bodyOf = async (start: (options: never) => Transport, choice: unknown): Promise<Row | null> => {
    sent.length = 0
    let transport: Transport
    try {
      transport = start(optionsOf(choice) as never)
    } catch (error) {
      return { failed: String(error) }
    }
    if (transport === undefined) return null
    await transport.events.next().catch(() => undefined)
    await transport.events.return(undefined as never).catch(() => undefined)
    return sent.at(-1) ?? null
  }
  const TRANSPORTS: Array<{ name: string; start: (options: never) => Transport; names: boolean }> = [
    { name: 'a custom endpoint with the responses dialect', start: options => compatResponsesTransport(options, [], 'https://responses.fixture.invalid/v1') as Transport, names: true },
    { name: 'OpenRouter', start: options => openrouterResponsesTransport(options, []) as Transport, names: true },
    { name: 'the xAI plan sign-in', start: options => xaiResponsesTransport(options, []) as Transport, names: true },
    { name: 'OpenCode Zen', start: options => zenResponsesTransport(options, []) as Transport, names: false },
  ]
  for (const transport of TRANSPORTS) {
    const closing = await bodyOf(transport.start, 'none')
    check(`${transport.name}: a closing turn's Responses request carries no tool choice, as on 1.1.2`, closing !== null && closing.failed === undefined && Array.isArray(closing.tools) && !('tool_choice' in closing), `${JSON.stringify(closing === null ? null : { failed: closing.failed, tool_choice: closing.tool_choice, keys: Object.keys(closing) })} — ${CLOSING}`)
    const named = await bodyOf(transport.start, { named: TOOL, allowedTools: false })
    check(`${transport.name}: a named tool ${transport.names ? 'still travels in the Responses shape' : 'never travels: the road\'s cell cannot force'}`, named !== null && named.failed === undefined && Array.isArray(named.tools) && (transport.names ? JSON.stringify(named.tool_choice) === JSON.stringify({ type: 'function', name: TOOL }) : !('tool_choice' in named)), `${JSON.stringify(named === null ? null : { failed: named.failed, tool_choice: named.tool_choice })} — ${CLOSING}`)
  }
  sent.length = 0
  const metaCall = paramsFor('muse-fixture-1')
  Object.assign(metaCall.options as Row, { toolChoice: { type: 'none' } })
  const metaRows = await minted(compatChatCallModel(metaLaneProfile, metaCall as never) as AsyncGenerator<unknown>)
  check('the Meta lane: a closing turn carries auto, the one value its API accepts', sent.length === 1 && sent[0]!.tool_choice === 'auto', `${sent.length} request(s), tool choice ${JSON.stringify(sent[0]?.tool_choice)}; rows: ${shape(metaRows)} — ${CLOSING}`)
}

console.log('\n── the result file names the road that answered ──')
{
  const ANSWERED = 'fix: the runner notes the engine each row of its run was minted on (the helper\'s engineModel as the row arrives, src/tools/crewmate/runCrewmate.ts), settleStructuredYield hands on the row that carried the accepted call (src/tools/crewmate/structuredResult.ts), and roadOf in src/tools/crewmate/run/repair.ts writes that engine and its road; the name a provider serves a model under decides nothing'
  const builtInContract = { schema: CREWMATE_OUTCOME_SCHEMA as Record<string, unknown>, mode: 'permissive' as const, source: 'built-in' as const }
  type RoadCell = { route?: string; model?: string; strictArguments?: boolean; unconstrainedWhy?: string }
  const roadOfFile = async (id: string, served: string, engine: string | undefined, strictTool?: Row): Promise<RoadCell | undefined> => {
    const calling = createAssistantMessage({ content: [{ type: 'tool_use', id: `${id}-yield`, name: TOOL, input: OUTCOME }] as never }) as Message
    Object.assign((calling as { message: Record<string, unknown> }).message, { id: `msg-${id}`, model: served, stop_reason: 'tool_use' })
    await publishCrewmateResult({ agentId: asAgentId(id), agentType: 'mercury-crew', model: 'claude-opus-4-6', contract: builtInContract, runRows: [user('brief'), calling, acceptedRow(`${id}-yield`)], repair: { turns: 0 } as never, ended: 'completed', permission: getEmptyToolPermissionContext(), strictTool: strictTool as never, engineOf: (row: Message) => (row === calling ? engine : undefined) } as never)
    return ((await readCrewmateResultFile(asAgentId(id))) as { road?: RoadCell } | null)?.road
  }
  const backup = await roadOfFile('aroad0001', 'gpt-5.6-sol', 'gpt-5.6-sol')
  check('a call a backup engine on another road answered: the file names that road and that model', backup?.route === 'openai' && backup.model === 'gpt-5.6-sol', `${JSON.stringify(backup)} — ${ANSWERED}`)
  const same = await roadOfFile('aroad0002', 'claude-opus-4-6', 'claude-opus-4-6')
  check('a call the launch road answered: the file names the launch model', same?.route === 'anthropic' && same.model === 'claude-opus-4-6', `${JSON.stringify(same)} — ${ANSWERED}`)
  const sameRoad = await roadOfFile('aroad0003', 'claude-sonnet-4-5', 'claude-sonnet-4-5')
  check('a call a backup engine on the launch model\'s own road answered: the file names the backup, not the launch model', sameRoad?.route === 'anthropic' && sameRoad.model === 'claude-sonnet-4-5', `${JSON.stringify(sameRoad)} — ${ANSWERED}`)
  const heldForBackup = await roadOfFile('aroad0004', 'claude-sonnet-4-5', 'claude-sonnet-4-5', { name: TOOL, schema: CREWMATE_OUTCOME_SCHEMA, held: { model: 'claude-sonnet-4-5', strict: false, why: 'THE-BACKUP-REFUSED-THE-FLAG' }, sent: { flagged: 1, plain: 1 }, accepted: false })
  check('and what the road held for that backup is what the file says of its arguments', heldForBackup?.model === 'claude-sonnet-4-5' && heldForBackup.strictArguments === false && heldForBackup.unconstrainedWhy === 'THE-BACKUP-REFUSED-THE-FLAG', `${JSON.stringify(heldForBackup)} — ${ANSWERED}`)
  const servedElsewhere = await roadOfFile('aroad0005', 'gpt-5.6-sol', 'claude-opus-4-6')
  const servedRenamed = await roadOfFile('aroad0006', 'claude-opus-4-8', 'claude-opus-4-6')
  check('a launch engine its provider serves under another name, one that reads as another road\'s or another model\'s: the file names the launch engine and its road', servedElsewhere?.route === 'anthropic' && servedElsewhere.model === 'claude-opus-4-6' && servedRenamed?.route === 'anthropic' && servedRenamed.model === 'claude-opus-4-6', `${JSON.stringify([servedElsewhere, servedRenamed])} — ${ANSWERED}`)
  const neverCalled = createAssistantMessage({ content: [{ type: 'text', text: 'PROSE-AND-NO-CALL', citations: null }] as never }) as Message
  Object.assign((neverCalled as { message: Record<string, unknown> }).message, { id: 'msg-aroad0008', model: 'claude-opus-4-8', stop_reason: 'end_turn' })
  await publishCrewmateResult({ agentId: asAgentId('aroad0008'), agentType: 'mercury-crew', model: 'claude-opus-4-6', contract: builtInContract, runRows: [user('brief'), neverCalled], repair: { turns: 0 } as never, ended: 'completed', permission: getEmptyToolPermissionContext(), strictTool: undefined, engineOf: (row: Message) => (row === neverCalled ? 'claude-sonnet-4-5' : undefined) } as never)
  const noCall = (await readCrewmateResultFile(asAgentId('aroad0008'))) as { status?: string; road?: RoadCell } | null
  check('a run a backup took that never made the call: the file names the engine its last response came from', noCall?.status === 'missing' && noCall.road?.route === 'anthropic' && noCall.road.model === 'claude-sonnet-4-5', `${JSON.stringify({ status: noCall?.status, road: noCall?.road })} — ${ANSWERED}; with no accepted call the row is the run's last response`)
  const backupRenamed = await roadOfFile('aroad0007', 'a-name-the-provider-serves-it-under', 'gpt-5.6-sol')
  check('a backup on another road served under a name that declares no road: the file names the backup engine and its road', backupRenamed?.route === 'openai' && backupRenamed.model === 'gpt-5.6-sol', `${JSON.stringify(backupRenamed)} — ${ANSWERED}`)
}

globalThis.fetch = realFetch
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
