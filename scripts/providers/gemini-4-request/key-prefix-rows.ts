import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { proofHome } from '../../lib/hermetic.ts'
import { geminiCallModel } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { __resetGeminiCatalogueForTest, refreshGeminiCatalogue } from '../../../src/models/roads/gemini/geminiCatalogue.ts'
import { geminiKeyInteractionsRoad } from '../../../src/models/roads/gemini/geminiAccounts.ts'
import { geminiKeyRoad } from '../../../src/models/roads/gemini/geminiInteractionsCodec.ts'
import { geminiPrefixDiscipline } from '../../../src/models/roads/gemini/geminiPrefix.ts'
import { recentCacheBreakReceipts, resetPromptCacheBreakDetection } from '../../../src/engine/requests/promptCacheBreakDetection.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import type { CompatCallModelParams } from '../../../src/models/roads/openaicompat/compatChatCallModel.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn } from '../gemini-ai-plan/seed.ts'

type Check = (label: string, ok: boolean, detail?: string) => void
type Hit = { path: string; headers: Record<string, string>; body: any }
type Receipt = ReturnType<typeof recentCacheBreakReceipts>[number]
type Turn = { body: any; path: string; headers: Record<string, string>; answer: AssistantMessage[]; receipt: Receipt | undefined; patch: string }

