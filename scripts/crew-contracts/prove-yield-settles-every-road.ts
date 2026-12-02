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
const { settledAnswerField, ownTextOf } = await import('../../src/tools/crewmate/structuredResult.ts')
const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
const { followUpRowOf, publishCrewmateResult } = await import('../../src/tools/crewmate/run/repair.ts')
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
const chatFrames = (model: string, finish: string, silent: boolean): string[] => [
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: silent ? { role: 'assistant' } : { role: 'assistant', content: WORDS }, finish_reason: null }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_road_1', type: 'function', function: { name: TOOL, arguments: ARGS } }] }, finish_reason: null }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: finish }] }),
  data({ id: 'c1', object: 'chat.completion.chunk', created: 1, model, choices: [], usage: { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 } }),
  'data: [DONE]\n\n',
]
const responsesFrames = (terminal: 'response.completed' | 'response.incomplete', said: { phase?: 'commentary' | 'final_answer'; silent: boolean }): string[] => {
  const message = { id: 'msg_road_1', type: 'message', role: 'assistant', status: 'in_progress', content: [], ...(said.phase !== undefined ? { phase: said.phase } : {}) }
  const call = { id: 'fc_road_1', type: 'function_call', call_id: 'call_road_1', name: TOOL, arguments: '' }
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

let wire: { chat: string; responses: 'response.completed' | 'response.incomplete'; gemini: string; phase?: 'commentary' | 'final_answer'; silent: boolean; catalogue: 'listed' | 'down' } = { chat: 'tool_calls', responses: 'response.completed', gemini: 'STOP', silent: false, catalogue: 'listed' }
const sent: Row[] = []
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
    const ids = url.includes('openai.fixture') ? ['gpt-5.6-sol'] : url.includes('moonshot.fixture') ? ['kimi-k3', 'kimi-k2.6'] : url.includes('zai.fixture') ? ['glm-5.3'] : ['gemini-4-argon']
    return Response.json({ data: ids.map(id => ({ id, supported_reasoning_levels: ['low', 'medium', 'high'], visibility: 'list', supported_in_api: true })) })
  }
  if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return Response.json({})
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Row) : {}
  if (url.endsWith('/responses') || url.includes('/chat/completions')) await noteSent(input, init)
  if (url.endsWith('/responses')) return sse(responsesFrames(wire.responses, { silent: wire.silent, ...(wire.phase !== undefined ? { phase: wire.phase } : {}) }))
  if (url.includes('/chat/completions')) return sse(chatFrames(String(body.model ?? 'm'), wire.chat, wire.silent))
  return Response.json({ error: 'unexpected fixture url' }, { status: 404 })
}) as typeof fetch

