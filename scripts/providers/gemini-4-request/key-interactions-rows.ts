import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { proofHome } from '../../lib/hermetic.ts'
import { geminiCallModel } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { __resetGeminiCatalogueForTest, refreshGeminiCatalogue } from '../../../src/models/roads/gemini/geminiCatalogue.ts'
import { buildGeminiInteractionsRequest, geminiAiPlanRoad, geminiKeyRoad } from '../../../src/models/roads/gemini/geminiInteractionsCodec.ts'
import { deferralWireFormFor } from '../../../src/models/roads/deferralWire.ts'
import { getUserAgent } from '../../../src/models/roads/requestHeaders.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import { IMAGE_ELIDED_TEXT } from '../../../src/engine/message-shapes/imageRequestFit.ts'
import { calculateUSDCost } from '../../../src/models/usage/modelCost.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../../src/models/roads/openaicompat/compatChatCallModel.ts'

type Check = (label: string, ok: boolean, detail?: string) => void
type Hit = { method: string; path: string; search: string; headers: Record<string, string>; body: any }
type Answer = (body: any) => Response

const KEY = 'AIzaFixtureGeminiKeyInteractions0000000'
const FOUR = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'] as const
const ALLOWED_LEVELS: Record<string, readonly string[]> = { neon: ['low', 'medium', 'high', 'xhigh'], hydrogen: ['low', 'medium', 'high', 'xhigh'], carbon: ['low', 'medium', 'high'], argon: ['low', 'medium', 'high'] }
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const JPEG = '/9j/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k='
const GIF = 'R0lGODdhAQABAJEAAAAAAP8AAP///wAAACH5BAkAAAMALAAAAAABAAEAAAICTAEAOw=='
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64')
const HEAVY = ['A', 'B'].map(letter => letter.repeat(11 * 1024 * 1024))
const j = (value: unknown): string => JSON.stringify(value)
const brief = (value: unknown): string => [[PNG, '<png>'], [JPEG, '<jpeg>'], [GIF, '<gif>'], [PDF, '<pdf>'], [HEAVY[0]!, '<heavy a>'], [HEAVY[1]!, '<heavy b>']].reduce((words, [data, name]) => words.replaceAll(data!, name!), j(value)).slice(0, 1200)

