import { randomUUID } from 'node:crypto'
import { getCachedGeminiCatalogue, getGeminiModelOptions, geminiPlanRideWords, refreshGeminiCatalogue } from '../../../src/models/roads/gemini/geminiCatalogue.ts'
import { geminiCallModel } from '../../../src/models/roads/gemini/geminiCallModel.ts'
import { resolveGeminiAccount } from '../../../src/models/roads/gemini/geminiAccounts.ts'
import { recordGeminiAiPlanDailyLimit, __resetGeminiAiPlanRefusalsForTest } from '../../../src/models/roads/gemini/geminiAiPlanRefusals.ts'
import { geminiUsageView } from '../../../src/models/roads/provider-usage/gemini.ts'
import { effortVocabularyFor } from '../../../src/models/facts/capabilities.ts'
import { resolveDisplayedSessionModel } from '../../../src/screen/model-picker/useDisplayedSessionModel.ts'
import { computedDefault, resetComputedDefaultMemo } from '../../../src/models/catalogue/computedDefault.ts'
import { getAuthConfigHomeDir } from '../../../src/platform/environment/envUtils.ts'
import { asSystemPrompt } from '../../../src/engine/system-prompt/systemPromptType.ts'
import { getEmptyToolPermissionContext } from '../../../src/tools/kit/tool.ts'
import type { AssistantMessage, Message } from '../../../src/engine/message-shapes/message.ts'
import { GEMINI_AI_PLAN_SEED_ENV, seedGeminiAiPlanSignIn } from './seed.ts'
import type { AiPlanProof } from './proof.ts'

const j = (value: unknown): string => JSON.stringify(value)
const PLAN_IDS = ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-3.5-flash-lite']
const ENV_NAMES = ['MERCURY_GEMINI_AI_PLAN_CLIENT_ID', 'MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET', 'MERCURY_GEMINI_API_BASE', 'GEMINI_API_KEY'] as const
type Seen = { path: string; headers: Record<string, string>; body: any }

