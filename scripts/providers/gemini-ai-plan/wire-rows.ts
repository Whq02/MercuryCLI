import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { geminiAiPlanCallModel, type GeminiAiPlanIo } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { geminiAiPlanUserAgent, streamGeminiInteractions, GEMINI_AI_PLAN_ANSWER_MS } from '../../../src/models/roads/gemini/geminiInteractionsClient.ts'
import { geminiAiPlanDailyLimits, __resetGeminiAiPlanRefusalsForTest } from '../../../src/models/roads/gemini/geminiAiPlanRefusals.ts'
import { getUserAgent } from '../../../src/models/roads/requestHeaders.ts'
import { geminiAuthPathForDisplay } from '../../../src/models/roads/gemini/geminiAccounts.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import { entryToRecord, recordToEntry } from '../../../src/sessions/fabric/entryCodec.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import { buildGeminiInteractionsRequest, geminiAiPlanRoad } from '../../../src/models/roads/gemini/geminiInteractionsCodec.ts'
import type { CompatStreamEvent } from '../../../src/models/roads/openaicompat/compatChatClient.ts'
import type { AiPlanProof } from './proof.ts'

const apiKey = 'AIzaFixtureKeyThatMustNeverRideThePlanRoad'
type Seen = { path: string; method: string; headers: Record<string, string>; body: any }
const seen: Seen[] = []
const script: Array<(body: any) => Response> = []
const frame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const stream = (events: Array<Record<string, unknown>>): Response => new Response(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const usage = (input: number, output: number, thought = 0) => ({ total_tokens: input + output + thought, total_input_tokens: input, total_cached_tokens: 0, total_output_tokens: output, total_thought_tokens: thought })
const textAnswer = (text: string): Response => stream([
  { event_type: 'interaction.created', interaction: { id: 'v1_fixture', status: 'in_progress' } },
  { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'text', text } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_fixture', status: 'completed', usage: usage(12, 3) } },
])
let base = ''
const j = (value: unknown): string => JSON.stringify(value)
const canon = (value: unknown): unknown => (Array.isArray(value) ? value.map(canon) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canon(entry)])) : value)
const same = (a: unknown, b: unknown): boolean => j(canon(a)) === j(canon(b))

const recordings = JSON.parse(readFileSync(new URL('../fixtures/gemini-interactions-streams-2026-12-04.json', import.meta.url), 'utf8')) as { streams: Array<{ name: string; body: string }> }
const recorded = (name: string): Response => new Response(recordings.streams.find(entry => entry.name === name)!.body, { headers: { 'content-type': 'text/event-stream' } })

const access = 'ya29.ai-plan-fixture-access'
const refreshed = 'ya29.ai-plan-fixture-refreshed'
let current = access
const asked: Array<{ forceRefresh: boolean }> = []
const io: GeminiAiPlanIo = {
  resolveAuth: async opts => {
    asked.push({ forceRefresh: opts.forceRefresh === true })
    if (opts.forceRefresh) current = refreshed
    return { bearer: current, baseUrl: base }
  },
}
const tool = { name: 'FixtureEcho', prompt: async () => 'Echo the supplied text.', inputSchema: z.object({ text: z.string() }), inputJSONSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
type Ask = { model?: string; effort?: string; thinking?: boolean; tools?: boolean }
async function drive(messages: Message[], ask: Ask = {}): Promise<{ minted: AssistantMessage[]; sent: Seen[] }> {
  const before = seen.length
  const minted: AssistantMessage[] = []
  const params = {
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: ask.thinking === false ? { type: 'disabled' } : { type: 'adaptive' }, tools: ask.tools ? [tool] : [], signal: new AbortController().signal,
    options: { model: ask.model ?? 'gemini-4-neon', ...(ask.effort !== undefined ? { effortValue: ask.effort } : {}), querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] },
  }
  for await (const item of geminiAiPlanCallModel(params as never, io)) if (item.type === 'assistant') minted.push(item)
  return { minted, sent: seen.slice(before) }
}
const textOf = (minted: AssistantMessage[]): string => minted.filter(message => !message.isApiErrorMessage).flatMap(message => message.message.content).flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
const errorOf = (minted: AssistantMessage[]): string | undefined => {
  const row = minted.find(message => message.isApiErrorMessage)
  const block = row?.message.content[0]
  return block?.type === 'text' ? block.text : undefined
}
const recordOf = (minted: AssistantMessage[]) => minted.at(-1)?.geminiProviderTurn
const googleError = (status: number, error: Record<string, unknown>, headers: Record<string, string> = {}) => () => Response.json({ error: { code: status, ...error } }, { status, headers })
const reset = (): void => {
  script.length = 0
  asked.length = 0
  current = access
}

