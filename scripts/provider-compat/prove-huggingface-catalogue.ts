#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HOME = mkdtempSync(join(tmpdir(), 'huggingface-catalogue-proof-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.HF_TOKEN
delete process.env.MERCURY_HUGGINGFACE_BILL_TO
delete process.env.MERCURY_DISABLE_1M_CONTEXT
process.env.MERCURY_HUGGINGFACE_HUB_BASE = 'https://hub.fixture.example'
process.env.MERCURY_HUGGINGFACE_API_BASE = 'https://router.fixture.example/v1'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const catalogue = await import('../../src/models/roads/huggingface/huggingfaceCatalogue.ts')
const {
  decodeHuggingfaceModel,
  refreshHuggingfaceCatalogue,
  getCachedHuggingfaceCatalogue,
  huggingfaceLiveContextWindow,
  huggingfaceLiveSupportsTools,
  huggingfaceContextWindowFor,
  getHuggingfaceAvailability,
  getHuggingfaceModelOptions,
  getHuggingfaceFullModelOptions,
  HUGGINGFACE_CONNECT_OPTION_VALUE,
  HUGGINGFACE_EXPAND_OPTION_VALUE,
  HUGGINGFACE_MODEL_GROUP,
  __resetHuggingfaceCatalogueForTest,
} = catalogue
const { isCatalogueDoorRow, isProviderActionRow } = await import('../../src/models/catalogue/modelOptions.ts')
const { HUGGINGFACE_DISPLAY_PINS, splitHuggingfaceSlug, huggingfaceDisplayPin } = await import(
  '../../src/models/facts/pins/huggingfacePins.ts'
)
const { writeHuggingfaceTokens, huggingfaceChatCompletionsUrl } = await import(
  '../../src/models/roads/huggingface/huggingfaceAccounts.ts'
)
const { writeStoredHuggingfaceApiKey } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
const { resolveContextWindow, modelSupportsEffort, modelSupportsMaxEffort } = await import(
  '../../src/models/facts/capabilities.ts'
)
const { huggingfaceLaneProfile, huggingfaceCallModel } = await import('../../src/models/roads/huggingface/huggingfaceCallModel.ts')
const { buildHuggingfaceExtras } = await import('../../src/models/roads/openaicompat/compatWire.ts')
const { streamCompatChat, mapCompatHttpFailure } = await import(
  '../../src/models/roads/openaicompat/compatChatClient.ts'
)
type CompatStreamEvent = import('../../src/models/roads/openaicompat/compatChatClient.ts').CompatStreamEvent
const usageState = await import('../../src/models/roads/huggingface/huggingfaceUsageState.ts')
const { recordHuggingfaceRateHeaders, huggingfaceLimitWindow, huggingfaceObservedRate, parseRateLimitHeader, __resetHuggingfaceUsageStateForTest } = usageState
const { providerFrontierFact } = await import('../../src/models/catalogue/providerFrontier.ts')

