import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { geminiAiPlanCallModel, type GeminiAiPlanIo } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { composeSystemPrompt } from '../../../src/engine/system-prompt/composer.ts'
import { appendSystemContext } from '../../../src/engine/messages/apiSystemAndToolSchema.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import { createAssistantMessage } from '../../../src/engine/message-shapes/factories.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import { streamGeminiInteractions } from '../../../src/models/roads/gemini/geminiInteractionsClient.ts'
import { geminiAiPlanRoad } from '../../../src/models/roads/gemini/geminiInteractionsCodec.ts'
import { tokenCountWithEstimation } from '../../../src/engine/context-window/contextTokenCount.ts'
import { calculateTokenWarningState, getAutoFoldThreshold } from '../../../src/engine/compaction-window/autoFoldWindow.ts'
import { bindRequestGauge, readRequestGauge, requestGaugeFixed, settleRequestGauge } from '../../../src/engine/run/requestGauge.ts'
import type { CompatStreamEvent } from '../../../src/models/roads/openaicompat/compatChatClient.ts'
import { crewmateTranscriptFileIn, readCrewmateTranscript } from '../../../src/crew/crewmates/crewmateTranscriptReader.ts'
import { entryToRecord } from '../../../src/sessions/fabric/entryCodec.ts'
import { ordinalOf } from '../../../src/sessions/fabric/ordinal.ts'
import { recentCacheBreakReceipts, resetPromptCacheBreakDetection } from '../../../src/engine/requests/promptCacheBreakDetection.ts'
import { routedCallModel } from '../../../src/models/roads/callModelRouter.ts'
import { foldConversation } from '../../../src/engine/compaction/foldConversation.ts'
import { FileStateCache, READ_FILE_STATE_CACHE_SIZE } from '../../../src/platform/files/fileStateCache.ts'
import { turnDoor } from '../../../src/engine/turnDoor.ts'
import { recordSentRequest } from '../../../src/crew/agents/forkedAgent.ts'
import { rosterOwnerFromToolUseContext } from '../../../src/engine/run-owner/resolveOwner.ts'
import { getAuthConfigHomeDir } from '../../../src/platform/environment/envUtils.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn } from './seed.ts'
import type { AiPlanProof } from './proof.ts'

type Sent = { path: string; body: any }
const sent: Sent[] = []
const script: Array<(body: any) => Response> = []
const frame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const stream = (events: Array<Record<string, unknown>>): Response => new Response(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const completed = (usage: Record<string, number>, status = 'completed') => ({ event_type: 'interaction.completed', interaction: { id: 'v1_prefix', status, usage } })
const answer = (text: string, usage: Record<string, number> = { total_input_tokens: 40, total_cached_tokens: 0, total_output_tokens: 2, total_thought_tokens: 0 }): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'text', text } },
  { event_type: 'step.stop', index: 0 },
  completed(usage),
])
const echoCall = (): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'call-prefix', name: 'FixtureEcho', arguments: {} } },
  { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"text":"hi"}' } },
  { event_type: 'step.stop', index: 0 },
  completed({ total_input_tokens: 40, total_cached_tokens: 0, total_output_tokens: 4, total_thought_tokens: 0 }, 'requires_action'),
])
const j = (value: unknown): string => JSON.stringify(value)
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
const tool = { name: 'FixtureEcho', prompt: async () => 'Echo the supplied text.', inputSchema: z.object({ text: z.string() }), inputJSONSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
const HEAD = 'Working directory: /work/prefix'
const LAW = 'You are Mercury. Answer the operator plainly.'
const SYSTEM_CONTEXT = { gitStatus: 'clean' }
const composedOf = (memory: string, law = LAW): string[] => composeSystemPrompt({
  staticSections: [HEAD, law],
  dynamicBoundary: [],
  dynamicSpecs: [{ name: 'memory', cacheBreak: false }],
  dynamicResolved: [memory],
  wrapperSections: [],
  modeSections: [],
  antiSycSections: [],
})
const systemOf = (memory: string, law = LAW): string[] => appendSystemContext(composedOf(memory, law), SYSTEM_CONTEXT)
const MEMORY_BEFORE = '# Memory\nThe library holds 3 records.'
const MEMORY_AFTER = '# Memory\nThe library holds 4 records.'

let base = ''
const io: GeminiAiPlanIo = { resolveAuth: async () => ({ bearer: 'ya29.prefix-fixture', baseUrl: base }) }
type Ask = { model?: string; tools?: boolean; toolList?: unknown[]; system?: string[]; effort?: string }
async function drive(messages: Message[], ask: Ask = {}): Promise<{ minted: AssistantMessage[]; body: any }> {
  const before = sent.length
  const minted: AssistantMessage[] = []
  const params = {
    messages, systemPrompt: asSystemPrompt(ask.system ?? systemOf(MEMORY_BEFORE)), thinkingConfig: { type: 'adaptive' }, tools: ask.toolList ?? (ask.tools ? [tool] : []), signal: new AbortController().signal,
    options: { model: ask.model ?? 'gemini-4-neon', effortValue: ask.effort ?? 'high', querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] },
  }
  for await (const item of geminiAiPlanCallModel(params as never, io)) if (item.type === 'assistant') minted.push(item)
  return { minted, body: sent.slice(before).at(-1)?.body }
}
const textsOf = (step: any): string[] => (Array.isArray(step?.content) ? step.content.map((part: { text?: string }) => String(part.text ?? '')) : [])
const reminderOf = (memory: string): string => `<system-reminder>\n${memory}\n\ngitStatus: clean\n</system-reminder>`
const prefixBytes = (body: any): string => j([body?.generation_config?.thinking_level, body?.tools, body?.system_instruction, body?.input])
const firstDivergence = (a: string, b: string): number => {
  let at = 0
  while (at < a.length && at < b.length && a[at] === b[at]) at++
  return at
}