const frame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const stream = (events: Array<Record<string, unknown>>): Response => new Response(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const usage = (input: number, output: number, thought = 0, cached = 0) => ({ total_tokens: input + output + thought, total_input_tokens: input, total_cached_tokens: cached, total_output_tokens: output, total_thought_tokens: thought })
const textAnswer = (text: string, counted = usage(20, 2)): Answer => () => stream([
  { event_type: 'interaction.created', interaction: { id: 'v1_key', status: 'in_progress' } },
  { event_type: 'step.start', index: 0, step: { type: 'thought' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-answer' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'text', text } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_key', status: 'completed', usage: counted } },
])
const twoReads: Answer = () => stream([
  { event_type: 'interaction.created', interaction: { id: 'v1_reads', status: 'in_progress' } },
  { event_type: 'step.start', index: 0, step: { type: 'thought' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'sig-before-reads' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'function_call', id: 'call-a', name: 'Read', arguments: {}, signature: 'sig-first-call' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '{"file_path":"/work/a.png"}' } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'step.start', index: 2, step: { type: 'function_call', id: 'call-b', name: 'Read', arguments: {} } },
  { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '{"file_path":"/work/b.jpg"}' } },
  { event_type: 'step.stop', index: 2 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_reads', status: 'requires_action', usage: usage(40, 12) } },
])
const split = (events: Array<Record<string, unknown>>, size: number): Response => {
  const bytes = Buffer.from(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`)
  let at = 0
  return new Response(new ReadableStream({ pull(controller) { if (at >= bytes.length) controller.close(); else { controller.enqueue(bytes.subarray(at, at + size)); at += size } } }), { headers: { 'content-type': 'text/event-stream' } })
}
const LOOKUP = { type: 'function', name: 'mcp__fixture__lookup', description: 'mcp__fixture__lookup tool.', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }
const searched: Answer = () => split([
  { event_type: 'interaction.created', interaction: { id: 'v1_search', status: 'in_progress' } },
  { event_type: 'step.start', index: 0, step: { type: 'tool_search_call', id: 'ts-1' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'tool_search_call', arguments: { function_names: ['mcp__fixture__lookup'] }, signature: 'sig-search-call' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'tool_search_result', call_id: 'ts-1' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'tool_search_result', result: [LOOKUP], signature: 'sig-search-result' } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'step.start', index: 2, step: { type: 'function_call', id: 'fc-1', name: 'mcp__fixture__lookup', arguments: {}, signature: 'sig-function-call' } },
  { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '{"key":' } },
  { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '"x"}' } },
  { event_type: 'step.stop', index: 2 },
  { event_type: 'interaction.completed', interaction: { id: 'v1_search', status: 'requires_action', usage: usage(900, 20) } },
], 7)
const SEARCHED_STEPS = [
  { type: 'tool_search_call', id: 'ts-1', arguments: { function_names: ['mcp__fixture__lookup'] }, signature: 'sig-search-call' },
  { type: 'tool_search_result', call_id: 'ts-1', result: [LOOKUP], signature: 'sig-search-result' },
  { type: 'function_call', id: 'fc-1', name: 'mcp__fixture__lookup', arguments: { key: 'x' }, signature: 'sig-function-call' },
]
const nativeAnswer = (): Response => new Response(`data: ${j({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const live = (id: string) => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent', 'countTokens'], thinking: true })

const tool = (name: string, key: string) => ({ name, prompt: async () => `${name} tool.`, inputSchema: z.object({ [key]: z.string() }), inputJSONSchema: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] } })
const tools = [tool('Bash', 'command'), tool('Read', 'file_path')]
const mcpTool = (name: string, key: string) => ({ ...tool(`mcp__fixture__${name}`, key), isMcp: true, mcpInfo: { serverName: 'fixture', toolName: name } })
const searchable = [tool('ToolSearch', 'query'), { ...tool('Bash', 'command'), searchHint: 'Run one shell command.' }, tool('Read', 'file_path'), { ...mcpTool('lookup', 'key'), searchHint: 'Look up\n  one   key.' }, mcpTool('archive', 'path')]
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
const picture = (mediaType: string, data: string) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })
const seen = (id: string, words: string, ...media: unknown[]) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: words }, ...media] })
const inside = (id: string, words: string, ...media: Array<[string, string, string]>) => ({ type: 'function_result', call_id: id, name: 'Read', result: media.length ? [{ type: 'text', text: words }, ...media.map(([type, mime, data]) => ({ type, mime_type: mime, data }))] : words })
const besideItem = (type: string, mime: string, data: string) => ({ type, mime_type: mime, data })
type Ask = { effort?: string; thinking?: boolean; withTools?: boolean; pool?: unknown[]; maxOutput?: number }