export async function rows(proof: AiPlanProof): Promise<void> {
  const { check } = proof
  const kept = Object.fromEntries(ENV_NAMES.map(name => [name, process.env[name]]))
  const seen: Seen[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request) {
      const url = new URL(req.url)
      const raw = await req.text()
      seen.push({ path: url.pathname, headers: Object.fromEntries(req.headers.entries()), body: raw === '' ? undefined : JSON.parse(raw) })
      if (url.pathname !== '/v1beta/interactions:createPerUserQuota') return Response.json({ error: { code: 404, message: 'the stand-in serves one method' } }, { status: 404 })
      const frames = [
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'served on the plan' } },
        { event_type: 'step.stop', index: 0 },
        { event_type: 'interaction.completed', interaction: { id: 'v1_road', status: 'completed', usage: { total_input_tokens: 10, total_output_tokens: 4, total_thought_tokens: 0, total_cached_tokens: 0 } } },
      ]
      return new Response(frames.map(frame => `event: ${frame.event_type}\ndata: ${j(frame)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const access = 'ya29.fixture-ai-plan-road-access'
  const turn = async (model: string, opts: { effort?: string; thinking?: boolean } = {}): Promise<{ minted: AssistantMessage[]; sent: Seen[] }> => {
    const before = seen.length
    const minted: AssistantMessage[] = []
    const params = {
      messages: [{ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: 'Say where you are served.' } } as Message],
      systemPrompt: asSystemPrompt(['Only answer the request.']), thinkingConfig: opts.thinking === false ? { type: 'disabled' } : { type: 'adaptive' }, tools: [], signal: new AbortController().signal,
      options: { model, ...(opts.effort !== undefined ? { effortValue: opts.effort } : {}), querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] },
    }
    for await (const item of geminiCallModel(params as never)) if (item.type === 'assistant') minted.push(item)
    return { minted, sent: seen.slice(before) }
  }
  const textOf = (minted: AssistantMessage[]): string => minted.flatMap(message => message.message.content).flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
  const asked: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
    return realFetch(input, init)
  }) as typeof fetch
  try {
    for (const name of ENV_NAMES) delete process.env[name]
    process.env.MERCURY_GEMINI_API_BASE = `http://127.0.0.1:${server.port}/v1beta`
    process.env.GEMINI_API_KEY = 'AIzaFixtureKeyBesideThePlanThatNeverRides'

    console.log('── (g) the roster: four rows, fixed, never listed ──')
    proof.hint("to fix, change the AI plan's fixed roster (GEMINI_AI_PLAN_SNAPSHOT in src/models/roads/gemini/geminiCatalogue.ts, its rows from src/models/roads/gemini/geminiAiPlanModels.ts)")
    const read = await refreshGeminiCatalogue('ai-plan', { force: true })
    check('the roster is read without a request: the plan\'s scope answers the model list 403, so none is sent', asked.length === 0, j(asked))
    check('the roster is the four plan models, Gemini 4 Neon first, each by its own name', j(read?.models.map(model => [model.id, model.displayName])) === j([['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite']]), j(read?.models))
    check('each row takes text and images, thinks, holds 1,048,576 tokens in and 65,536 out, and is a chat model', read?.models.every(model => model.images === true && model.thinking === true && model.inputTokenLimit === 1_048_576 && model.outputTokenLimit === 65_536 && j(model.supportedGenerationMethods) === j(['generateContent'])) === true, j(read?.models))
    check('the held roster is the same four rows, with no error and a read time', j(getCachedGeminiCatalogue('ai-plan')?.models) === j(read?.models) && getCachedGeminiCatalogue('ai-plan')?.lastError === undefined && (getCachedGeminiCatalogue('ai-plan')?.fetchedAtMs ?? 0) > 0, j(getCachedGeminiCatalogue('ai-plan')))

    console.log('── (h) without a client nothing of the road shows or is reached ──')
    proof.hint('to fix, every AI plan row of the road hangs on resolveGeminiAccount answering ai-plan (src/models/roads/gemini/geminiAccounts.ts), which needs geminiAiPlanClient')
    seedGeminiAiPlanSignIn(getAuthConfigHomeDir(), { accessToken: access, expiresAtMs: Date.now() + 3_600_000, preferred: true })
    const hiddenOptions = getGeminiModelOptions()
    check('with a stored AI plan sign-in but no client, the account is not the AI plan', resolveGeminiAccount()?.kind !== 'ai-plan', j(resolveGeminiAccount()))
    check('no picker row names the plan, no row is a plan row by its description', !j(hiddenOptions).includes('Google AI Ultra plan') && !hiddenOptions.some(option => /^Gemini 4 Neon$|^Gemini 3\.5 Flash-Lite$/.test(option.label)), j(hiddenOptions.map(option => [option.value, option.label])))
    check('/usage says nothing of the plan', !j(geminiUsageView('gemini', { tokens: 0, costUSD: 0 } as never, undefined)).includes('Google AI Ultra plan'), j(geminiUsageView('gemini', { tokens: 0, costUSD: 0 } as never, undefined)))
    check('the model chip carries no plan indicator', geminiPlanRideWords('gemini-4-neon', undefined) === undefined, String(geminiPlanRideWords('gemini-4-neon', undefined)))
    const hiddenTurn = await turn('gemini-4-neon')
    check('a turn on gemini-4-neon never reaches the plan\'s method', !hiddenTurn.sent.some(entry => entry.path.endsWith(':createPerUserQuota')), j(hiddenTurn.sent.map(entry => entry.path)))

    console.log('── (i) with a client the road shows and takes the turn ──')
    proof.hint('to fix, the dispatch is the ai-plan branch of geminiCallModel and its geminiAiPlanIo (src/models/roads/gemini/geminiCallModel.ts); the rows are getGeminiModelOptions and geminiEffortVocabularyFor (src/models/roads/gemini/geminiCatalogue.ts)')
    Object.assign(process.env, GEMINI_AI_PLAN_SEED_ENV)
    check('with a client and the stored sign-in preferred, the account is the AI plan', resolveGeminiAccount()?.kind === 'ai-plan', j(resolveGeminiAccount()))
    const served = await turn('gemini-4-neon')
    check('a turn on gemini-4-neon goes to the plan\'s method on the stored sign-in\'s bearer, as mercury/1.0.0, with no key header though GEMINI_API_KEY is set', textOf(served.minted) === 'served on the plan' && served.sent.length === 1 && served.sent[0]?.path === '/v1beta/interactions:createPerUserQuota' && served.sent[0].headers.authorization === `Bearer ${access}` && served.sent[0].headers['user-agent'] === 'mercury/1.0.0' && served.sent[0].headers['x-goog-api-key'] === undefined, j(served.sent.map(entry => [entry.path, entry.headers])))
    const options = getGeminiModelOptions().filter(option => PLAN_IDS.includes(String(option.value)))
    check('the picker shows the four plan models by name, each selectable, with its window', j(options.map(option => [option.value, option.label, option.unavailable ?? null, option.statedContextWindow])) === j([['gemini-4-neon', 'Gemini 4 Neon', null, 1_048_576], ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', null, 1_048_576], ['gemini-4-carbon', 'Gemini 4 Carbon', null, 1_048_576], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', null, 1_048_576]]), j(getGeminiModelOptions().map(option => [option.value, option.label, option.unavailable])))
    check('each picker row tells the model where it is served', options[0]?.descriptionForModel === "Gemini 4 Neon (gemini-4-neon) — one of the four models the connected Google AI Ultra plan serves through Google's per-user quota; each model has a daily limit of its own.", String(options[0]?.descriptionForModel))
    resetComputedDefaultMemo()
    check('the road\'s default is gemini-4-neon', computedDefault().setting === 'gemini-4-neon', j(computedDefault()))
    const vocab = Object.fromEntries(PLAN_IDS.map(id => { const view = effortVocabularyFor(id); return [id, 'vocabulary' in view ? view.vocabulary : view.kind] }))
    check('each model offers only the levels it takes', j(vocab) === j({ 'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'], 'gemini-4-carbon': ['low', 'medium', 'high'], 'gemini-3.5-flash-lite': ['minimal', 'low', 'medium', 'high'] }), j(vocab))
    const levels: Record<string, string> = {}
    for (const [model, effort] of [['gemini-4-neon', 'max'], ['gemini-4-carbon', 'xhigh'], ['gemini-3.5-flash-lite', 'low'], ['gemini-4-hydrogen', 'medium']] as const) levels[`${model} at ${effort}`] = String((await turn(model, { effort })).sent[0]?.body?.generation_config?.thinking_level)
    check('the effort chosen reaches the wire as the nearest level the model takes', j(levels) === j({ 'gemini-4-neon at max': 'xhigh', 'gemini-4-carbon at xhigh': 'high', 'gemini-3.5-flash-lite at low': 'low', 'gemini-4-hydrogen at medium': 'medium' }), j(levels))

    console.log('── (j) /usage and the indicator ──')
    proof.hint('to fix, the usage row is the ai-plan branch of geminiUsageView (src/models/roads/provider-usage/gemini.ts); the indicator is geminiPlanRideWords (src/models/roads/gemini/geminiCatalogue.ts)')
    __resetGeminiAiPlanRefusalsForTest()
    const quiet = geminiUsageView('gemini', { tokens: 0, costUSD: 0 } as never, undefined)
    check('/usage names the plan and says Google states no figure, inventing none', quiet.tier === 'Google AI Ultra plan' && quiet.absence === 'Google states no usage figure for the Google AI Ultra plan: each model has a daily limit of its own, and Google says only when one is reached — that model then shows here with when it resets.' && quiet.figures === undefined && quiet.windows.length === 0, j(quiet))
    recordGeminiAiPlanDailyLimit('gemini-4-hydrogen', 19_104_000)
    const limited = geminiUsageView('gemini', { tokens: 0, costUSD: 0 } as never, undefined)
    check('a model whose day\'s limit Google said is reached shows by name with when it resets', limited.figures?.length === 1 && limited.figures[0]!.label === 'Gemini 4 Hydrogen' && limited.figures[0]!.value === "today's limit reached" && (limited.figures[0]!.resetsAtMs ?? 0) > Date.now(), j(limited.figures))
    check('the model chip shows the plan while it serves the session', resolveDisplayedSessionModel('gemini-4-neon', null, geminiPlanRideWords('gemini-4-neon', undefined) ?? null).label.endsWith(' ▸ Google AI Ultra plan'), resolveDisplayedSessionModel('gemini-4-neon', null, geminiPlanRideWords('gemini-4-neon', undefined) ?? null).label)
  } finally {
    globalThis.fetch = realFetch
    server.stop(true)
    __resetGeminiAiPlanRefusalsForTest()
    for (const name of ENV_NAMES) {
      if (kept[name] === undefined) delete process.env[name]
      else process.env[name] = kept[name]
    }
  }
}