let failures = 0
const SECTION_HINTS: Record<string, string> = {
  '1': 'change decodeHuggingfaceModel in src/models/roads/huggingface/huggingfaceCatalogue.ts',
  '2': 'change refreshHuggingfaceCatalogue or the huggingfaceLive* readers in src/models/roads/huggingface/huggingfaceCatalogue.ts',
  '3': 'change resolveContextWindow in src/models/facts/capabilities.ts or the pins in src/models/facts/pins/huggingfacePins.ts',
  '4': 'change getHuggingfaceAvailability, getHuggingfaceModelOptions or getHuggingfaceFullModelOptions in src/models/roads/huggingface/huggingfaceCatalogue.ts',
  '5': 'change huggingfaceLaneProfile in src/models/roads/huggingface/huggingfaceCallModel.ts, buildHuggingfaceExtras in src/models/roads/openaicompat/compatWire.ts, streamCompatChat or mapCompatHttpFailure in src/models/roads/openaicompat/compatChatClient.ts, or src/models/roads/huggingface/huggingfaceUsageState.ts',
}
let sectionHint = ''
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  const hint = !cond && sectionHint ? `${detail ? ' | ' : ''}to fix, ${sectionHint}` : ''
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && (detail || hint) ? ` — ${detail}${hint}` : ''}`)
}
function section(t: string): void {
  sectionHint = SECTION_HINTS[t.charAt(0)] ?? ''
  console.log('\n' + '─'.repeat(76) + '\n' + t)
}
function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const FIXTURE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'huggingface-models-2026-08-22.json')
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as { object: string; data: unknown[] }
const catalogueFetch = (async (url: unknown) =>
  String(url).endsWith('/models') ? jsonResponse(200, FIXTURE) : jsonResponse(404, {})) as typeof fetch

section('1 · decode: stated fields only')
{
  const rows = FIXTURE.data.map(decodeHuggingfaceModel)
  check('every verbatim row decodes', rows.every(r => r !== undefined) && rows.length === 5)
  const pro = rows.find(r => r?.id === 'deepseek-ai/DeepSeek-V4-Pro-0813')!
  check('provider records keep the documented fields', pro.providers.length === 4 && pro.providers[0]!.provider === 'novita' && pro.providers[0]!.status === 'live' && pro.providers[0]!.contextLength === 1_048_576 && pro.providers[0]!.pricing?.input === 1.32 && pro.providers[0]!.supportsTools === true)
  const fireworks = pro.providers.find(p => p.provider === 'fireworks-ai')!
  check('an unstated price stays ABSENT (never zero)', fireworks.pricing === undefined && fireworks.contextLength === 1_048_576)
  const kimi = rows.find(r => r?.id === 'moonshotai/Kimi-K3')!
  const featherless = kimi.providers.find(p => p.provider === 'featherless-ai')!
  check('a provider stating no context/tools decodes with those fields absent', featherless.contextLength === undefined && featherless.supportsTools === undefined)
  check('architecture modalities decode', kimi.inputModalities?.includes('image') === true)
  check('a malformed row is skipped', decodeHuggingfaceModel({ object: 'model' }) === undefined)
}

section('2 · derived facts over the live snapshot (seeded through the door, credentialed)')
{
  __resetHuggingfaceCatalogueForTest()
  let doorCalls = 0
  const countingFetch = (async (url: unknown) => {
    doorCalls++
    return String(url).endsWith('/models') ? jsonResponse(200, FIXTURE) : jsonResponse(404, {})
  }) as typeof fetch
  const refused = await refreshHuggingfaceCatalogue({ fetchImpl: countingFetch, force: true })
  check('signed out, the door refuses: zero requests, nothing cached', refused === null && doorCalls === 0 && getCachedHuggingfaceCatalogue() === null)
  writeStoredHuggingfaceApiKey('hf_stored_fixture_token_00001')
  const snapshot = await refreshHuggingfaceCatalogue({ fetchImpl: catalogueFetch, force: true })
  check('the credentialed fetch lands, keyed to its credential (never anonymous)', snapshot !== null && snapshot.key.startsWith('stored:') && snapshot.models.length === 5 && snapshot.fetchedAtMs > 0)
  check('the widest live provider states the window', huggingfaceLiveContextWindow('deepseek-ai/DeepSeek-V4-Pro-0813') === 1_048_576)
  check('Qwen3.8: together 1,010,000 beats fireworks 262,144', huggingfaceLiveContextWindow('Qwen/Qwen3.8-2.4T-A95B') === 1_010_000)
  check('a :provider suffix picks that provider\'s width', huggingfaceLiveContextWindow('Qwen/Qwen3.8-2.4T-A95B:fireworks-ai') === 262_144)
  check('a :policy suffix reads as the bare slug', huggingfaceLiveContextWindow('Qwen/Qwen3.8-2.4T-A95B:cheapest') === 1_010_000)
  check('an unlisted provider suffix states nothing', huggingfaceLiveContextWindow('Qwen/Qwen3.8-2.4T-A95B:nobody') === undefined)
  check('lookups are case-insensitive on the slug', huggingfaceLiveContextWindow('qwen/qwen3.8-2.4t-a95b') === 1_010_000)
  check('tool support: true when a reachable provider states it', huggingfaceLiveSupportsTools('openai/gpt-oss-120b') === true)
  check('tool support: FALSE when every reachable provider states false', huggingfaceLiveSupportsTools('CohereLabs/tiny-aya-fire') === false)
  check('tool support: unstated for an unlisted slug', huggingfaceLiveSupportsTools('nobody/nothing') === undefined)
  check('the namespaced accessor reads live first', huggingfaceContextWindowFor('huggingface/moonshotai/Kimi-K3')?.source === 'live-current')
  check('splitHuggingfaceSlug keeps a colon-free slug whole', splitHuggingfaceSlug('openai/gpt-oss-120b').suffix === undefined && splitHuggingfaceSlug('openai/gpt-oss-120b:groq').suffix === 'groq')
  check('the frontier fact is the live head, undated', providerFrontierFact('huggingface')?.modelId === 'huggingface/deepseek-ai/DeepSeek-V4-Pro-0813' && providerFrontierFact('huggingface')?.observedAt === undefined)
}

section('3 · the capability edge')
{
  const live = resolveContextWindow('huggingface/deepseek-ai/DeepSeek-V4-Pro-0813')
  check('a 1M catalogue slug budgets at 1M from the live row', live.effectiveWindow === 1_048_576 && live.source === 'live-current')
  const suffixed = resolveContextWindow('huggingface/Qwen/Qwen3.8-2.4T-A95B:fireworks-ai')
  check('the suffixed slug budgets at the named provider\'s width', suffixed.effectiveWindow === 262_144)
  process.env.MERCURY_DISABLE_1M_CONTEXT = '1'
  const clamped = resolveContextWindow('huggingface/deepseek-ai/DeepSeek-V4-Pro-0813')
  check('the 1M kill-switch clamps to the conservative default and says so', clamped.effectiveWindow === 200_000 && (clamped.fallbackReason ?? '').includes('kill-switch'))
  delete process.env.MERCURY_DISABLE_1M_CONTEXT
  __resetHuggingfaceCatalogueForTest()
  const pinned = resolveContextWindow('huggingface/zai-org/GLM-5.2')
  check('with no catalogue the dated pin stands in (static-pin)', pinned.effectiveWindow === 1_048_576 && pinned.source === 'static-pin' && huggingfaceDisplayPin('zai-org/GLM-5.2')?.observedAt === '2026-10-31')
  const unknown = resolveContextWindow('huggingface/nobody/unpinned-model')
  check('an unlisted, unpinned slug falls to the conservative default, labelled', unknown.effectiveWindow === 200_000 && unknown.source === 'fallback')
  check('no effort dial is offered (display equals dispatch)', modelSupportsEffort('huggingface/openai/gpt-oss-120b') === false && modelSupportsMaxEffort('huggingface/openai/gpt-oss-120b') === false)
  check('every pin carries an observation date', HUGGINGFACE_DISPLAY_PINS.every(p => /^\d{4}-\d{2}-\d{2}$/.test(p.observedAt)))
}

section('4 · availability + the picker rows + the door')
{
  writeStoredHuggingfaceApiKey(null)
  __resetHuggingfaceCatalogueForTest()
  let outCalls = 0
  const outCounting = (async () => {
    outCalls++
    return jsonResponse(200, FIXTURE)
  }) as typeof fetch
  await refreshHuggingfaceCatalogue({ fetchImpl: outCounting, force: true })
  const signedOut = getHuggingfaceAvailability()
  check('signed out: zero requests through the door', outCalls === 0)
  check('signed out: disabled/no-account saying the ruled sentence, no lineup advertised', signedOut.state === 'disabled' && signedOut.why === 'no-account' && signedOut.reason.includes('connect Hugging Face to browse its models') && signedOut.liveIds.length === 0)
  const outRows = getHuggingfaceModelOptions()
  check('signed out: the face is the ONE sign-in row', outRows.length === 1 && outRows[0]?.value === HUGGINGFACE_CONNECT_OPTION_VALUE && outRows[0].label.includes('sign in'))
  check('signed out: the row says the ruled sentence', (outRows[0]?.description ?? '').includes('connect Hugging Face to browse its models'))
  check('every row carries the group heading', outRows.every(r => r.group === HUGGINGFACE_MODEL_GROUP))
  writeStoredHuggingfaceApiKey('hf_stored_fixture_token_00001')
  __resetHuggingfaceCatalogueForTest()
  await refreshHuggingfaceCatalogue({ fetchImpl: catalogueFetch, force: true })
  const ready = getHuggingfaceAvailability()
  check('signed in: ready with the live count and the source label', ready.state === 'ready' && ready.modelCount === 5 && ready.keySource === 'stored' && ready.source.includes('stored'))
  const inRows = getHuggingfaceModelOptions()
  check('signed in: live rows selectable, no action row', inRows.length === 5 && inRows.every(r => r.unavailable === undefined && r.value?.startsWith('huggingface/')))
  check('live rows carry no description (the neutral grammar)', inRows.every(r => r.description === ''), JSON.stringify(inRows.map(r => [r.value, r.description])))
  check('the widest stated window rides the typed statedContextWindow', inRows[0]?.statedContextWindow === 1_048_576, String(inRows[0]?.statedContextWindow))
  __resetHuggingfaceCatalogueForTest()
  const failing = (async () => jsonResponse(503, { error: 'down' })) as typeof fetch
  await refreshHuggingfaceCatalogue({ fetchImpl: failing, force: true })
  const pending = getHuggingfaceAvailability()
  check('catalogue failed: still ready (credential present) with the honest note', pending.state === 'ready' && pending.modelCount === 0 && (pending.catalogueNote ?? '').includes('HTTP 503'))
  const pinRows = getHuggingfaceModelOptions()
  check('catalogue failed: the retry row leads and the dated pins stand in, SELECTABLE, no description (the pin window rides the typed field)', pinRows[0]?.value === HUGGINGFACE_CONNECT_OPTION_VALUE && pinRows.length === 1 + HUGGINGFACE_DISPLAY_PINS.length && pinRows.slice(1).every(r => r.unavailable === undefined && r.description === '' && r.statedContextWindow !== undefined))
  __resetHuggingfaceCatalogueForTest()
  const refusing = (async () => jsonResponse(401, { error: 'Invalid username or password.' })) as typeof fetch
  await refreshHuggingfaceCatalogue({ fetchImpl: refusing, force: true })
  const invalid = getHuggingfaceAvailability()
  check('a refused credential answers auth-invalid with the re-connect route', invalid.state === 'disabled' && invalid.why === 'auth-invalid')
  __resetHuggingfaceCatalogueForTest()
  const many = { object: 'list', data: Array.from({ length: 30 }, (_, i) => ({ id: i === 27 ? 'org/model-27[1m]' : `org/model-${i}`, object: 'model', providers: [{ provider: 'novita', status: 'live', context_length: 1000 }] })) }
  const manyFetch = (async () => jsonResponse(200, many)) as typeof fetch
  await refreshHuggingfaceCatalogue({ fetchImpl: manyFetch, force: true })
  const bounded = getHuggingfaceModelOptions()
  const door = bounded[24]
  check('the picker bounds the rows to 24 and appends the door row (the count law: 25 rows)', bounded.length === 25 && bounded.slice(0, 24).every(r => r.value?.startsWith('huggingface/') && r.unavailable === undefined) && door?.value === HUGGINGFACE_EXPAND_OPTION_VALUE, JSON.stringify(bounded.map(r => r.value)))
  check('the door carries the live count and the group, says what ↵ does, and is selectable (never a refused row)', door?.label.includes('30 models live') === true && door?.description === '↵ expand · 30 live · type to filter' && door?.catalogueDoor?.total === 30 && door?.catalogueDoor?.family === 'Hugging Face' && door?.group === HUGGINGFACE_MODEL_GROUP && door?.unavailable === undefined, JSON.stringify(door))
  check('the door is an ACTION row by the one shape predicate (never a model to any composer)', isCatalogueDoorRow(HUGGINGFACE_EXPAND_OPTION_VALUE) && isProviderActionRow(HUGGINGFACE_EXPAND_OPTION_VALUE) && !isCatalogueDoorRow(HUGGINGFACE_CONNECT_OPTION_VALUE) && !isCatalogueDoorRow('huggingface/org/model-1'))
  const full = getHuggingfaceFullModelOptions()
  check('the full-rows accessor returns EVERY snapshot row in the router\'s order, adjudicated like the bounded view, no door', full.length === 30 && full.every(r => r.value?.startsWith('huggingface/')) && full[29]?.value === 'huggingface/org/model-29' && full[27]?.unavailable !== undefined && full.slice(0, 24).map(r => r.value).join() === bounded.slice(0, 24).map(r => r.value).join(), JSON.stringify(full.map(r => [r.value, r.unavailable])))
  check('below the bound there is no door (the 5-row fixture above listed none)', !inRows.some(r => r.value === HUGGINGFACE_EXPAND_OPTION_VALUE))
  __resetHuggingfaceCatalogueForTest()
  process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  let darkCalls = 0
  const darkCounting = (async () => {
    darkCalls++
    return jsonResponse(200, FIXTURE)
  }) as typeof fetch
  const dark = await refreshHuggingfaceCatalogue({ fetchImpl: darkCounting, force: true })
  check('switch on: zero requests through the door (credentialed included)', dark === null && darkCalls === 0)
  const darkAvailability = getHuggingfaceAvailability()
  check('switch on: ready (dispatch stays essential) with the note naming the switch', darkAvailability.state === 'ready' && darkAvailability.modelCount === 0 && (darkAvailability.catalogueNote ?? '').includes('MERCURY_DISABLE_NONESSENTIAL_TRAFFIC'))
  const darkRows = getHuggingfaceModelOptions()
  check('switch on: the action row names the switch (no lying retry) and the dated pins stand in, selectable', darkRows[0]?.label === 'Hugging Face — catalogue off' && (darkRows[0]?.description ?? '').includes('MERCURY_DISABLE_NONESSENTIAL_TRAFFIC') && darkRows.length === 1 + HUGGINGFACE_DISPLAY_PINS.length && darkRows.slice(1).every(r => r.unavailable === undefined))
  delete process.env.MERCURY_DISABLE_NONESSENTIAL_TRAFFIC
  writeStoredHuggingfaceApiKey(null)
  check('signed out, the full-rows accessor answers nothing (no lineup behind the door either)', getHuggingfaceFullModelOptions().length === 0)
}

section('5 · the wire')
{
  writeHuggingfaceTokens({ accessToken: 'hf_oauth_fixture_access_0000000009' }, { username: 'u', observedAtMs: 1 })
  const extras = buildHuggingfaceExtras({ wireModel: 'openai/gpt-oss-120b', effortValue: 'high', thinkingEnabled: true, maxOutputTokensOverride: undefined })
  check('extras: include_usage only; no reasoning_effort; no max_tokens without an override', JSON.stringify(extras) === JSON.stringify({ stream_options: { include_usage: true } }))
  check('extras: max_tokens rides only on an explicit override', buildHuggingfaceExtras({ wireModel: 'x', effortValue: undefined, thinkingEnabled: false, maxOutputTokensOverride: 4096 }).max_tokens === 4096)
  check('the lane profile strips the namespace and keeps the suffix', huggingfaceLaneProfile.wireModelId('huggingface/openai/gpt-oss-120b:groq') === 'openai/gpt-oss-120b:groq')
  check('the request URL is the router base seam', huggingfaceLaneProfile.requestUrl() === 'https://router.fixture.example/v1/chat/completions' && huggingfaceChatCompletionsUrl() === huggingfaceLaneProfile.requestUrl())
  check('no bill-to header without the pin', huggingfaceLaneProfile.extraHeaders?.() === undefined)
  process.env.MERCURY_HUGGINGFACE_BILL_TO = 'my-org'
  check('X-HF-Bill-To rides when the org is pinned', huggingfaceLaneProfile.extraHeaders?.()?.['X-HF-Bill-To'] === 'my-org')
  delete process.env.MERCURY_HUGGINGFACE_BILL_TO
  const credential = await huggingfaceLaneProfile.resolveCredential()
  check('the dispatch credential resolves the OAuth token', credential?.apiKey === 'hf_oauth_fixture_access_0000000009')
  __resetHuggingfaceCatalogueForTest()
  await refreshHuggingfaceCatalogue({ fetchImpl: catalogueFetch, force: true })
  check('tool-capability refusal names the model and the reason', (huggingfaceLaneProfile.toolCapabilityRefusal?.('CohereLabs/tiny-aya-fire') ?? '').includes('without tool-call support'))
  check('a tool-capable model proceeds', huggingfaceLaneProfile.toolCapabilityRefusal?.('openai/gpt-oss-120b') === undefined)

  const sse = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`
  const chunks = [
    sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hel' }, finish_reason: null }], usage: null }),
    sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }], usage: null }),
    sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"file_path":' } }] }, finish_reason: null }], usage: null }),
    sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"/a"}' } }] }, finish_reason: 'tool_calls' }], usage: null }),
    sse({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } }),
    'data: [DONE]\n\n',
  ]
  let seenInit: RequestInit | undefined
  let seenUrl = ''
  const streamFetch = (async (url: unknown, init?: RequestInit) => {
    seenUrl = String(url)
    seenInit = init
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c))
        controller.close()
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', ratelimit: '"inference";r=41;t=600' } })
  }) as typeof fetch
  const events: CompatStreamEvent[] = []
  for await (const event of streamCompatChat({
    apiKey: credential!.apiKey,
    url: huggingfaceLaneProfile.requestUrl(),
    extraHeaders: { 'X-HF-Bill-To': 'my-org' },
    request: { model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'Read', parameters: {} } }], tool_choice: 'auto', extra: extras },
    fetchImpl: streamFetch,
    onResponseHeaders: (headers, status) => recordHuggingfaceRateHeaders(headers, status),
  })) {
    events.push(event)
  }
  const body = JSON.parse(String(seenInit?.body ?? '{}')) as Record<string, unknown>
  const headers = (seenInit?.headers ?? {}) as Record<string, string>
  check('request truth: bearer + bill-to + stream + include_usage + tool_choice auto, key never in the body', headers.authorization === 'Bearer hf_oauth_fixture_access_0000000009' && headers['X-HF-Bill-To'] === 'my-org' && body.stream === true && (body.stream_options as { include_usage: boolean }).include_usage === true && body.tool_choice === 'auto' && !JSON.stringify(body).includes('hf_oauth_fixture') && seenUrl.endsWith('/chat/completions'))
  const text = events.filter(e => e.type === 'text-delta').map(e => (e as { text: string }).text).join('')
  const finish = events.find(e => e.type === 'finish') as { reason: string; toolCalls: { name: string; arguments?: unknown }[] } | undefined
  const usage = events.find(e => e.type === 'usage') as { usage: { inputTokens: number; outputTokens: number } } | undefined
  check('stream decode: text deltas, the index-keyed tool call settled exactly once, usage before [DONE]', text === 'Hello' && finish?.reason === 'tool_calls' && finish.toolCalls.length === 1 && finish.toolCalls[0]!.name === 'Read' && JSON.stringify(finish.toolCalls[0]!.arguments) === '{"file_path":"/a"}' && usage?.usage.inputTokens === 12 && usage.usage.outputTokens === 7)
  check('the draft RateLimit header folds into the observed rate', huggingfaceObservedRate()?.remaining === 41 && huggingfaceLimitWindow().state === 'clear')

  const fault401 = mapCompatHttpFailure(401, { error: 'Invalid username or password.' })
  check('the observed 401 string error becomes the fault message', fault401.message === 'Invalid username or password.' && fault401.code === 'http-401' && !fault401.retryable)
  __resetHuggingfaceUsageStateForTest()
  recordHuggingfaceRateHeaders(new Headers({ 'retry-after': '30' }), 429, () => 1_000)
  const limited = huggingfaceLimitWindow(() => 2_000)
  check('429 + Retry-After marks the lane limited until the stated reset', limited.state === 'limited' && limited.resetsAtMs === 31_000)
  check('the window clears once the reset passes', huggingfaceLimitWindow(() => 40_000).state === 'clear')
  __resetHuggingfaceUsageStateForTest()
  recordHuggingfaceRateHeaders(new Headers({ ratelimit: '"pages";r=0;t=120' }), 200, () => 0)
  check('a RateLimit header with r=0 marks the window too', huggingfaceLimitWindow(() => 1).state === 'limited')
  __resetHuggingfaceUsageStateForTest()
  recordHuggingfaceRateHeaders(new Headers({}), 429, () => 0)
  check('a bare 429 still holds a short window (no request burned on the next turn)', huggingfaceLimitWindow(() => 1).state === 'limited')
  check('parseRateLimitHeader reads the lowest remaining across policies', parseRateLimitHeader('"a";r=9;t=5, "b";r=2;t=50')?.remaining === 2 && parseRateLimitHeader(null) === undefined)

  __resetHuggingfaceUsageStateForTest()
  const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
  const { createUserMessage } = await import('../../src/engine/messages/messages.ts')
  const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
  const sent: Array<{ session: string | null; billTo: string | null }> = []
  const router = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req: Request) {
    await req.text()
    sent.push({ session: req.headers.get('x-hf-session-id'), billTo: req.headers.get('x-hf-bill-to') })
    return new Response([
      sse({ id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hi' }, finish_reason: null }] }),
      sse({ id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      sse({ id: 'chatcmpl-2', object: 'chat.completion.chunk', created: 1, model: 'openai/gpt-oss-120b', choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }),
      'data: [DONE]\n\n',
    ].join(''), { headers: { 'content-type': 'text/event-stream' } })
  } })
  const routerBase = process.env.MERCURY_HUGGINGFACE_API_BASE
  process.env.MERCURY_HUGGINGFACE_API_BASE = `http://127.0.0.1:${router.port}/v1`
  process.env.MERCURY_HUGGINGFACE_BILL_TO = 'my-org'
  const turn = async (messages: unknown[], seat: { agentId?: string; ownerKey?: string } = {}) => {
    const rows: Array<{ type: string; isApiErrorMessage?: boolean }> = []
    for await (const row of huggingfaceCallModel({ messages, systemPrompt: asSystemPrompt(['Fixture']), tools: [], thinkingConfig: { type: 'disabled' }, signal: new AbortController().signal, options: { model: 'huggingface/openai/gpt-oss-120b', querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => ({}), agents: [], hasAppendSystemPrompt: false, mcpTools: [], ...seat } } as never)) rows.push(row as { type: string; isApiErrorMessage?: boolean })
    return rows.filter(row => row.type === 'assistant')
  }
  try {
    const opening = createUserMessage({ content: 'hello router' })
    const answered = await turn([opening])
    await turn([opening, ...answered, createUserMessage({ content: 'and again' })])
    await turn([createUserMessage({ content: 'another task' })])
    const brief = createUserMessage({ content: 'a crewmate brief' })
    const briefed = await turn([brief], { agentId: 'fixture-crewmate' })
    await turn([brief, ...briefed, createUserMessage({ content: 'the fork goes on' })], { agentId: 'fork-of-crewmate', ownerKey: String(processOwnerForLane('fixture-crewmate')) })
    await turn([brief], { agentId: 'unrelated-crewmate' })
    const ids = sent.map(row => row.session)
    const lineage = ids.map(id => String.fromCharCode(65 + [...new Set(ids)].indexOf(id))).join('')
    check('X-HF-Session-Id names the conversation (huggingface.co/docs/inference-providers prompt caching, read 2026-12-08): a UUID per conversation, so [a main turn, its next turn, another main task, a crewmate, a fork of that crewmate, an unrelated crewmate on the same rows] reads A,A,B,C,C,D', sent.length === 6 && ids.every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id ?? '')) && lineage === 'AABCCD', `${lineage} from ${JSON.stringify(ids)} — huggingfaceLaneProfile.extraHeaders in src/models/roads/huggingface/huggingfaceCallModel.ts must make the UUID from the conversation key that streamOneCompatAttempt in src/models/roads/openaicompat/chat-call-model/attempt.ts hands it`)
    check('X-HF-Bill-To still rides beside it on every turn', sent.length === 6 && sent.every(row => row.billTo === 'my-org'), JSON.stringify(sent))
  } finally {
    router.stop(true)
    process.env.MERCURY_HUGGINGFACE_API_BASE = routerBase
    delete process.env.MERCURY_HUGGINGFACE_BILL_TO
  }
  writeHuggingfaceTokens(null)
}

console.log(`\n${failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