export async function rows(check: Check): Promise<void> {
  const hits: Hit[] = []
  const script: Answer[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const url = new URL(req.url)
      const raw = await req.text()
      let body: any = raw
      try { body = JSON.parse(raw) } catch { body = raw }
      hits.push({ method: req.method, path: url.pathname, search: url.search, headers: Object.fromEntries(req.headers.entries()), body })
      if (req.method === 'GET' && url.pathname === '/v1beta/models') return Response.json({ models: [...FOUR.map(live), live('gemini-3.8-flash'), live('gemini-2.5-pro')] })
      if (req.method === 'POST' && url.pathname === '/v1beta/interactions') return (script.shift() ?? textAnswer('ok'))(body)
      if (req.method === 'POST' && /^\/v1beta\/models\/[^/]+:streamGenerateContent$/.test(url.pathname)) return nativeAnswer()
      return Response.json({ error: { code: 404, message: 'the stand-in serves no such method' } }, { status: 404 })
    },
  })
  const base = `http://127.0.0.1:${server.port}/v1beta`
  const saved = { base: process.env.MERCURY_GEMINI_API_BASE, key: process.env.GEMINI_API_KEY, scale: process.env.MERCURY_BUSY_RETRY_SCALE }
  const useKey = async (address: string): Promise<void> => {
    process.env.MERCURY_GEMINI_API_BASE = address
    process.env.GEMINI_API_KEY = KEY
    writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'api-key' }))
    __resetGeminiCatalogueForTest()
    await refreshGeminiCatalogue('api-key', { force: true })
  }
  const params = (model: string, messages: Message[], ask: Ask = {}): CompatCallModelParams => ({
    messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: ask.thinking === false ? { type: 'disabled' } : { type: 'adaptive' }, tools: (ask.pool ?? (ask.withTools ? tools : [])) as never, signal: new AbortController().signal,
    options: { model, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [], ...(ask.effort !== undefined ? { effortValue: ask.effort } : {}), ...(ask.maxOutput !== undefined ? { maxOutputTokensOverride: ask.maxOutput } : {}) } as never,
  }) as CompatCallModelParams
  const sentLog: Hit[] = []
  const send = async (model: string, messages: Message[], ask: Ask = {}): Promise<{ hits: Hit[]; body: any; answer: AssistantMessage[] }> => {
    const before = hits.length
    const answer: AssistantMessage[] = []
    for await (const item of geminiCallModel(params(model, messages, ask))) if (item.type === 'assistant') answer.push(item)
    const turn = hits.slice(before).filter(hit => hit.method === 'POST')
    sentLog.push(...turn)
    return { hits: turn, body: turn.at(-1)?.body ?? {}, answer }
  }
  const levelOf = (sent: { body: any }): string | undefined => sent.body.generation_config?.thinking_level
  const stampOf = (sent: { answer: AssistantMessage[] }) => (sent.answer.at(-1) as { effort?: { asked?: string; applied?: string } } | undefined)?.effort ?? {}
  const textOf = (answer: AssistantMessage[]): string => answer.filter(message => !message.isApiErrorMessage).flatMap(message => message.message.content).flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
  const errorOf = (answer: AssistantMessage[]): string => {
    const block = answer.find(message => message.isApiErrorMessage)?.message.content[0]
    return block?.type === 'text' ? block.text : ''
  }
  const rounds = async (model: string, results: (ids: string[]) => unknown[]): Promise<{ first: any; second: any }> => {
    script.push(twoReads)
    const opening = [user('Look at both.')]
    const asked = await send(model, opening, { effort: 'high', withTools: true })
    const ids = asked.answer.flatMap(message => message.message.content).filter(block => block.type === 'tool_use').map(block => (block as { id: string }).id)
    const told = await send(model, [...opening, ...asked.answer, user(results(ids))], { effort: 'high', withTools: true })
    return { first: asked.body, second: told.body }
  }
  const twoPictures = (ids: string[]): unknown[] => [seen(ids[0]!, 'a.png', picture('image/png', PNG)), seen(ids[1]!, 'b.jpg', picture('image/jpeg', JPEG))]
  const afterCalls = (body: any): unknown[] => (body.input ?? []).slice((body.input ?? []).findLastIndex((step: { type?: string }) => step.type === 'function_call') + 1)
  try {
    process.env.MERCURY_BUSY_RETRY_SCALE = '0.005'
    await useKey(base)
    console.log('── the public Gemini API with a key: a Gemini 4 model goes out on the Interactions API ──')
    for (const model of FOUR) {
      const sent = await send(model, [user('Say hello.')])
      const hit = sent.hits[0]
      check(`API key ${model} on Google's address: one POST to /v1beta/interactions, the key in x-goog-api-key, no bearer and no key in the address`, sent.hits.length === 1 && hit?.path === '/v1beta/interactions' && hit.search === '' && hit.headers['x-goog-api-key'] === KEY && hit.headers.authorization === undefined && !hit.search.includes(KEY), j(sent.hits.map(seenHit => [seenHit.method, seenHit.path, seenHit.search, seenHit.headers['x-goog-api-key'] !== undefined, seenHit.headers.authorization])))
      check(`…${model}: the body is stateless and whole: store false, stream true, the model's own id, the system instruction, and the words as the last user_input step, with no stored-turn id and no generateContent field`, sent.body.store === false && sent.body.stream === true && sent.body.model === model && typeof sent.body.system_instruction === 'string' && sent.body.system_instruction.includes('Only answer the request.') && j(sent.body.input?.at(-1)) === j({ type: 'user_input', content: [{ type: 'text', text: 'Say hello.' }] }) && sent.body.previous_interaction_id === undefined && sent.body.contents === undefined && sent.body.generationConfig === undefined, brief(sent.body))
      check(`…${model}: the answer arrives and the turn is recorded for replay`, textOf(sent.answer) === 'ok' && sent.answer.at(-1)?.geminiProviderTurn?.wire === 'interactions', j(sent.answer.map(message => message.message.content)))
    }
    const headers = sentLog[0]?.headers ?? {}
    check('it asks for an event stream, sends JSON and the product\'s own User-Agent, as the generateContent key road did', headers.accept === 'text/event-stream' && headers['content-type'] === 'application/json' && headers['user-agent'] === getUserAgent(), j(headers))
    for (const other of ['gemini-3.8-flash', 'gemini-2.5-pro', 'gemini-4-unlisted', 'gemini-4-hydrogen-sonar']) {
      const sent = await send(other, [user('Say hello.')])
      check(`API key ${other}, not one of the four: generateContent as before (POST /v1beta/models/${other}:streamGenerateContent?alt=sse, the key in x-goog-api-key)`, sent.hits.length === 1 && sent.hits[0]?.path === `/v1beta/models/${other}:streamGenerateContent` && sent.hits[0].search === '?alt=sse' && sent.hits[0].headers['x-goog-api-key'] === KEY && Array.isArray(sent.body.contents), j(sent.hits.map(hit => [hit.path, hit.search])))
    }
    const urls: string[] = []
    const stub = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
      return stub(input, init)
    }) as typeof fetch
    try {
      await useKey('https://gemini.fixture.invalid/v1beta')
      urls.length = 0
      await send('gemini-4-hydrogen', [user('Say hello.')])
      check('a configured base that is not Google\'s keeps generateContent for gemini-4-hydrogen with a key', urls.length === 1 && urls[0] === 'https://gemini.fixture.invalid/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse', j(urls))
    } finally {
      globalThis.fetch = stub
    }
    await useKey(base)

    console.log('── the effort words: thinking_level carries a level only the model\'s own page lists ──')
    for (const model of FOUR) {
      const family = /^gemini-4-([a-z]+)$/.exec(model)![1]!
      const four = ALLOWED_LEVELS[family]!.includes('xhigh')
      const sent: Record<string, Awaited<ReturnType<typeof send>>> = {}
      for (const word of ['none', 'low', 'medium', 'high', 'xhigh', 'max']) sent[word] = await send(model, [user('Say hello.')], word === 'none' ? {} : { effort: word })
      const off = await send(model, [user('Say hello.')], { effort: 'xhigh', thinking: false })
      const top = four ? 'xhigh' : 'high'
      check(`API key ${model}: low, medium and high go out as thinking_level low, medium and high; xhigh and max as ${top}; no word sends no level; thinking switched off sends low`, levelOf(sent.low!) === 'low' && levelOf(sent.medium!) === 'medium' && levelOf(sent.high!) === 'high' && levelOf(sent.xhigh!) === top && levelOf(sent.max!) === top && levelOf(sent.none!) === undefined && sent.none!.body.generation_config !== undefined && levelOf(off) === 'low', j(['low', 'medium', 'high', 'xhigh', 'max', 'none'].map(word => levelOf(sent[word]!)).concat([levelOf(off) ?? 'none'])))
      check(`…${model}: the turn is stamped asked xhigh, applied ${top}`, stampOf(sent.xhigh!).asked === 'xhigh' && stampOf(sent.xhigh!).applied === top && stampOf(sent.max!).applied === top, j([stampOf(sent.xhigh!), stampOf(sent.max!)]))
    }
    for (const model of FOUR) check(`the key road and the plan road give ${model} the same levels and output ceiling wherever both serve it`, geminiAiPlanRoad(model).levels.length === 0 || (j(geminiKeyRoad(model)?.levels) === j(geminiAiPlanRoad(model).levels) && geminiKeyRoad(model)?.outputCeiling === geminiAiPlanRoad(model).outputCeiling), j([geminiKeyRoad(model), geminiAiPlanRoad(model)]))

    console.log('── the output ceiling: none unasked, one 65,536 segment at most ──')
    for (const model of FOUR) {
      const unasked = await send(model, [user('Say hello.')], { effort: 'high' })
      const large = await send(model, [user('Say hello.')], { effort: 'high', maxOutput: 200_000 })
      const small = await send(model, [user('Say hello.')], { effort: 'high', maxOutput: 4_096 })
      check(`API key ${model}: no max_output_tokens unasked (Google's own 65,536 governs), a larger ask goes out as 65,536 and a smaller one as asked`, unasked.body.generation_config?.max_output_tokens === undefined && large.body.generation_config?.max_output_tokens === 65_536 && small.body.generation_config?.max_output_tokens === 4_096, j([unasked.body.generation_config, large.body.generation_config, small.body.generation_config]))
    }

    console.log('── what a tool returns for the eye rides inside its own function_result on Hydrogen and Neon ──')
    const insideBoth = j([inside('call-a', 'a.png', ['image', 'image/png', PNG]), inside('call-b', 'b.jpg', ['image', 'image/jpeg', JPEG])])
    for (const model of ['gemini-4-hydrogen', 'gemini-4-neon']) {
      const { second } = await rounds(model, twoPictures)
      check(`${model}: two parallel Reads that each return a picture go back as two function_result steps, each picture inside the result of the call that made it, and none beside`, j(afterCalls(second)) === insideBoth, brief(afterCalls(second)))
      check(`…${model}: the signed thought and both calls go back as Google streamed them, the signature on the first call only`, j(second.input.slice(1, 4)) === j([{ type: 'thought', signature: 'sig-before-reads' }, { type: 'function_call', id: 'call-a', name: 'Read', arguments: { file_path: '/work/a.png' }, signature: 'sig-first-call' }, { type: 'function_call', id: 'call-b', name: 'Read', arguments: { file_path: '/work/b.jpg' } }]), brief(second.input))
      const swapped = await rounds(model, ids => twoPictures(ids).reverse())
      check(`…${model}: results that arrive in the other order keep the order of the calls, each picture inside the result of the call that made it`, j(afterCalls(swapped.second)) === insideBoth, brief(afterCalls(swapped.second)))
    }
    const papers = await rounds('gemini-4-hydrogen', ids => [seen(ids[0]!, 'a.pdf', { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: PDF } }), seen(ids[1]!, 'c.gif', picture('image/gif', GIF))])
    check('gemini-4-hydrogen: a PDF rides inside as a document, and a GIF, which its page does not list, stays beside in the user_input after the results', j(afterCalls(papers.second)) === j([inside('call-a', 'a.pdf', ['document', 'application/pdf', PDF]), inside('call-b', 'c.gif'), { type: 'user_input', content: [besideItem('image', 'image/gif', GIF)] }]), brief(afterCalls(papers.second)))
    const heavy = await rounds('gemini-4-hydrogen', ids => [seen(ids[0]!, 'a.png', picture('image/png', HEAVY[0]!)), seen(ids[1]!, 'b.png', picture('image/png', HEAVY[1]!))])
    check('gemini-4-hydrogen: a body over the 20 MiB limit drops its oldest picture as before, and the note that says so sits beside the results, never inside one', j(afterCalls(heavy.second)) === j([inside('call-a', 'a.png'), inside('call-b', 'b.png', ['image', 'image/png', HEAVY[1]!]), { type: 'user_input', content: [{ type: 'text', text: IMAGE_ELIDED_TEXT }] }]), brief(afterCalls(heavy.second)))
    for (const model of ['gemini-4-carbon', 'gemini-4-argon']) {
      const { second } = await rounds(model, twoPictures)
      check(`${model} with a key keeps the pictures beside the results, as before (only Hydrogen's and Neon's guides ask for them inside)`, j(afterCalls(second)) === j([inside('call-a', 'a.png'), inside('call-b', 'b.jpg'), { type: 'user_input', content: [besideItem('image', 'image/png', PNG), besideItem('image', 'image/jpeg', JPEG)] }]), brief(afterCalls(second)))
    }

    console.log('── caching: each request begins with the one before it, and what Google reports as cached is counted and priced ──')
    const fixedOf = (body: any): string => j([body.system_instruction, body.tools, body.generation_config])
    const beginsWith = (later: any, earlier: any): boolean => later.input.length > earlier.input.length && j(later.input.slice(0, earlier.input.length)) === j(earlier.input) && fixedOf(later) === fixedOf(earlier)
    for (const [model, fresh, cached, out] of [['gemini-4-hydrogen', 1.5, 0.075, 7.5], ['gemini-4-neon', 3, 0.15, 15]] as const) {
      script.push(twoReads, textAnswer('seen', usage(7_659, 9, 30, 5_220)))
      const opening = [user('Look at both.')]
      const one = await send(model, opening, { effort: 'high', withTools: true })
      const ids = one.answer.flatMap(message => message.message.content).filter(block => block.type === 'tool_use').map(block => (block as { id: string }).id)
      const two = await send(model, [...opening, ...one.answer, user(twoPictures(ids))], { effort: 'high', withTools: true })
      const three = await send(model, [...opening, ...one.answer, user(twoPictures(ids)), ...two.answer, user('And the next one?')], { effort: 'high', withTools: true })
      check(`API key ${model}: each request of a conversation begins with the one before it — the system instruction, the tools, the configuration and every earlier step byte for byte, the pictures included`, beginsWith(two.body, one.body) && beginsWith(three.body, two.body) && Array.isArray(one.body.tools) && one.body.tools.length === 2, brief([fixedOf(one.body) === fixedOf(three.body), one.body.input.length, two.body.input.length, three.body.input.length]))
      const counted = two.answer.at(-1)?.message.usage as { input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number } | undefined
      check(`API key ${model}: of 7,659 input tokens Google reports 5,220 cached (total_cached_tokens): 2,439 count as fresh input, 5,220 as cache reads, and the thought tokens count once, as output`, counted?.input_tokens === 2_439 && counted.cache_read_input_tokens === 5_220 && counted.output_tokens === 39, j(counted))
      const priced = calculateUSDCost(model, counted as never)
      check(`API key ${model}: that turn is priced at $${fresh} a million fresh, $${cached} cached and $${out} out`, Math.abs(priced - (2_439 * fresh + 5_220 * cached + 39 * out) / 1e6) < 1e-12, String(priced))
    }

    console.log('── tool search: deferred tools ride marked behind Google\'s own tool_search, and finding one changes no byte of the tools ──')
    const opening = [user('Look up x in the archive.')]
    script.push(searched, textAnswer('x is 42.'), textAnswer('Done.'))
    const found = await send('gemini-4-hydrogen', opening, { effort: 'high', pool: searchable })
    const declared = found.body.tools as Array<Record<string, unknown>> | undefined
    const definition = (name: string, key: string, marks: Record<string, unknown> = {}) => ({ type: 'function', name, description: `${name} tool.`, parameters: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] }, ...marks })
    check('turn one declares one bare tool_search, then the deferred MCP tools by name with their full parameters and defer_loading, then the core tools in their own order, unmarked; Mercury\'s own ToolSearch is not declared', j(declared?.map(({ short_description: _, ...rest }) => rest)) === j([{ type: 'tool_search' }, definition('mcp__fixture__archive', 'path', { defer_loading: true }), definition('mcp__fixture__lookup', 'key', { defer_loading: true }), definition('Bash', 'command'), definition('Read', 'file_path')]), brief(declared))
    check('a deferred tool with an authored search hint carries it as short_description, its whitespace folded; a deferred tool without one, and a core tool with one, carry none', j(declared) === j([{ type: 'tool_search' }, definition('mcp__fixture__archive', 'path', { defer_loading: true }), definition('mcp__fixture__lookup', 'key', { defer_loading: true, short_description: 'Look up one key.' }), definition('Bash', 'command'), definition('Read', 'file_path')]), brief(declared))
    const uses = found.answer.flatMap(message => message.message.content).filter(block => block.type === 'tool_use')
    check('the search Google ran inside the request becomes no tool call; only the function_call does, under Google\'s id with its streamed arguments whole', uses.length === 1 && uses[0]?.type === 'tool_use' && uses[0].id === 'fc-1' && uses[0].name === 'mcp__fixture__lookup' && j(uses[0].input) === j({ key: 'x' }) && found.answer.at(-1)?.message.stop_reason === 'tool_use', j(uses))
    check('the turn is recorded as Google streamed it across split bytes: the search call and its result with their own signatures, then the signed function_call', j(found.answer.at(-1)?.geminiProviderTurn?.parts) === j(SEARCHED_STEPS), j(found.answer.at(-1)?.geminiProviderTurn?.parts))
    const resulted = [...opening, ...found.answer, user([{ type: 'tool_result', tool_use_id: 'fc-1', content: '42' }])]
    const answered = await send('gemini-4-hydrogen', resulted, { effort: 'high', pool: searchable })
    check('turn two carries the tools byte for byte as turn one did, with the same system instruction and configuration', j(answered.body.tools) === j(found.body.tools) && answered.body.system_instruction === found.body.system_instruction && j(answered.body.generation_config) === j(found.body.generation_config), brief([answered.body.tools, found.body.tools]))
    check('…and replays every step of turn one unchanged, each signature its own, then the function_result', j(answered.body.input) === j([...found.body.input, ...SEARCHED_STEPS, { type: 'function_result', call_id: 'fc-1', name: 'mcp__fixture__lookup', result: '42' }]), brief(answered.body.input))
    const followed = await send('gemini-4-hydrogen', [...resulted, ...answered.answer, user('Thanks.')], { effort: 'high', pool: searchable })
    check('turn three begins with turn two whole, and its tools, system instruction and configuration are still those of turn one', j(followed.body.input.slice(0, answered.body.input.length)) === j(answered.body.input) && j(followed.body.tools) === j(found.body.tools) && followed.body.system_instruction === found.body.system_instruction && textOf(followed.answer) === 'Done.', brief(followed.body.input.slice(answered.body.input.length)))
    const unsearched = buildGeminiInteractionsRequest({ model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Look up x in the archive.' }, { role: 'assistant', content: '', tool_calls: [{ id: 'fc-1', type: 'function', function: { name: 'mcp__fixture__lookup', arguments: '{"key":"x"}' } }] }] }, found.answer, geminiKeyRoad('gemini-4-hydrogen')!)
    check('a request that declares no tool_search never replays a search step: the recorded turn falls back to its plain call with the validator skip', !j(unsearched.input).includes('tool_search') && unsearched.input.some(step => step.type === 'function_call' && step.signature === 'skip_thought_signature_validator'), brief(unsearched.input))
    check('the deferral wire is gemini-native only for the four on a key at Google\'s address', FOUR.every(model => deferralWireFormFor(model).form === 'gemini-native') && deferralWireFormFor('gemini-3.8-flash').form === 'text' && deferralWireFormFor('gemini-4-hydrogen-sonar').form === 'text', j([...FOUR, 'gemini-3.8-flash', 'gemini-4-hydrogen-sonar'].map(model => deferralWireFormFor(model))))
    const older = await send('gemini-3.8-flash', [user('Look up x in the archive.')], { effort: 'high', pool: searchable })
    const olderNames = ((older.body.tools?.[0]?.functionDeclarations ?? []) as Array<{ name: string }>).map(declaration => declaration.name)
    check('gemini-3.8-flash with the same key keeps client-side discovery on generateContent: ToolSearch declared, the deferred MCP tools left out', j(olderNames) === j(['ToolSearch', 'Bash', 'Read']) && older.hits[0]?.path === '/v1beta/models/gemini-3.8-flash:streamGenerateContent', j(olderNames))
    process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
    check('a configured base that is not Google\'s keeps the text form for gemini-4-hydrogen', deferralWireFormFor('gemini-4-hydrogen').form === 'text', j(deferralWireFormFor('gemini-4-hydrogen')))
    process.env.MERCURY_GEMINI_API_BASE = base
    writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, preferredSource: 'plan', plan: { tokens: { accessToken: 'ya29.plan-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 }, projectId: 'project-fixture-123' } }))
    check('the Google sign-in keeps the text form for gemini-4-hydrogen, though a key is also set', deferralWireFormFor('gemini-4-hydrogen').form === 'text', j(deferralWireFormFor('gemini-4-hydrogen')))
    await useKey(base)

    console.log('── a refusal on the key road reads as the key road\'s, never the plan\'s ──')
    script.push(() => Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }] } }, { status: 400 }))
    const refused = await send('gemini-4-hydrogen', [user('Say hello.')])
    check('a refused key ends the turn on one error row that names no plan and never shows the key', errorOf(refused.answer) !== '' && !errorOf(refused.answer).includes('AI Ultra') && !j(refused.answer).includes(KEY), errorOf(refused.answer))
    script.push(() => new Response(null, { status: 307, headers: { location: 'https://elsewhere.invalid/v1beta/interactions' } }))
    const moved = await send('gemini-4-hydrogen', [user('Say hello.')])
    check('a redirect is not followed: the turn ends saying so and naming MERCURY_GEMINI_API_BASE, and the key went nowhere else', moved.hits.length === 1 && errorOf(moved.answer).includes('redirect (HTTP 307)') && errorOf(moved.answer).includes('MERCURY_GEMINI_API_BASE'), errorOf(moved.answer))

    console.log('── what no request carried ──')
    const interactions = sentLog.filter(hit => hit.path === '/v1beta/interactions')
    const strays = interactions.filter(hit => {
      const config = (hit.body.generation_config ?? {}) as Record<string, unknown>
      const family = /^gemini-4-([a-z]+)$/.exec(String(hit.body.model))?.[1] ?? ''
      return Object.keys(hit.body).some(name => !['model', 'input', 'stream', 'store', 'system_instruction', 'tools', 'generation_config'].includes(name)) || Object.keys(config).some(name => !['max_output_tokens', 'thinking_level', 'tool_choice'].includes(name)) || (config.thinking_level !== undefined && !(ALLOWED_LEVELS[family] ?? []).includes(String(config.thinking_level)))
    })
    check(`of ${interactions.length} Interactions requests on the key road, none carries a field the create reference does not list, a stored-turn id, thought summaries nobody asked for, or a level its model's page does not list`, interactions.length >= 60 && strays.length === 0, brief(strays.slice(0, 2).map(hit => hit.body)))
    check(`…and each ends on a user_input or function_result step, never on a model step`, interactions.every(hit => ['user_input', 'function_result'].includes(String(hit.body.input?.at(-1)?.type))), brief(interactions.map(hit => hit.body.input?.at(-1)?.type)))
  } finally {
    script.length = 0
    server.stop(true)
    for (const [name, value] of [['MERCURY_GEMINI_API_BASE', saved.base], ['GEMINI_API_KEY', saved.key], ['MERCURY_BUSY_RETRY_SCALE', saved.scale]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