export async function rows(proof: AiPlanProof): Promise<void> {
  const { check } = proof
  process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
  process.env.MERCURY_MAX_RETRIES = '2'
  process.env.MERCURY_BUSY_RETRY_SCALE = '0.005'
  process.env.MERCURY_ENTRYPOINT = 'proof-entrypoint'
  process.env.MERCURY_HOST_VERSION = '9.9.9'
  process.env.GEMINI_API_KEY = apiKey
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const url = new URL(req.url)
      const raw = await req.text()
      let body: unknown = raw
      try { body = JSON.parse(raw) } catch { body = raw }
      seen.push({ path: url.pathname, method: req.method, headers: Object.fromEntries(req.headers.entries()), body })
      if (url.pathname !== '/v1beta/interactions:createPerUserQuota' || req.method !== 'POST') return Response.json({ error: { code: 404, message: 'the stand-in serves one method' } }, { status: 404 })
      return (script.shift() ?? (() => textAnswer('ok')))(body)
    },
  })
  base = `http://127.0.0.1:${server.port}/v1beta`
  process.env.MERCURY_GEMINI_API_BASE = base
  try {
    console.log('── (a) a text reply with usage: the recorded stream through the method, as Mercury sends it ──')
    proof.hint('to fix, change the request the plan road sends (streamGeminiInteractions in src/models/roads/gemini/geminiInteractionsClient.ts) or how it reads the stream into events')
    reset()
    script.push(() => recorded('opencode/answers-over-interactions'))
    const hello = await drive([user('Reply with exactly one word: hello')], { model: 'gemini-3.5-flash-lite' })
    const first = hello.sent[0]
    check('one request, POST to /v1beta/interactions:createPerUserQuota on the stand-in', hello.sent.length === 1 && first?.method === 'POST' && first.path === '/v1beta/interactions:createPerUserQuota', j(hello.sent.map(sent => [sent.method, sent.path])))
    check('the recorded reply arrives as the answer text, with no error row', textOf(hello.minted) === 'Hello' && errorOf(hello.minted) === undefined, j(hello.minted.map(message => message.message.content)))
    const helloUsage = hello.minted.at(-1)?.message.usage
    check('the usage row is the recorded interaction.completed usage: 8 tokens in, 1 out, nothing cached', helloUsage?.input_tokens === 8 && helloUsage.output_tokens === 1 && (helloUsage.cache_read_input_tokens ?? 0) === 0, j(helloUsage))
    check('the User-Agent is exactly mercury/1.0.0 while the product\'s own User-Agent carries host hints', first?.headers['user-agent'] === 'mercury/1.0.0' && getUserAgent() !== 'mercury/1.0.0' && getUserAgent().startsWith('mercury/1.0.0 ('), `${first?.headers['user-agent']} · product: ${getUserAgent()}`)
    check('the bearer header carries the sign-in\'s token and no key header rides, though GEMINI_API_KEY is set', first?.headers.authorization === `Bearer ${access}` && first.headers['x-goog-api-key'] === undefined && !j(first.headers).includes(apiKey), j(first?.headers))
    check('it asks for an event stream and sends JSON, and no other header of Mercury\'s own rides', first?.headers.accept === 'text/event-stream' && first.headers['content-type'] === 'application/json' && Object.keys(first.headers).every(name => ['accept', 'authorization', 'content-type', 'user-agent', 'host', 'content-length', 'connection', 'accept-encoding'].includes(name)), j(first?.headers))
    check('the body is stateless: store false, stream true, the model\'s own id, the user\'s words as a user_input step', first?.body.store === false && first.body.stream === true && first.body.model === 'gemini-3.5-flash-lite' && j(first.body.input?.[0]) === j({ type: 'user_input', content: [{ type: 'text', text: 'Reply with exactly one word: hello' }] }) && first.body.previous_interaction_id === undefined, j(first?.body))
    const helloRecord = recordOf(hello.minted)
    check('the turn is recorded as Google streamed it: the signed thought step, then the output step', helloRecord?.wire === 'interactions' && j(helloRecord.parts) === j([{ type: 'thought', signature: 'EqMBCqABAVjVB3tYRDvOQpq10fSN5tOmDdSKgPHs7cS1VUc+YWQM0YE0PY1RKsPHEaP9m+a2xM8CjNWzI7MJlfzsigCfb6SVVTN3YGzAOOhBNES9rYyZ7V4t5BxKXJdedtYJb4iAnnFsiGD0JiEsMlY3R5jJlnGr1j4nCYpejNYVn5HVF+d1qkS6iMHAHYD+AUUk7CivHkDhJi4RBCeBdHDbQLm2OA==' }, { type: 'model_output', content: [{ type: 'text', text: 'Hello' }] }]), j(helloRecord))

    console.log('── (b) thinking: the thought steps of turn one, unchanged and in place in turn two ──')
    proof.hint('to fix, change how the plan road records a turn (the settle of geminiAiPlanCallModel in src/models/roads/gemini/geminiCallModel.ts) or replays it (buildGeminiInteractionsRequest in src/models/roads/gemini/geminiInteractionsCodec.ts)')
    reset()
    script.push(() => recorded('google-interactions/streams-text-and-reports-usage'))
    const turnOne = [user('Reply with exactly one word: hello')]
    const recordedTurn = await drive(turnOne)
    check('the second recording answers hello with its usage', textOf(recordedTurn.minted) === 'hello' && recordedTurn.minted.at(-1)?.message.usage?.input_tokens === 8 && recordedTurn.minted.at(-1)?.message.usage?.output_tokens === 1, j(recordedTurn.minted.map(message => [message.message.content, message.message.usage])))
    const recordedTwo = await drive([...turnOne, ...recordedTurn.minted, user('And again.')])
    check('turn two carries the recorded thought step unchanged, ahead of the output it signs, then the new words', j(recordedTwo.sent[0]?.body.input) === j([
      { type: 'user_input', content: [{ type: 'text', text: 'Reply with exactly one word: hello' }] },
      { type: 'thought', signature: 'EmkKZwFpFH0TKZDuA7i8rhztLxjVI9+u+bpJI/x6/j60nie/dFgj5TyzAJCDDZQYfmeXEBrujJcdKT5FiKPuuMYWq1shTTILJ1JQpG2WkGAk6rAxxgxp7Ac0+rporJ7knHFF/jVWQD+AYGY=' },
      { type: 'model_output', content: [{ type: 'text', text: 'hello' }] },
      { type: 'user_input', content: [{ type: 'text', text: 'And again.' }] },
    ]), j(recordedTwo.sent[0]?.body.input))
    reset()
    script.push(() => stream([
      { event_type: 'interaction.created', interaction: { id: 'v1_think', status: 'in_progress' } },
      { event_type: 'step.start', index: 0, step: { type: 'thought' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'Weighing ' } } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'the words.' } } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-think-one' } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'step.start', index: 1, step: { type: 'model_output' } },
      { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'Done.' } },
      { event_type: 'step.stop', index: 1 },
      { event_type: 'interaction.completed', interaction: { id: 'v1_think', status: 'completed', usage: usage(20, 2, 7) } },
    ]))
    const thinkAsk = [user('Think, then answer.')]
    const thought = await drive(thinkAsk)
    const thinking = thought.minted.flatMap(message => message.message.content).find(block => block.type === 'thinking')
    check('the thought summary streams as thinking and the answer as text', thinking?.type === 'thinking' && thinking.thinking === 'Weighing the words.' && textOf(thought.minted) === 'Done.', j(thought.minted.map(message => message.message.content)))
    check('thinking tokens count in the output once: 2 of text and 7 of thought', thought.minted.at(-1)?.message.usage?.output_tokens === 9, j(thought.minted.at(-1)?.message.usage))
    check('with thinking on, the request asks for thought summaries', thought.sent[0]?.body.generation_config?.thinking_summaries === 'auto', j(thought.sent[0]?.body.generation_config))
    let ordinal = 0
    const persisted = thought.minted.map(message => recordToEntry(JSON.parse(JSON.stringify(entryToRecord(message as unknown as Record<string, unknown>, { sessionId: 'fixture-session' as never, nextOrdinal: () => String(++ordinal) as never, observedAt: new Date().toISOString(), source: { channel: 'sdk' } }))) as never) as unknown as AssistantMessage)
    check('the transcript codec keeps the record whole, its wire mark with it', j(recordOf(persisted)) === j(recordOf(thought.minted)) && recordOf(persisted)?.wire === 'interactions', j(recordOf(persisted)))
    const thinkTwo = await drive([...thinkAsk, ...persisted, user('Once more.')])
    check('turn two replays the thought step with its summary and signature unchanged, in its place', same(thinkTwo.sent[0]?.body.input, [{ type: 'user_input', content: [{ type: 'text', text: 'Think, then answer.' }] }, { type: 'thought', signature: 'sig-think-one', summary: [{ type: 'text', text: 'Weighing the words.' }] }, { type: 'model_output', content: [{ type: 'text', text: 'Done.' }] }, { type: 'user_input', content: [{ type: 'text', text: 'Once more.' }] }]), j(thinkTwo.sent[0]?.body.input))
    const thinkingOff = await drive([user('No thinking shown, please.')], { thinking: false })
    check('with thinking off, no thought summaries are asked for', thinkingOff.sent[0]?.body.generation_config?.thinking_summaries === undefined, j(thinkingOff.sent[0]?.body.generation_config))
    const offLevels: Record<string, string> = {}
    for (const model of ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.5-flash-lite']) offLevels[model] = String((await drive([user('Thinking off.')], { model, thinking: false })).sent[0]?.body.generation_config?.thinking_level)
    check('with thinking off each model is sent the lowest level it takes, so Flash-Lite, which cannot stop thinking, gets minimal', j(offLevels) === j({ 'gemini-4-neon': 'low', 'gemini-4-hydrogen': 'low', 'gemini-4-carbon': 'low', 'gemini-3.5-flash-lite': 'minimal' }), j(offLevels))
    const levelsSent: Record<string, Record<string, string>> = {}
    for (const model of ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.5-flash-lite']) {
      levelsSent[model] = {}
      for (const level of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) levelsSent[model]![level] = String(buildGeminiInteractionsRequest({ model, messages: [{ role: 'user', content: 'hi' }], extra: { reasoning_effort: level } }, [], geminiAiPlanRoad(model)).generation_config.thinking_level)
    }
    check('a level a model does not take is never sent: the request carries the level only where the model takes it', j(levelsSent) === j({
      'gemini-4-neon': { none: 'undefined', minimal: 'undefined', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'undefined' },
      'gemini-4-hydrogen': { none: 'undefined', minimal: 'undefined', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'undefined' },
      'gemini-4-carbon': { none: 'undefined', minimal: 'undefined', low: 'low', medium: 'medium', high: 'high', xhigh: 'undefined', max: 'undefined' },
      'gemini-3.5-flash-lite': { none: 'undefined', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'undefined', max: 'undefined' },
    }), j(levelsSent))

    console.log('── (c) a tool call, its result, and the reply after it ──')
    proof.hint('to fix, change how a function_call step becomes a tool call (stopStep in src/models/roads/gemini/geminiInteractionsClient.ts) or how its result goes back (buildGeminiInteractionsRequest in src/models/roads/gemini/geminiInteractionsCodec.ts)')
    reset()
    script.push(() => stream([
      { event_type: 'interaction.created', interaction: { id: 'v1_call', status: 'in_progress' } },
      { event_type: 'step.start', index: 0, step: { type: 'thought' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-before-call' } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'call-7', name: 'FixtureEcho', arguments: {} } },
      { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"text":' } },
      { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '"hello"}' } },
      { event_type: 'step.stop', index: 1 },
      { event_type: 'interaction.status_update', interaction_id: 'v1_call', status: 'requires_action' },
      { event_type: 'interaction.completed', interaction: { id: 'v1_call', status: 'requires_action', usage: usage(30, 6) } },
    ]))
    script.push(body => (body.input?.some((step: { type?: string }) => step.type === 'function_result') ? textAnswer('It echoed hello.') : textAnswer('no result arrived')))
    const callAsk = [user('Echo hello with the tool.')]
    const called = await drive(callAsk, { tools: true })
    const uses = called.minted.flatMap(message => message.message.content).filter(block => block.type === 'tool_use')
    check('the function_call step becomes one tool call under Google\'s own id, its streamed arguments whole', uses.length === 1 && uses[0]?.type === 'tool_use' && uses[0].id === 'call-7' && uses[0].name === 'FixtureEcho' && j(uses[0].input) === j({ text: 'hello' }) && called.minted.at(-1)?.message.stop_reason === 'tool_use', j(called.minted.map(message => message.message.content)))
    const declared = called.sent[0]?.body.tools?.[0]
    check('the tool is declared as a function with its schema', called.sent[0]?.body.tools?.length === 1 && declared?.type === 'function' && declared.name === 'FixtureEcho' && declared.description === 'Echo the supplied text.' && j(declared.parameters?.required) === j(['text']), j(called.sent[0]?.body.tools))
    const answered = await drive([...callAsk, ...called.minted, user([{ type: 'tool_result', tool_use_id: 'call-7', content: 'echo: hello' }])], { tools: true })
    check('turn two sends the thought, the call and its result, in that order, the result paired by call_id and name', j(answered.sent[0]?.body.input?.slice(1)) === j([
      { type: 'thought', signature: 'sig-before-call' },
      { type: 'function_call', id: 'call-7', name: 'FixtureEcho', arguments: { text: 'hello' } },
      { type: 'function_result', call_id: 'call-7', name: 'FixtureEcho', result: 'echo: hello' },
    ]), j(answered.sent[0]?.body.input))
    check('the reply after the result arrives', textOf(answered.minted) === 'It echoed hello.', j(answered.minted.map(message => message.message.content)))
    const erred = await drive([...callAsk, ...called.minted, user([{ type: 'tool_result', tool_use_id: 'call-7', content: 'it broke', is_error: true }])], { tools: true })
    check('a failed tool result goes back marked is_error', erred.sent[0]?.body.input?.find((step: { type?: string }) => step.type === 'function_result')?.is_error === true, j(erred.sent[0]?.body.input))
    const imported = await drive([user('Earlier turn.'), { type: 'assistant', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { id: 'imported', role: 'assistant', model: 'other', type: 'message', stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: 'toolu_other', name: 'FixtureEcho', input: { text: 'x' } }] } } as unknown as Message, user([{ type: 'tool_result', tool_use_id: 'toolu_other', content: 'x' }])], { tools: true })
    check('a call no recorded thought signs carries the validator skip Google accepts for it', imported.sent[0]?.body.input?.find((step: { type?: string }) => step.type === 'function_call')?.signature === 'skip_thought_signature_validator', j(imported.sent[0]?.body.input))

    console.log('── (d) an image in ──')
    proof.hint('to fix, change how a user image becomes image content (interactionContents in src/models/roads/gemini/geminiInteractionsCodec.ts)')
    reset()
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const pictured = await drive([user([{ type: 'text', text: 'What is in this picture?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pixel } }])])
    check('the picture rides the user_input step as image content beside the words', j(pictured.sent[0]?.body.input?.[0]?.content) === j([{ type: 'text', text: 'What is in this picture?' }, { type: 'image', mime_type: 'image/png', data: pixel }]), j(pictured.sent[0]?.body.input))

    console.log('── (e) each refusal, from its recorded shape ──')
    proof.hint('to fix, change how a refusal is read (classifyGeminiAiPlanRefusal in src/models/roads/gemini/geminiAiPlanRefusals.ts) or what the turn does with it (geminiAiPlanCallModel in src/models/roads/gemini/geminiCallModel.ts)')
    reset()
    __resetGeminiAiPlanRefusalsForTest()
    script.push(googleError(429, { message: "You've reached today's AI Ultra limit for gemini-4-hydrogen in third-party apps.", status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_requests_per_model_per_day', quotaId: 'GenerateRequestsPerDayPerUserPerModel', quotaValue: '250' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '19104s' }] }, { 'retry-after': '19104' }))
    const daily = await drive([user('One more, please.')], { model: 'gemini-4-hydrogen' })
    check('the day\'s limit (429, a per-day quota failure, Retry-After): says the model\'s limit is reached and when it resets', errorOf(daily.minted) === "API Error: today's Google AI Ultra plan limit for gemini-4-hydrogen is reached; it resets in 5 h 18 min · /model picks another model meanwhile.", errorOf(daily.minted))
    check('the day\'s limit is not retried', daily.sent.length === 1, `${daily.sent.length} requests`)
    check('the day\'s limit is kept for /usage, for that model alone', j(geminiAiPlanDailyLimits().map(limit => limit.model)) === j(['gemini-4-hydrogen']) && geminiAiPlanDailyLimits()[0]!.resetsAtMs !== undefined, j(geminiAiPlanDailyLimits()))
    const stays = await drive([user('And now?')], { model: 'gemini-4-hydrogen' })
    check('the session stays on its model and its source: the next turn goes to the same method with the same bearer, and a served turn clears the limit', stays.sent.length === 1 && stays.sent[0]?.body.model === 'gemini-4-hydrogen' && stays.sent[0].headers.authorization === `Bearer ${access}` && textOf(stays.minted) === 'ok' && geminiAiPlanDailyLimits().length === 0, j([stays.sent.map(sent => [sent.path, sent.body.model]), geminiAiPlanDailyLimits()]))
    reset()
    script.push(() => new Response(frame({ event_type: 'error', error: { code: 429, message: 'Rate limit exceeded for model gemini-4-neon (tokens per day). Please retry in 5h18m24s. Please upgrade your tier.', status: 'RESOURCE_EXHAUSTED' } }), { status: 429, headers: { 'content-type': 'text/event-stream' } }))
    const dailyFrame = await drive([user('Again.')])
    check('the day\'s limit as an event: error frame on a refused stream, the reset read from Google\'s words', errorOf(dailyFrame.minted) === "API Error: today's Google AI Ultra plan limit for gemini-4-neon is reached; it resets in 5 h 18 min · /model picks another model meanwhile." && dailyFrame.sent.length === 1, errorOf(dailyFrame.minted))
    reset()
    script.push(() => stream([
      { event_type: 'interaction.created', interaction: { id: 'v1_mid', status: 'in_progress' } },
      { event_type: 'error', error: { code: 429, message: "You've reached today's AI Ultra limit for gemini-4-neon in third-party apps.", status: 'RESOURCE_EXHAUSTED' } },
    ]))
    const dailyInStream = await drive([user('Mid-stream.')])
    check('the day\'s limit inside an accepted stream reads the same, and Google gave no reset', errorOf(dailyInStream.minted) === "API Error: today's Google AI Ultra plan limit for gemini-4-neon is reached; Google did not say when it resets · /model picks another model meanwhile." && dailyInStream.sent.length === 1, errorOf(dailyInStream.minted))
    reset()
    const perMinute = googleError(429, { message: 'Quota exceeded for requests per minute.', status: 'RESOURCE_EXHAUSTED' }, { 'retry-after': '1' })
    script.push(perMinute, perMinute, perMinute)
    const limited = await drive([user('Busy?')])
    check('Google limiting requests (another 429): retried as Google asks, then said so', errorOf(limited.minted) === 'API Error: Google is limiting requests to the Google AI Ultra plan; Mercury sent the request 3 times, waiting between tries as Google asks, and Google refused each · send again in a moment, or /model picks another model meanwhile.' && limited.sent.length === 3, `${limited.sent.length} requests · ${errorOf(limited.minted)}`)
    reset()
    script.push(perMinute)
    const limitedOnce = await drive([user('Busy once?')])
    check('Google limiting once, then serving: the retry is answered', textOf(limitedOnce.minted) === 'ok' && limitedOnce.sent.length === 2 && errorOf(limitedOnce.minted) === undefined, j(limitedOnce.minted.map(message => message.message.content)))
    reset()
    script.push(googleError(429, { message: 'Quota exceeded for requests per minute.', status: 'RESOURCE_EXHAUSTED' }))
    const unstated: CompatStreamEvent[] = []
    for await (const event of streamGeminiInteractions({ url: `${base}/interactions:createPerUserQuota`, apiKey: access, request: { model: 'gemini-4-neon', messages: [{ role: 'user', content: 'Busy?' }] }, messages: [], road: geminiAiPlanRoad('gemini-4-neon'), onTurn: () => {}, onRefusal: () => {} })) unstated.push(event)
    const unstatedFault = unstated.find(event => event.type === 'stream-fault')
    check('with no Retry-After, the wait asked is Google\'s fifteen seconds', unstatedFault?.type === 'stream-fault' && unstatedFault.fault.retryAfterMs === 15_000 && unstatedFault.fault.retryable && unstatedFault.fault.classification === 'rate_limit', j(unstatedFault))
    const noPlanWords = (link: string) => `API Error: this Google account has no eligible Google AI Ultra plan · plans are at ${link}; /logins adds a Gemini API key meanwhile.`
    reset()
    script.push(googleError(403, { message: 'Using your Google AI plan requires an active subscription: https://one.google.com/ai', status: 'PERMISSION_DENIED' }))
    const noPlan = await drive([user('Hello?')])
    check('no eligible plan (the upgrade words with a one.google.com link): says so and where plans are, with no refresh', errorOf(noPlan.minted) === noPlanWords('https://one.google.com/ai') && noPlan.sent.length === 1 && !asked.some(entry => entry.forceRefresh), `${errorOf(noPlan.minted)} · ${j(asked)}`)
    reset()
    script.push(googleError(429, { message: 'Rate limit exceeded for model gemini-4-carbon (limit: 0 tokens per day). Please upgrade your tier.', status: 'RESOURCE_EXHAUSTED' }))
    const zero = await drive([user('Hello?')], { model: 'gemini-4-carbon' })
    check('no eligible plan (a zero daily allowance in the words): says so, never retried', errorOf(zero.minted) === noPlanWords('https://one.google.com/ai') && zero.sent.length === 1, errorOf(zero.minted))
    reset()
    script.push(googleError(429, { message: 'Quota exceeded.', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerUserPerModel', quotaValue: '0' }] }] }))
    const zeroValue = await drive([user('Hello?')])
    check('no eligible plan (a per-day quota failure whose value is 0)', errorOf(zeroValue.minted) === noPlanWords('https://one.google.com/ai') && zeroValue.sent.length === 1, errorOf(zeroValue.minted))
    reset()
    const consentBefore = existsSync(geminiAuthPathForDisplay()) ? (JSON.parse(readFileSync(geminiAuthPathForDisplay(), 'utf8')) as { aiPlanConsent?: unknown }).aiPlanConsent : undefined
    script.push(() => Response.json([{ error: { code: 403, message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } }] } }], { status: 403 }))
    const scope = await drive([user('Hello?')])
    const consentAfter = existsSync(geminiAuthPathForDisplay()) ? (JSON.parse(readFileSync(geminiAuthPathForDisplay(), 'utf8')) as { aiPlanConsent?: unknown }).aiPlanConsent : undefined
    check('the plan permission off marks the next AI plan sign-in to ask for consent again', consentBefore === undefined && consentAfter !== undefined, `${j(consentBefore)} → ${j(consentAfter)}`)
    check('the plan permission off (403 ACCESS_TOKEN_SCOPE_INSUFFICIENT, a one-element array): says to sign in again and approve it; no refresh, no retry', errorOf(scope.minted) === "API Error: the Gemini permission is off for this Google sign-in · /logins → Sign in with Google (AI Ultra) signs in again; approve the Gemini permission on Google's page." && scope.sent.length === 1 && !asked.some(entry => entry.forceRefresh), `${errorOf(scope.minted)} · ${scope.sent.length} · ${j(asked)}`)
    reset()
    script.push(googleError(403, { message: 'OAuth client is not authorized to use the per-user quota of this API.', status: 'PERMISSION_DENIED' }))
    const client = await drive([user('Hello?')])
    check('the client not approved: says what Google said, that signing in again does not mend it; no refresh', errorOf(client.minted) === 'API Error: Google refused Mercury\'s sign-in client: "OAuth client is not authorized to use the per-user quota of this API." · signing in again does not mend this.' && client.sent.length === 1 && !asked.some(entry => entry.forceRefresh), `${errorOf(client.minted)} · ${j(asked)}`)
    reset()
    script.push(googleError(400, { message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' }))
    const place = await drive([user('Hello?')])
    check('not available in this place: says so in Google\'s words', errorOf(place.minted) === 'API Error: Google does not serve the Google AI Ultra plan in this location: "User location is not supported for the API use."' && place.sent.length === 1, errorOf(place.minted))
    const linkMarker = '1//fixture-link-redaction-marker'
    for (const [label, status, message, expected] of [
      ['client refusal', 403, `OAuth client is not authorized: Bearer ${access}`, 'OAuth client is not authorized: Bearer «masked»'],
      ['location refusal', 400, `User location is not supported for key ${apiKey}`, 'User location is not supported for key «masked»'],
      ['plan link', 403, `An active subscription is required: https://one.google.com/ai?token=${linkMarker}`, 'plans are at https://one.google.com/ai?token=«masked»'],
    ] as const) {
      reset()
      script.push(googleError(status, { message }))
      const { minted } = await drive([user('Check my plan.')])
      const visible = errorOf(minted) ?? ''
      const stored = j(minted.map(entry => entryToRecord(entry, { sessionId: 'fixture-session' as never, nextOrdinal: () => String(++ordinal) as never, observedAt: entry.timestamp, source: { channel: 'sdk' } })))
      for (const [surface, value] of [['visible error', visible], ['transcript record', stored]] as const) {
        check(`${label}: quoted credentials are masked in the ${surface}`, value.includes(expected) && ![access, apiKey, linkMarker].some(marker => value.includes(marker)), 'mask the refusal before onRefusal in geminiInteractionsClient.ts')
      }
    }
    const servesWords = (model: string) => `API Error: the Google AI Ultra plan does not serve '${model}' · it serves gemini-4-neon, gemini-4-hydrogen, gemini-4-carbon and gemini-3.5-flash-lite; /model picks one.`
    reset()
    script.push(googleError(404, { message: 'Requested entity was not found.', status: 'NOT_FOUND' }))
    const missing = await drive([user('Hello?')], { model: 'gemini-4-carbon' })
    check('the model not served on the plan (404 for the id): says which models the plan serves', errorOf(missing.minted) === servesWords('gemini-4-carbon') && missing.sent.length === 1, errorOf(missing.minted))
    reset()
    script.push(googleError(400, { message: 'Model gemini-3.5-flash-lite is not supported for per-user quota requests.', status: 'INVALID_ARGUMENT' }))
    const unsupported = await drive([user('Hello?')], { model: 'gemini-3.5-flash-lite' })
    check('the model not served on the plan (400 naming the id): the same words', errorOf(unsupported.minted) === servesWords('gemini-3.5-flash-lite') && unsupported.sent.length === 1, errorOf(unsupported.minted))
    reset()
    const offRoster = await drive([user('Hello?')], { model: 'gemini-2.5-pro' })
    check('an id off the plan\'s roster is refused before inference: nothing is sent', errorOf(offRoster.minted) === servesWords('gemini-2.5-pro') && offRoster.sent.length === 0 && asked.length === 0, `${offRoster.sent.length} requests · ${errorOf(offRoster.minted)}`)
    reset()
    const unauthenticated = () => Response.json([{ error: { code: 401, message: 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.', status: 'UNAUTHENTICATED' } }], { status: 401 })
    script.push(unauthenticated, unauthenticated)
    const ended = await drive([user('Hello?')])
    check('the sign-in ended (401 after one refresh): the road\'s own wall line for an ended sign-in', errorOf(ended.minted) === 'API Error: Gemini sign-in expired — switch providers (/model) or reconnect (/logins gemini)' && ended.sent.length === 2 && asked.filter(entry => entry.forceRefresh).length === 1 && ended.sent[1]?.headers.authorization === `Bearer ${refreshed}`, `${errorOf(ended.minted)} · ${j(asked)} · ${j(ended.sent.map(sent => sent.headers.authorization))}`)
    reset()
    script.push(unauthenticated)
    const renewed = await drive([user('Hello?')])
    check('a 401 that one refresh mends is answered under the fresh token', textOf(renewed.minted) === 'ok' && renewed.sent.length === 2 && renewed.sent[1]?.headers.authorization === `Bearer ${refreshed}` && errorOf(renewed.minted) === undefined, `${j(renewed.minted.map(message => message.message.content))} · ${j(renewed.sent.map(sent => sent.headers.authorization))}`)

    console.log('── (f) the User-Agent cannot be replaced, and nothing leaves the plan road ──')
    proof.hint('to fix, change the headers streamGeminiInteractions sends (src/models/roads/gemini/geminiInteractionsClient.ts); they come from nowhere else')
    reset()
    const elsewhere: Array<{ path: string; authorization: string | null }> = []
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req: Request) => { elsewhere.push({ path: new URL(req.url).pathname, authorization: req.headers.get('authorization') }); return textAnswer('served elsewhere') } })
    try {
      const moved = () => new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${other.port}/v1beta/interactions:createPerUserQuota` } })
      script.push(moved, moved, moved)
      const redirected = await drive([user('Where does this go?')])
      check('a redirect from the method is not followed: the bearer and the request reach no other server, and the turn ends refused', elsewhere.length === 0 && redirected.sent.length >= 1 && redirected.sent.every(entry => entry.path === '/v1beta/interactions:createPerUserQuota') && textOf(redirected.minted) === '' && errorOf(redirected.minted) !== undefined, `${j(elsewhere)} · ${j(redirected.minted.map(message => message.message.content))}`)
    } finally {
      other.stop(true)
      script.length = 0
    }
    const before = seen.length
    for await (const _event of streamGeminiInteractions({ url: `${base}/interactions:createPerUserQuota`, apiKey: access, extraHeaders: { 'user-agent': 'GeminiCLI/0.1.0', 'x-goog-api-key': apiKey, 'x-goog-api-client': 'other/1.0.0' }, request: { model: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] }, messages: [], road: geminiAiPlanRoad('gemini-4-neon'), onTurn: () => {}, onRefusal: () => {} })) { void _event }
    const headers = seen[before]?.headers ?? {}
    check('headers a caller hands the transport never ride: the User-Agent stays mercury/1.0.0 and no key or client header goes', headers['user-agent'] === 'mercury/1.0.0' && headers['x-goog-api-key'] === undefined && headers['x-goog-api-client'] === undefined, j(headers))
    check('the User-Agent takes Mercury\'s version as major.minor.patch and nothing more', geminiAiPlanUserAgent('1.1.5-rc.2+abc') === 'mercury/1.1.5' && geminiAiPlanUserAgent('1.1.4') === 'mercury/1.1.4', geminiAiPlanUserAgent('1.1.5-rc.2+abc'))
    let budget: number | undefined
    for await (const _event of streamGeminiInteractions({ url: `${base}/interactions:createPerUserQuota`, apiKey: access, request: { model: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] }, messages: [], road: geminiAiPlanRoad('gemini-4-neon'), firstByte: { cold: false, promptTokens: 1, model: 'gemini-4-neon', onWait: wait => { if (wait?.kind === 'first-byte' && budget === undefined) budget = wait.budgetMs } }, onTurn: () => {}, onRefusal: () => {} })) { void _event }
    check('a plan reply is allowed its hour before the first byte', budget === GEMINI_AI_PLAN_ANSWER_MS && GEMINI_AI_PLAN_ANSWER_MS === 3_600_000, String(budget))
    const planned = seen.filter(entry => entry.path === '/v1beta/interactions:createPerUserQuota')
    check('every request of the run went to the plan\'s method on the stand-in, each with the bearer and none with a key, on every refusal above', planned.length === seen.length && seen.length > 30 && seen.every(entry => entry.headers.authorization?.startsWith('Bearer ya29.ai-plan-fixture-') === true && entry.headers['x-goog-api-key'] === undefined && entry.body?.store === false), `${seen.length} requests · ${j(seen.filter(entry => entry.path !== '/v1beta/interactions:createPerUserQuota').map(entry => entry.path))}`)
  } finally {
    server.stop(true)
    for (const name of ['MERCURY_RECOVERY_BUDGET_MINUTES', 'MERCURY_MAX_RETRIES', 'MERCURY_BUSY_RETRY_SCALE', 'MERCURY_ENTRYPOINT', 'MERCURY_HOST_VERSION', 'GEMINI_API_KEY', 'MERCURY_GEMINI_API_BASE']) delete process.env[name]
  }
}