const KEY = 'AIzaPrefixFixtureKey000000000000000000'
const UNCHANGED = 'likely server-side (prompt unchanged, <5min gap)'
const WARM = { input: 9_000, cached: 8_000 }
const COLD = { input: 9_000, cached: 0 }
const j = (value: unknown): string => JSON.stringify(value) ?? String(value)
const frame = (event: Record<string, unknown>): string => `event: ${String(event.event_type)}\ndata: ${JSON.stringify(event)}\n\n`
const stream = (events: Array<Record<string, unknown>>): Response => new Response(`${events.map(frame).join('')}event: done\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const completed = (usage: typeof WARM, status = 'completed') => ({ event_type: 'interaction.completed', interaction: { id: 'v1_prefix', status, usage: { total_input_tokens: usage.input, total_cached_tokens: usage.cached, total_output_tokens: 2, total_thought_tokens: 0 } } })
const answer = (usage: typeof WARM): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'kept' } },
  { event_type: 'step.stop', index: 0 },
  completed(usage),
])
const searched = (usage: typeof WARM): Response => stream([
  { event_type: 'step.start', index: 0, step: { type: 'tool_search_call', id: 'ts-1' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'tool_search_call', arguments: { function_names: ['mcp__fixture__lookup'] }, signature: 'sig-search-call' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'tool_search_result', call_id: 'ts-1' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'tool_search_result', result: [{ type: 'function', name: 'mcp__fixture__lookup', parameters: { type: 'object' } }], signature: 'sig-search-result' } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'step.start', index: 2, step: { type: 'function_call', id: 'fc-1', name: 'mcp__fixture__lookup', arguments: {}, signature: 'sig-function-call' } },
  { event_type: 'step.delta', index: 2, delta: { type: 'arguments_delta', arguments: '{"key":"x"}' } },
  { event_type: 'step.stop', index: 2 },
  completed(usage, 'requires_action'),
])
const native = (usage: typeof WARM): Response => new Response(`data: ${j({ candidates: [{ content: { role: 'model', parts: [{ text: 'kept' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: usage.input, cachedContentTokenCount: usage.cached, candidatesTokenCount: 2 } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
const live = (id: string) => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent', 'countTokens'], thinking: true })
const tool = (name: string, key: string, more: Record<string, unknown> = {}) => ({ name, prompt: async () => `${name} tool.`, inputSchema: z.object({ [key]: z.string() }), inputJSONSchema: { type: 'object', properties: { [key]: { type: 'string' } }, required: [key] }, ...more })
const mcp = (name: string, key: string, more: Record<string, unknown> = {}) => tool(`mcp__fixture__${name}`, key, { isMcp: true, mcpInfo: { serverName: 'fixture', toolName: name }, ...more })
const user = (content: unknown): Message => ({ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content } }) as Message
const POOL = [tool('ToolSearch', 'query'), tool('Bash', 'command', { searchHint: 'Run one shell command.' }), tool('Read', 'file_path'), mcp('lookup', 'key', { searchHint: 'Look up one key.' }), mcp('archive', 'path')]
const RETOLD = POOL.map(entry => (entry.name === 'mcp__fixture__lookup' ? { ...entry, searchHint: 'Look up one key, fast.' } : entry))
const WIDER = [...RETOLD, tool('Grep', 'pattern'), mcp('note', 'text')]
const blamed = (receipt: Receipt | undefined): string[] => Object.entries(receipt?.classes ?? {}).flatMap(([name, value]) => (value === true ? [name] : []))
const entryOf = (body: any, name: string): unknown => body?.tools?.find((declared: { name?: string; type?: string }) => (declared.name ?? declared.type) === name)
const lines = (patch: string): string[] => patch.split('\n')

export async function rows(check: Check): Promise<void> {
  const hits: Hit[] = []
  const script: Array<() => Response> = []
  let usage = WARM
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const url = new URL(req.url)
      const raw = await req.text()
      let body: any = raw
      try { body = JSON.parse(raw) } catch { body = raw }
      if (req.method === 'GET' && url.pathname === '/v1beta/models') return Response.json({ models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash'].map(live) })
      hits.push({ path: url.pathname, headers: Object.fromEntries(req.headers.entries()), body })
      if (url.pathname === '/v1beta/interactions' || url.pathname === '/v1beta/interactions:createPerUserQuota') return (script.shift() ?? (() => answer(usage)))()
      if (/^\/v1beta\/models\/[^/]+:streamGenerateContent$/.test(url.pathname)) return native(usage)
      return Response.json({ error: { code: 404, message: 'the stand-in serves no such method' } }, { status: 404 })
    },
  })
  const base = `http://127.0.0.1:${server.port}/v1beta`
  const saved = { base: process.env.MERCURY_GEMINI_API_BASE, key: process.env.GEMINI_API_KEY }
  const useSource = async (auth: Record<string, unknown>): Promise<void> => {
    process.env.MERCURY_GEMINI_API_BASE = base
    process.env.GEMINI_API_KEY = KEY
    writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({ version: 1, ...auth }), { mode: 0o600 })
    __resetGeminiCatalogueForTest()
    if (auth.preferredSource === 'api-key') await refreshGeminiCatalogue('api-key', { force: true })
  }
  const turn = async (model: string, messages: Message[], pool: unknown[], effort: string, warmth: typeof WARM, reply?: (usage: typeof WARM) => Response): Promise<Turn> => {
    const before = recentCacheBreakReceipts().length
    const from = hits.length
    usage = warmth
    if (reply) script.push(() => reply(warmth))
    const out: AssistantMessage[] = []
    const params = {
      messages, systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: { type: 'adaptive' }, tools: pool as never, signal: new AbortController().signal,
      options: { model, effortValue: effort, querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] } as never,
    } as CompatCallModelParams
    for await (const item of geminiCallModel(params)) if (item.type === 'assistant') out.push(item)
    for (let waited = 0; waited < 200 && warmth.cached === 0 && recentCacheBreakReceipts().length === before; waited++) await Bun.sleep(5)
    const receipt = recentCacheBreakReceipts()[before]
    const patch = receipt?.diffPath !== undefined ? readFileSync(receipt.diffPath, 'utf8') : ''
    if (receipt?.diffPath !== undefined) rmSync(receipt.diffPath, { force: true })
    const sent = hits.slice(from).at(-1)
    return { body: sent?.body, path: sent?.path ?? '', headers: sent?.headers ?? {}, answer: out, receipt, patch }
  }
  const prefixOf = (body: any): string => j([body?.generation_config?.thinking_level, body?.tools, body?.system_instruction])
  try {
    console.log('── the cache-break detector holds the key road\'s own prefix: tool_search, the deferred and the core tools as sent, system_instruction and thinking_level ──')
    await useSource({ preferredSource: 'api-key' })
    resetPromptCacheBreakDetection()
    const opening = [user('Look up x in the archive.')]
    const one = await turn('gemini-4-hydrogen', opening, POOL, 'high', WARM, searched)
    const resulted = [...opening, ...one.answer, user([{ type: 'tool_result', tool_use_id: 'fc-1', content: '42' }])]
    const two = await turn('gemini-4-hydrogen', resulted, POOL, 'high', COLD)
    const names = (body: any): string[] => (body?.tools ?? []).map((declared: { name?: string; type?: string }) => declared.name ?? declared.type)
    check('two HTTP turns on the key road, the second replaying Google\'s tool search: both send the same tool_search, deferred and core tools, system_instruction and thinking_level, and the detector, holding each turn as sent, finds nothing changed between them', one.path === '/v1beta/interactions' && j(names(one.body)) === j(['tool_search', 'mcp__fixture__archive', 'mcp__fixture__lookup', 'Bash', 'Read']) && prefixOf(two.body) === prefixOf(one.body) && j(two.body.input).includes('sig-search-result') && two.receipt?.reason === UNCHANGED && two.receipt.classes === undefined && two.receipt.lane === 'gemini', j({ tools: names(one.body), same: prefixOf(two.body) === prefixOf(one.body), receipt: two.receipt }))
    const going = [...resulted, ...two.answer, user('Next.')]
    await turn('gemini-4-hydrogen', going, POOL, 'high', WARM)
    const lowered = await turn('gemini-4-hydrogen', going, POOL, 'low', COLD)
    check('an effort change on the key road changes the receipt, named by the levels the wire carried and nothing else', lowered.body?.generation_config?.thinking_level === 'low' && lowered.receipt?.reason === 'effort changed (high → low)' && j(blamed(lowered.receipt)) === j(['effortChanged']), j(lowered.receipt))
    const before = await turn('gemini-4-hydrogen', going, POOL, 'low', WARM)
    const retold = await turn('gemini-4-hydrogen', going, RETOLD, 'low', COLD)
    const was = entryOf(before.body, 'mcp__fixture__lookup')
    const now = entryOf(retold.body, 'mcp__fixture__lookup') as { short_description?: string; defer_loading?: boolean } | undefined
    check('a deferred tool\'s new search hint is blamed on the tools alone, and the receipt\'s diff shows that tool before and after exactly as the two requests sent it, defer_loading and short_description included', now?.short_description === 'Look up one key, fast.' && now.defer_loading === true && j(blamed(retold.receipt)) === j(['toolSchemasChanged']) && j(retold.receipt?.classes?.addedTools) === '[]' && lines(retold.patch).includes(`-${j(was)}`) && lines(retold.patch).includes(`+${j(now)}`), `${j(retold.receipt)} · ${retold.patch}`)
    await turn('gemini-4-hydrogen', going, RETOLD, 'low', WARM)
    const widened = await turn('gemini-4-hydrogen', going, WIDER, 'low', COLD)
    const note = entryOf(widened.body, 'mcp__fixture__note') as { defer_loading?: boolean } | undefined
    check('a deferred tool added mid-conversation is named alone, and the diff shows it exactly as sent, marked and in name order among the deferred; the core tool added with it waits behind the conversation\'s roster, in neither the request nor the receipt', j(names(widened.body)) === j(['tool_search', 'mcp__fixture__archive', 'mcp__fixture__lookup', 'mcp__fixture__note', 'Bash', 'Read']) && note?.defer_loading === true && j(widened.receipt?.classes?.addedTools) === j(['mcp__fixture__note']) && lines(widened.patch).includes(`+${j(note)}`) && !widened.patch.includes('### Grep'), `${j(names(widened.body))} · ${j(widened.receipt)}`)

    console.log('── the same model id on the AI Ultra plan keeps the quota road\'s tool policy, in the wire and in the detector ──')
    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)
    await useSource({})
    seedGeminiAiPlanSignIn(proofHome, { accessToken: 'ya29.prefix-plan-access', expiresAtMs: Date.now() + 3_600_000, preferred: true })
    resetPromptCacheBreakDetection()
    const planned = await turn('gemini-4-neon', [user('Start the work.')], POOL, 'high', WARM)
    const planWider = await turn('gemini-4-neon', [user('Start the work.')], WIDER, 'high', COLD)
    const planGrep = entryOf(planWider.body, 'Grep')
    check('gemini-4-neon on the plan goes to interactions:createPerUserQuota with its bearer and declares no tool_search and no deferred tool: Mercury\'s ToolSearch rides as a plain function', planned.path === '/v1beta/interactions:createPerUserQuota' && planned.headers.authorization === 'Bearer ya29.prefix-plan-access' && planned.headers['x-goog-api-key'] === undefined && j(names(planned.body)) === j(['ToolSearch', 'Bash', 'Read']) && !j(planned.body.tools).includes('defer_loading'), j({ path: planned.path, tools: names(planned.body) }))
    check('…and the detector holds the plan\'s own tools: an added core tool is named and its diff line is the plain entry the plan sent', j(planWider.receipt?.classes?.addedTools) === j(['Grep']) && lines(planWider.patch).includes(`+${j(planGrep)}`) && !planWider.patch.includes('defer_loading'), `${j(planWider.receipt)} · ${planWider.patch}`)
    for (const name of Object.keys(GEMINI_AI_PLAN_SEED_ENV)) delete process.env[name]

    console.log('── no other road takes the key road\'s projection ──')
    const generic = async (label: string, model: string): Promise<void> => {
      resetPromptCacheBreakDetection()
      await turn(model, [user('Start the work.')], POOL, 'high', WARM)
      const grown = await turn(model, [user('Start the work.')], WIDER, 'high', COLD)
      check(`${label}: generateContent, and the detector names the added tool from Mercury's own schema, never an Interactions function entry`, /:streamGenerateContent$/.test(grown.path) && (grown.receipt?.classes?.addedTools ?? []).includes('Grep') && !grown.patch.includes('{"type":"function"') && !grown.patch.includes('tool_search'), `${grown.path} · ${j(grown.receipt)}`)
    }
    await useSource({ preferredSource: 'api-key' })
    await generic('the same key with gemini-3.8-flash', 'gemini-3.8-flash')
    await useSource({ preferredSource: 'oauth', client: { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' }, tokens: { accessToken: 'fixture-oauth-access', refreshToken: 'fixture-refresh', accessTokenExpiresAtMs: Date.now() + 3_600_000 } })
    await generic('a Google account sign-in with gemini-4-hydrogen', 'gemini-4-hydrogen')
    await useSource({ preferredSource: 'api-key' })
    process.env.MERCURY_GEMINI_API_BASE = 'https://gemini.fixture.invalid/v1beta'
    check('a configured base that is not Google\'s gives gemini-4-hydrogen no key road, and the projection refuses that address', geminiKeyInteractionsRoad('gemini-4-hydrogen') === undefined && geminiPrefixDiscipline({ model: 'gemini-4-hydrogen', url: 'https://gemini.fixture.invalid/v1beta/interactions' }, geminiKeyRoad('gemini-4-hydrogen')!) === undefined)
  } finally {
    server.stop(true)
    for (const name of Object.keys(GEMINI_AI_PLAN_SEED_ENV)) delete process.env[name]
    for (const [name, value] of [['MERCURY_GEMINI_API_BASE', saved.base], ['GEMINI_API_KEY', saved.key]] as const) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}