async function minted(call: AsyncGenerator<unknown>): Promise<AssistantMessage[]> {
  const rows: AssistantMessage[] = []
  for await (const item of call) if ((item as AssistantMessage).type === 'assistant') rows.push(item as AssistantMessage)
  return rows
}
async function decide(rows: AssistantMessage[], model: string, source: 'built-in' | 'dispatch' = 'built-in'): Promise<{ said: string; answer: string | undefined }> {
  const planted = await t.plantReply({ tools: [{ name: TOOL, result: 'Structured output provided successfully' }], script: [f.yields(...rows)] })
  try {
    let answer: string | undefined
    const settle = settledAnswerField({ source }, { turns: 0 }, model).settledAnswer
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

const textsOf = (row: AssistantMessage): Array<{ type: string; text?: string; phase?: string }> => (row.message.content as Array<{ type: string; text?: string; phase?: string }>).filter(block => block.type === 'text')
const notesOf = (rows: AssistantMessage[]): AssistantMessage[] => rows.filter(row => row.isApiErrorMessage !== true && textsOf(row).some(block => (block.text ?? '').trim() !== '' && block.text !== WORDS))
const callsOf = (rows: AssistantMessage[]): Array<{ type: string; id?: string; name?: string }> => rows.flatMap(row => row.message.content as Array<{ type: string; id?: string; name?: string }>).filter(block => block.type === 'tool_use')
const acceptedRow = (id: string): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Structured output provided successfully' }] } }) as Message
const reportOf = (rows: AssistantMessage[], model: string, source: 'built-in' | 'dispatch' = 'built-in'): string =>
  finalizeCrewmateTool([user('brief'), ...rows, acceptedRow(callsOf(rows)[0]?.id ?? 'no-call')], 'a-road-report', { prompt: 'p', resolvedAgentModel: model, isBuiltInAgent: true, startTime: Date.now() - 50, agentType: 'mercury-crew', isAsync: false, structuredSpec: { mode: 'permissive', source } }).content.map(block => block.text).join('\n')

type Road = { name: string; model: string; clean: () => AsyncGenerator<unknown>; cuts: Array<{ words: string; note: boolean; make: () => AsyncGenerator<unknown> }> }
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
  { name: 'Anthropic', model: 'claude-opus-4-6', clean: () => anthropic('tool_use'), cuts: [{ words: 'stop reason max_tokens', note: false, make: () => anthropic('max_tokens') }, { words: 'stop reason refusal', note: false, make: () => anthropic('refusal') }] },
  { name: 'OpenAI Responses', model: 'gpt-5.6-sol', clean: () => openai('response.completed'), cuts: [{ words: 'response.incomplete at max_output_tokens', note: false, make: () => openai('response.incomplete') }] },
  { name: 'compat chat (Kimi lane)', model: 'kimi-k3', clean: () => chat('compat', 'tool_calls'), cuts: [{ words: 'finish_reason length', note: false, make: () => chat('compat', 'length') }, { words: 'an unmapped finish_reason', note: true, make: () => chat('compat', 'paused_for_review') }, { words: 'finish_reason content_filter', note: true, make: () => chat('compat', 'content_filter') }] },
  { name: 'Z.AI', model: 'glm-5.3', clean: () => chat('zai', 'tool_calls'), cuts: [{ words: 'finish_reason length', note: false, make: () => chat('zai', 'length') }, { words: 'finish_reason sensitive', note: true, make: () => chat('zai', 'sensitive') }, { words: 'an unmapped finish_reason', note: true, make: () => chat('zai', 'paused_for_review') }] },
  { name: 'Gemini', model: 'gemini-4-argon', clean: () => gemini('STOP'), cuts: [{ words: 'finishReason MAX_TOKENS', note: false, make: () => gemini('MAX_TOKENS') }] },
]
const ENTRY = 'each ending in ROADS (this file) says whether its lane mints a note about it: a lane that stops minting one, or starts, changes that entry in the same commit, and a minted note carries roadNote'

for (const road of ROADS) {
  console.log(`\n── ${road.name} ──`)
  const rows = await minted(road.clean())
  const calls = callsOf(rows)
  check('the lane minted the words and one whole StructuredOutput call from its own wire', calls.length === 1 && calls[0]!.name === TOOL && JSON.stringify(rows).includes(WORDS) && rows.every(row => row.isApiErrorMessage !== true), shape(rows))
  const settled = await decide(rows, road.model)
  check('a clean response settles the run on the call, with the words as the answer', settled.said === 'end completed' && settled.answer === WORDS, `${settled.said} · answer ${JSON.stringify(settled.answer)} · ${shape(rows)}`)
  for (const cut of road.cuts) {
    const cutRows = await minted(cut.make())
    const whole = cutRows.flatMap(row => row.message.content as Array<{ type: string; name?: string }>).some(block => block.type === 'tool_use' && block.name === TOOL)
    const went = await decide(cutRows, road.model)
    check(`${cut.words} after a whole call does not settle: the run goes on to another request`, whole && went.said === 'hand_over next_turn' && went.answer === undefined, `${whole ? '' : 'the lane dropped the call · '}${went.said} · answer ${JSON.stringify(went.answer)} · ${shape(cutRows)}`)
    const notes = notesOf(cutRows)
    if (cut.note) check(`the lane mints a note about ${cut.words}, and every text it minted is marked as the road's, not the helper's words`, notes.length > 0 && notes.every(row => (row as Row).roadNote === true), `${notes.length} note row(s), ${notes.filter(row => (row as Row).roadNote === true).length} marked · ${shape(cutRows)} — ${ENTRY}`)
    else check(`the lane mints no text of its own about ${cut.words}`, notes.length === 0, `${notes.length} note row(s): ${JSON.stringify(notes.map(row => textsOf(row).map(block => (block.text ?? '').slice(0, 80))))} · ${shape(cutRows)} — ${ENTRY}`)
  }
}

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
  check('the end hooks of a run that does not settle never take that note for the helper\'s answer', typeof ownTextOf === 'function' && compat.filter(row => (row as Row).roadNote === true).length > 0 && compat.every(row => ownTextOf(row) === ''), `${typeof ownTextOf === 'function' ? JSON.stringify(compat.map(row => ownTextOf(row))) : 'ownTextOf is not exported'} — recordAssistantStats in src/tools/crewmate/runCrewmate.ts must take a row's words from ownTextOf (src/tools/crewmate/structuredResult.ts), which answers nothing for a row a road minted`)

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
    check(`${road.name}: the forced choice is armed by the second repair turn, never the first`, first !== null && !armedEarly && second !== null && armedLast && repair.turns === 2 && run.forcedTool === null, `first repair row ${first === null ? 'not owed' : 'owed'}, armed after it: ${armedEarly}; second ${second === null ? 'not owed' : 'owed'}, armed after it: ${armedLast}; turns ${repair.turns}; still armed after the request: ${run.forcedTool !== null} — ${LAST}`)
    if ('wire' in road.forces) check(`${road.name}: the last repair turn names ${TOOL} in the provider's own shape`, last !== undefined && JSON.stringify(choiceOf(last)) === JSON.stringify(road.forces.wire) && JSON.stringify(choiceOf(last)) !== JSON.stringify(plain === undefined ? null : choiceOf(plain)), `the request carried ${JSON.stringify(last === undefined ? null : choiceOf(last))}; expected ${JSON.stringify(road.forces.wire)} — ${LAST}`)
    else check(`${road.name}: the last repair turn asks plainly, as every other turn does`, last !== undefined && plain !== undefined && JSON.stringify(choiceOf(last)) === JSON.stringify(choiceOf(plain)), `the request carried ${JSON.stringify(last === undefined ? null : choiceOf(last))}; a plain turn carries ${JSON.stringify(plain === undefined ? null : choiceOf(plain))} — ${LAST}`)
    check(`${road.name}: the tools are the same bytes on that turn as on a plain one`, last !== undefined && plain !== undefined && toolsOf(last) !== 'null' && toolsOf(last) === toolsOf(plain), `forced ${toolsOf(last).length} bytes, plain ${toolsOf(plain).length} bytes — the forced choice may change the tool choice field and nothing in the tool roster`)
    rows.push(...answered, acceptedRow(callsOf(answered)[0]?.id ?? 'no-call'))
    await publishCrewmateResult({ agentId, agentType: 'mercury-crew', model: road.model, contract, runRows: rows, repair: repair as never, ended: 'completed', permission: getEmptyToolPermissionContext(), strictTool: undefined })
    const file = (await readCrewmateResultFile(agentId)) as { status?: string; road?: { route?: string }; repair?: { turns?: number; finalTurn?: { forced?: boolean; why?: string } } } | null
    const said = file?.repair?.finalTurn
    check(`${road.name}: the result file says ${'wire' in road.forces ? 'the last repair turn was forced' : 'the road could not force it, and why'}`, file?.status === 'repaired' && file.road?.route === road.route && file.repair?.turns === 2 && ('wire' in road.forces ? said?.forced === true && said.why === undefined : said?.forced === false && road.forces.why.test(String(said.why))), `file: ${JSON.stringify(file === null ? null : { status: file.status, road: file.road, repair: file.repair })} — ${LAST}`)
  }
}

globalThis.fetch = realFetch
console.log(`\n${checks} checks, ${failures} failures`)
process.exit(failures ? 1 : 0)