export async function rows(proof: AiPlanProof): Promise<void> {
  const { check } = proof
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const body = JSON.parse(await req.text())
      sent.push({ path: new URL(req.url).pathname, body })
      return (script.shift() ?? (() => answer('ok')))(body)
    },
  })
  base = `http://127.0.0.1:${server.port}/v1beta`
  process.env.MERCURY_GEMINI_API_BASE = base
  try {
    console.log('── (p1) a Retain between two turns leaves Gemini 4\'s system_instruction and every earlier turn byte for byte ──')
    proof.hint('to fix, split the composed system prompt by lifetime before it is flattened (prepareCompatTurn in src/models/roads/openaicompat/chat-call-model/prepare.ts, renderGenericInstructionsByLifetime in src/engine/system-prompt/behaviourContract.ts) and keep the gate in src/models/roads/gemini/geminiPrefix.ts')
    const askOne = user('First question.')
    script.push(() => answer('one'))
    const one = await drive([askOne])
    const askTwo = user('Second question.')
    script.push(() => answer('two'))
    const two = await drive([askOne, ...one.minted, askTwo])
    const askThree = user('Third question.')
    script.push(() => answer('three'))
    const three = await drive([askOne, ...one.minted, askTwo, ...two.minted, askThree], { system: systemOf(MEMORY_AFTER) })
    check('the system_instruction is only the static head and law, the same before and after the Retain', two.body?.system_instruction === `${HEAD}\n\n${LAW}` && three.body?.system_instruction === two.body?.system_instruction, j([two.body?.system_instruction, three.body?.system_instruction]))
    const earlier = two.body?.input?.length - 1
    const latestTwo = two.body?.input?.at(-1)
    check('every turn before the latest goes out the same after the Retain, and the latest turn\'s own words lead it unchanged', earlier > 0 && j(three.body?.input?.slice(0, earlier)) === j(two.body?.input?.slice(0, earlier)) && j(three.body?.input?.[earlier]?.content?.[0]) === j(latestTwo?.content?.[0]), j([two.body?.input, three.body?.input]))
    const latestThree = three.body?.input?.at(-1)
    check('the memory and context ride once, as a system reminder after the latest words, the new memory there and the old one gone', latestThree?.type === 'user_input' && j(textsOf(latestThree)) === j(['Third question.', reminderOf(MEMORY_AFTER)]) && j(three.body).split('The library holds').length === 2 && !j(three.body).includes('3 records'), j(latestThree))
    const shared = firstDivergence(prefixBytes(two.body), prefixBytes(three.body))
    const latestWordsEnd = prefixBytes(two.body).indexOf('Second question.') + 'Second question.'.length
    check('the prefix the two requests share runs past the second turn\'s own words', shared >= latestWordsEnd, `shared ${shared} bytes of ${prefixBytes(two.body).length}; the second turn's words end at ${latestWordsEnd}`)

    console.log('── (p2) a tool round: the reminder follows the result, the call and result stay paired in place ──')
    script.push(() => echoCall())
    const asked = user('Echo hi.')
    const called = await drive([asked], { tools: true })
    script.push(() => answer('echoed'))
    const resulted = await drive([asked, ...called.minted, user([{ type: 'tool_result', tool_use_id: 'call-prefix', content: 'echo: hi' }])], { tools: true })
    const steps = resulted.body?.input ?? []
    check('the request ends call, result, then one user_input holding only the reminder', j(steps.map((step: { type: string }) => step.type)) === j(['user_input', 'function_call', 'function_result', 'user_input']) && j(textsOf(steps[0])) === j(['Echo hi.']) && steps[2]?.call_id === 'call-prefix' && j(textsOf(steps[3])) === j([reminderOf(MEMORY_BEFORE)]), j(steps))

    console.log('── (p3) where the gate does not hold, the system goes whole as before ──')
    proof.hint('to fix, keep the gate exact: only gemini-4-{neon,hydrogen,carbon,argon} on Google\'s own /interactions address (src/models/roads/gemini/geminiPrefix.ts)')
    const lite = await drive([user('Lite question.')], { model: 'gemini-3.5-flash-lite' })
    check('Flash-Lite on the same road keeps the whole composed prompt in system_instruction and no reminder', lite.body?.system_instruction === `${HEAD}\n\n${LAW}\n\n${MEMORY_BEFORE}\n\ngitStatus: clean` && j(lite.body?.input) === j([{ type: 'user_input', content: [{ type: 'text', text: 'Lite question.' }] }]), j(lite.body))
    const bare = await drive([user('Bare question.')], { system: ['Only answer the request.'] })
    check('a prompt with no static sections keeps it whole in system_instruction and adds no reminder', bare.body?.system_instruction === 'Only answer the request.' && j(bare.body?.input) === j([{ type: 'user_input', content: [{ type: 'text', text: 'Bare question.' }] }]), j(bare.body))
    let gate: ((wire: { model: string; url: string }) => unknown) | undefined
    try {
      gate = (await import('../../../src/models/roads/gemini/geminiPrefix.ts')).geminiPrefixDiscipline
    } catch {
      gate = undefined
    }
    const official = 'https://generativelanguage.googleapis.com/v1beta'
    const verdicts = Object.fromEntries(([
      ['public interactions', 'gemini-4-neon', `${official}/interactions`],
      ['plan quota interactions', 'gemini-4-carbon', `${official}/interactions:createPerUserQuota`],
      ['generateContent', 'gemini-4-neon', `${official}/models/gemini-4-neon:streamGenerateContent?alt=sse`],
      ['openai compat', 'gemini-4-neon', `${official}/openai/chat/completions`],
      ['code assist plan', 'gemini-4-neon', 'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse'],
      ['custom base', 'gemini-4-neon', 'https://proxy.example.test/v1beta/interactions'],
      ['tiered id', 'gemini-4-neon-high', `${official}/interactions`],
      ['sonar id', 'gemini-4-hydrogen-sonar', `${official}/interactions`],
      ['flash-lite', 'gemini-3.5-flash-lite', `${official}/interactions:createPerUserQuota`],
    ] as const).map(([name, model, url]) => [name, gate?.({ model, url }) !== undefined]))
    check('the gate opens only for an exact Gemini 4 id on Google\'s own interactions address', j(verdicts) === j({ 'public interactions': true, 'plan quota interactions': true, generateContent: false, 'openai compat': false, 'code assist plan': false, 'custom base': false, 'tiered id': false, 'sonar id': false, 'flash-lite': false }), j(verdicts))

    console.log('── (p4) one schema or one argument object in any key order goes out as the same bytes ──')
    proof.hint('to fix, sort the keys of the tool schemas a disciplined road builds (buildApiShapedTools in src/models/roads/openaicompat/chat-call-model/prepare.ts) and of unsigned replayed arguments (geminiInteractionsReplayArguments in src/models/roads/gemini/geminiImplicitCache.ts), never an array and never a signed step')
    const schemaTool = (name: string, schema: Record<string, unknown>) => ({ name, prompt: async () => 'Look a record up.', inputSchema: z.object({ key: z.string() }), inputJSONSchema: schema })
    const authorOrder = { type: 'object', properties: { key: { type: 'string', description: 'Record key.' }, depth: { type: 'integer', enum: [3, 1, 2] } }, required: ['key', 'depth'] }
    const otherOrder = { required: ['key', 'depth'], properties: { depth: { enum: [3, 1, 2], type: 'integer' }, key: { description: 'Record key.', type: 'string' } }, type: 'object' }
    const declaredBy = async (model: string, name: string, schema: Record<string, unknown>): Promise<string> => j((await drive([user('Look it up.')], { model, toolList: [schemaTool(name, schema)] })).body?.tools?.[0]?.parameters)
    const neonAuthor = await declaredBy('gemini-4-neon', 'LookupAuthor', authorOrder)
    const neonOther = await declaredBy('gemini-4-neon', 'LookupOther', otherOrder)
    check('Gemini 4 declares one schema written in two key orders as the same bytes, every key sorted', neonAuthor === neonOther && neonAuthor === j({ properties: { depth: { enum: ['3', '1', '2'], type: 'integer' }, key: { description: 'Record key.', type: 'string' } }, required: ['key', 'depth'], type: 'object' }), `${neonAuthor} · ${neonOther}`)
    const liteAuthor = await declaredBy('gemini-3.5-flash-lite', 'LiteAuthor', authorOrder)
    const liteOther = await declaredBy('gemini-3.5-flash-lite', 'LiteOther', otherOrder)
    check('Flash-Lite keeps each schema in the order it was written', liteAuthor !== liteOther && liteAuthor.startsWith('{"type":"object","properties":{"key"'), `${liteAuthor} · ${liteOther}`)
    const replayedArguments = async (model: string, input: Record<string, unknown>): Promise<string> => {
      const call = createAssistantMessage({ content: [{ type: 'tool_use', id: 'toolu_prefix', name: 'FixtureEcho', input }] as never })
      const body = (await drive([user('Echo it.'), call, user([{ type: 'tool_result', tool_use_id: 'toolu_prefix', content: 'echoed' }])], { model, tools: true })).body
      return j(body?.input?.find((step: { type?: string }) => step.type === 'function_call')?.arguments)
    }
    const argsOne = await replayedArguments('gemini-4-neon', { text: 'hi', count: 2 })
    const argsTwo = await replayedArguments('gemini-4-neon', { count: 2, text: 'hi' })
    check('an unsigned call from another engine replays its arguments with sorted keys, so either order is the same bytes', argsOne === argsTwo && argsOne === j({ count: 2, text: 'hi' }), `${argsOne} · ${argsTwo}`)
    const liteArgs = await replayedArguments('gemini-3.5-flash-lite', { text: 'hi', count: 2 })
    check('Flash-Lite replays the unsigned arguments in the order they were written', liteArgs === j({ text: 'hi', count: 2 }), liteArgs)
    script.push(() => stream([
      { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'call-signed', name: 'FixtureEcho', arguments: {}, signature: 'sig-signed-call' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'arguments_delta', arguments: '{"text":"hi","count":2}' } },
      { event_type: 'step.stop', index: 0 },
      completed({ total_input_tokens: 40, total_cached_tokens: 0, total_output_tokens: 4, total_thought_tokens: 0 }, 'requires_action'),
    ]))
    const signedAsk = user('Echo with a signature.')
    const signed = await drive([signedAsk], { tools: true })
    const signedNext = await drive([signedAsk, ...signed.minted, user([{ type: 'tool_result', tool_use_id: 'call-signed', content: 'echoed' }])], { tools: true })
    const signedStep = signedNext.body?.input?.find((step: { type?: string }) => step.type === 'function_call')
    check('a call Gemini signed replays exactly as Gemini sent it, its argument order and signature untouched', j(signedStep) === j({ type: 'function_call', id: 'call-signed', name: 'FixtureEcho', arguments: { text: 'hi', count: 2 }, signature: 'sig-signed-call' }), j(signedStep))

    console.log('── (p5) a multi-hop interaction: context reads the first hop, billing keeps every hop ──')
    proof.hint('to fix, read interaction.completed usage through geminiInteractionsUsage (src/models/roads/gemini/geminiInteractionsUsage.ts) and let the context readers take context_input_tokens (getContextInputFromUsage in src/engine/context-window/tokenUsage.ts, settleRequestGauge in src/engine/run/requestGauge.ts)')
    const hops = { initial_input_tokens: 100_000, total_input_tokens: 300_000, total_cached_tokens: 250_000, total_output_tokens: 20_000, total_thought_tokens: 10_000 }
    script.push(() => answer('long', hops))
    const longAsk = user('Write the long answer.')
    const long = await drive([longAsk])
    const longUsage = long.minted.at(-1)?.message.usage
    check('billing keeps the summed hops: 50,000 fresh input, 250,000 cached, 30,000 out', longUsage?.input_tokens === 50_000 && longUsage.cache_read_input_tokens === 250_000 && longUsage.output_tokens === 30_000, j(longUsage))
    const longHistory = [longAsk, ...long.minted]
    const filled = tokenCountWithEstimation(longHistory, 'gemini-4-neon')
    check('the context holds the first hop\'s 100,000 plus the 30,000 written, not the summed input', filled === 130_000, String(filled))
    const level = calculateTokenWarningState(filled, 'gemini-4-neon').level
    const foldLine = getAutoFoldThreshold('gemini-4-neon')
    check('that context asks for no fold, where the summed input would have crossed the fold line', level !== 'compact' && level !== 'blocked' && hops.total_input_tokens + 30_000 > foldLine, `${filled} tokens · ${level} · fold line ${foldLine}`)
    const gaugeKey = 'prefix-proof:gemini-4-neon:c0'
    const fixed = requestGaugeFixed(['prefix-proof'])
    const view = bindRequestGauge([longAsk], gaugeKey, 1, fixed)
    if (long.minted.at(-1) !== undefined) settleRequestGauge(view, long.minted.at(-1)!)
    const nextGauge = readRequestGauge([...longHistory, user('And now?')], 'gemini-4-neon')
    check('the request gauge anchors the next request on the same 130,000', nextGauge?.anchorTokens === 130_000, j({ anchor: nextGauge?.anchorTokens, tokens: nextGauge?.tokens, transition: nextGauge?.transition }))
    const crewDir = mkdtempSync(join(tmpdir(), 'prefix-crewmate-'))
    const crewFile = crewmateTranscriptFileIn(crewDir, 'prefix')
    let ordinal = 0
    writeFileSync(crewFile, `${longHistory.map(row => JSON.stringify(entryToRecord(row as never, { sessionId: 'prefix-proof', nextOrdinal: () => ordinalOf(++ordinal), observedAt: new Date().toISOString(), source: { channel: 'sdk' } } as never))).join('\n')}\n`)
    const crewContext = (await readCrewmateTranscript(crewFile))?.usage?.contextTokens
    rmSync(crewDir, { recursive: true, force: true })
    check('a crewmate\'s transcript, written and read back, shows the same 130,000 context', crewContext === 130_000, String(crewContext))
    script.push(() => answer('short', { total_input_tokens: 9_000, total_cached_tokens: 4_096, total_output_tokens: 100, total_thought_tokens: 0 }))
    const shortAsk = user('A short one.')
    const short = await drive([shortAsk])
    const shortUsage = short.minted.at(-1)?.message.usage
    check('one known foreground hop with no first-hop count reads its total as the context, as before', tokenCountWithEstimation([shortAsk, ...short.minted], 'gemini-4-neon') === 9_100 && shortUsage?.input_tokens === 4_904 && shortUsage.cache_read_input_tokens === 4_096 && shortUsage.context_input_tokens === undefined, j(shortUsage))
    const usageOf = async (usage: Record<string, number>, maxTokens: number): Promise<Record<string, unknown> | undefined> => {
      script.push(() => answer('streamed', usage))
      let seen: Record<string, unknown> | undefined
      for await (const event of streamGeminiInteractions({ url: `${base}/interactions:createPerUserQuota`, apiKey: 'ya29.prefix-fixture', request: { model: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }], extra: { max_tokens: maxTokens } }, messages: [], road: geminiAiPlanRoad('gemini-4-neon'), firstByte: { cold: false, promptTokens: 5_000, model: 'gemini-4-neon' }, onTurn: () => {}, onRefusal: () => {} }) as AsyncGenerator<CompatStreamEvent>) if (event.type === 'usage') seen = { ...event.usage }
      return seen
    }
    const unknownHops = await usageOf({ total_input_tokens: 15_000, total_cached_tokens: 0, total_output_tokens: 70_000, total_thought_tokens: 0 }, 131_072)
    check('a budget past one foreground hop with no first-hop count takes the request\'s own estimate as the context, the total for billing', unknownHops?.contextInputTokens === 5_000 && unknownHops.inputTokens === 15_000, j(unknownHops))
    const zero = await usageOf({ initial_input_tokens: 0, total_input_tokens: 15_000, total_cached_tokens: 0, total_output_tokens: 10, total_thought_tokens: 0 }, 8_192)
    check('a first-hop count of zero is a count, not an absence', zero?.contextInputTokens === 0 && zero.inputTokens === 15_000, j(zero))
    type UsageReader = (usage: Record<string, unknown>, turn: { steps: ReadonlyArray<{ type: string }>; request: { model: string; messages: never[] }; promptTokens: number | undefined }) => { contextInputTokens?: number }
    let read: UsageReader | undefined
    try {
      read = (await import('../../../src/models/roads/gemini/geminiInteractionsUsage.ts')).geminiInteractionsUsage as UsageReader
    } catch {
      read = undefined
    }
    const retrieved = read?.({ total_input_tokens: 30_000, total_cached_tokens: 0, total_output_tokens: 10, total_thought_tokens: 0 }, { steps: [{ type: 'tool_search_call' }, { type: 'tool_search_result' }, { type: 'function_call' }], request: { model: 'gemini-4-neon', messages: [] }, promptTokens: 6_000 })
    check('a stream that went through server retrieval is not one hop: its context is the request\'s estimate', retrieved?.contextInputTokens === 6_000, j(retrieved))

    console.log('── (p6) the cache-break detector holds what Gemini 4 was sent: thinking_level, tools, system_instruction ──')
    proof.hint('to fix, record the prompt state from the request the wire carries (interactionsWirePrompt in src/models/roads/gemini/geminiPrefix.ts, spread into recordPromptState by openCompatTurn in src/models/roads/openaicompat/chat-call-model/prepare.ts)')
    resetPromptCacheBreakDetection()
    const warm = { total_input_tokens: 9_000, total_cached_tokens: 8_000, total_output_tokens: 2, total_thought_tokens: 0 }
    const cold = { ...warm, total_cached_tokens: 0 }
    const lookupTool = { name: 'FixtureLookup', prompt: async () => 'Look a record up.', inputSchema: z.object({ key: z.string() }), inputJSONSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }
    const noteTool = { name: 'FixtureNote', prompt: async () => 'Note the supplied text.', inputSchema: z.object({ text: z.string() }), inputJSONSchema: { type: 'object', properties: { text: { type: 'string' }, depth: { type: 'integer', enum: [1, 2] } }, required: ['text'] } }
    const conversation = (opening: string): Message[] => [user(opening), createAssistantMessage({ content: [{ type: 'text', text: 'Kept.' }] as never }), user('Keep going.')]
    const firstConversation = conversation('Start the work.')
    const turnOf = async (ask: Ask, usage: Record<string, number>, messages = firstConversation): Promise<{ body: any; receipt: ReturnType<typeof recentCacheBreakReceipts>[number] | undefined; patch: string }> => {
      const before = recentCacheBreakReceipts().length
      script.push(() => answer('kept', usage))
      const { body } = await drive(messages, ask)
      for (let waited = 0; waited < 200 && usage.total_cached_tokens === 0 && recentCacheBreakReceipts().length === before; waited++) await Bun.sleep(5)
      const receipt = recentCacheBreakReceipts()[before]
      const patch = receipt?.diffPath !== undefined ? readFileSync(receipt.diffPath, 'utf8') : ''
      if (receipt?.diffPath !== undefined) rmSync(receipt.diffPath, { force: true })
      return { body, receipt, patch }
    }
    const levelOf = (body: any): unknown => body?.generation_config?.thinking_level
    const blamed = (receipt: { classes?: Record<string, unknown> } | undefined): string[] => Object.entries(receipt?.classes ?? {}).flatMap(([name, value]) => (value === true ? [name] : []))
    const UNCHANGED = 'likely server-side (prompt unchanged, <5min gap)'
    const firstTools = [tool, lookupTool]
    const opened = await turnOf({ toolList: firstTools, effort: 'high' }, warm)
    const raised = await turnOf({ toolList: firstTools, effort: 'max' }, cold)
    check('a thinking_level change is named by the levels the wire carried, and by nothing else', levelOf(opened.body) === 'high' && levelOf(raised.body) === 'xhigh' && raised.receipt?.reason === 'effort changed (high → xhigh)' && j(blamed(raised.receipt)) === j(['effortChanged']), j({ sent: [levelOf(opened.body), levelOf(raised.body)], receipt: raised.receipt }))
    check('the receipt reads the cached count Gemini reported, on the gemini lane', raised.receipt?.lane === 'gemini' && raised.receipt.model === 'gemini-4-neon' && raised.receipt.cacheReadPrev === 8_000 && raised.receipt.cacheReadNow === 0, j(raised.receipt))
    await turnOf({ toolList: firstTools, effort: 'max' }, warm)
    const relabelled = await turnOf({ toolList: firstTools, effort: 'xhigh', system: systemOf(MEMORY_AFTER) }, cold)
    check('an effort the wire carries as the same thinking_level, with a new memory in the latest turn, is not blamed', levelOf(relabelled.body) === 'xhigh' && relabelled.receipt?.reason === UNCHANGED && relabelled.receipt.classes === undefined, j(relabelled.receipt))
    await turnOf({ toolList: firstTools, effort: 'xhigh', system: systemOf(MEMORY_AFTER) }, warm)
    const nextConversation = conversation('Start the next piece of work.')
    const widened = await turnOf({ toolList: [...firstTools, noteTool], effort: 'xhigh', system: systemOf(MEMORY_AFTER) }, cold, nextConversation)
    check('a conversation that declares one more tool is named for that tool, and nothing else', j(widened.body?.tools?.map((declared: { name: string }) => declared.name)) === j(['FixtureEcho', 'FixtureLookup', 'FixtureNote']) && widened.receipt?.reason === 'tools changed (+1/-0 tools)' && j(blamed(widened.receipt)) === j(['toolSchemasChanged']) && j(widened.receipt?.classes?.addedTools) === j(['FixtureNote']), j({ tools: widened.body?.tools?.map((declared: { name: string }) => declared.name), receipt: widened.receipt }))
    const added = widened.body?.tools?.find((declared: { name: string }) => declared.name === 'FixtureNote')
    check('the receipt\'s diff shows the added tool as Gemini was sent it', added !== undefined && widened.patch.split('\n').includes(`+${j(added)}`) && widened.patch.split('\n').includes(`+${added.description}`), `${j(added)} · ${widened.patch}`)
    await turnOf({ toolList: [...firstTools, noteTool], effort: 'xhigh', system: systemOf(MEMORY_AFTER) }, warm, nextConversation)
    const drifted = await turnOf({ toolList: [...firstTools, noteTool], effort: 'xhigh', system: systemOf(MEMORY_AFTER, `${LAW} Cite the file you read.`) }, cold, nextConversation)
    const grown = String(drifted.body?.system_instruction ?? '').length - String(widened.body?.system_instruction ?? '').length
    check('a static system_instruction drift is named with the change in the instruction Gemini was sent, and nothing else', grown > 0 && drifted.receipt?.reason === `system prompt changed (+${grown} chars)` && j(blamed(drifted.receipt)) === j(['systemPromptChanged']), j({ grown, receipt: drifted.receipt }))

    console.log('── (p7) a fold on Gemini 4 sends the session\'s thinking_level, tools and system_instruction byte for byte ──')
    proof.hint('to fix, the fold\'s summary request is summarizeDirect in src/engine/compaction/fold/summarise.ts: it must carry the session\'s effort, tools and system prompt onto the same road and request')
    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)
    seedGeminiAiPlanSignIn(getAuthConfigHomeDir(), { accessToken: 'ya29.prefix-fold-access', expiresAtMs: Date.now() + 3_600_000, preferred: true })
    resetPromptCacheBreakDetection()
    const composed = composedOf(MEMORY_BEFORE)
    const appState = { toolPermissionContext: getEmptyToolPermissionContext(), sessionHooks: new Map(), tasks: {}, crewmateNameRegistry: new Map(), mcp: { clients: [], tools: [], commands: [], resources: {} }, effortValue: 'high' }
    const context: any = { abortController: new AbortController(), getAppState: () => appState, setAppState: () => {}, messages: [], startTurn: turnDoor, readFileState: new FileStateCache(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024), options: { tools: [tool], commands: [], mcpClients: [], engineModel: 'gemini-4-neon', maxThinkingTokens: 0, thinkingConfig: { type: 'adaptive' }, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [] } } }
    const ownerKey = String(rosterOwnerFromToolUseContext(context))
    const sessionTurn = async (messages: Message[]): Promise<{ minted: AssistantMessage[]; sent: Sent | undefined }> => {
      const before = sent.length
      const minted: AssistantMessage[] = []
      for await (const item of routedCallModel({ messages, systemPrompt: asSystemPrompt(appendSystemContext(composed, SYSTEM_CONTEXT, 'gemini-4-neon')), thinkingConfig: { type: 'adaptive' }, tools: [tool] as never, signal: context.abortController.signal, options: { model: 'gemini-4-neon', querySource: 'main_thread', effortValue: 'high', ownerKey, isNonInteractiveSession: true, hasAppendSystemPrompt: false, agents: [], mcpTools: [], getToolPermissionContext: async () => appState.toolPermissionContext } as never })) if (item.type === 'assistant') minted.push(item as AssistantMessage)
      return { minted, sent: sent.slice(before).at(-1) }
    }
    const foldAskOne = user('Check the parser.')
    script.push(() => answer('The parser checks passed.', warm))
    const sessionOne = await sessionTurn([foldAskOne])
    const foldAskTwo = user('Run the CLI next.')
    const sessionHistory = [foldAskOne, ...sessionOne.minted, foldAskTwo]
    script.push(() => answer('The CLI run is next.', warm))
    const sessionTwo = await sessionTurn(sessionHistory)
    recordSentRequest(ownerKey, sessionHistory)
    const foldSummary = 'Where Work Stands: The synthetic parser accepts quoted commas and its 14 checks passed. Preserve the test command and continue with CLI verification.'
    script.push(() => answer(foldSummary, cold))
    const foldFrom = sent.length
    let foldError: unknown
    let folded: Awaited<ReturnType<typeof foldConversation>> | undefined
    try {
      folded = await foldConversation([...sessionHistory, ...sessionTwo.minted], context, { systemPrompt: asSystemPrompt(composed), userContext: {}, systemContext: SYSTEM_CONTEXT, toolUseContext: context, forkContextMessages: [...sessionHistory, ...sessionTwo.minted] } as never, false)
    } catch (caught) {
      foldError = caught instanceof Error ? caught.message : String(caught)
    }
    const foldSent = sent.slice(foldFrom)
    const session = sessionTwo.sent?.body
    const fold = foldSent.at(-1)?.body
    check('the session and the fold each made one request on the plan\'s method, and the fold settled on its summary', sessionTwo.sent?.path === '/v1beta/interactions:createPerUserQuota' && foldSent.length === 1 && foldSent[0]?.path === '/v1beta/interactions:createPerUserQuota' && foldError === undefined && j(folded?.summaryMessages ?? []).includes('quoted commas'), j({ session: sessionTwo.sent?.path, fold: foldSent.map(entry => entry.path), error: foldError }))
    check('the fold\'s thinking_level is the session\'s', levelOf(session) === 'high' && levelOf(fold) === levelOf(session), j([levelOf(session), levelOf(fold)]))
    check('the fold\'s tools are the session\'s, byte for byte', session?.tools !== undefined && j(fold?.tools) === j(session.tools), j({ session: session?.tools, fold: fold?.tools }))
    check('the fold\'s system_instruction is the session\'s, byte for byte', typeof session?.system_instruction === 'string' && fold?.system_instruction === session.system_instruction, j({ session: session?.system_instruction, fold: fold?.system_instruction }))
    const lastModelAt = (session?.input ?? []).findLastIndex((step: { type: string }) => step.type === 'model_output')
    check('the session\'s steps through its last answer lead the fold\'s request unchanged', lastModelAt > 0 && j(fold?.input?.slice(0, lastModelAt + 1)) === j(session?.input?.slice(0, lastModelAt + 1)), j({ session: session?.input, fold: fold?.input }))
    for (let waited = 0; waited < 200 && recentCacheBreakReceipts().length === 0; waited++) await Bun.sleep(5)
    const foldReceipt = recentCacheBreakReceipts()[0]
    if (foldReceipt?.diffPath !== undefined) rmSync(foldReceipt.diffPath, { force: true })
    check('the detector holds the fold on the session\'s lane and finds nothing of the prefix changed', foldReceipt?.querySource === 'compact' && foldReceipt.lane === 'gemini' && foldReceipt.reason === UNCHANGED && foldReceipt.classes === undefined && foldReceipt.cacheReadPrev === 8_000, j(recentCacheBreakReceipts()))
  } finally {
    server.stop(true)
    delete process.env.MERCURY_GEMINI_API_BASE
    for (const name of Object.keys(GEMINI_AI_PLAN_SEED_ENV)) delete process.env[name]
  }
}
