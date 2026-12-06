#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import stripAnsi from 'strip-ansi'

for (const key of [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'MERCURY_OAUTH_TOKEN',
  'MERCURY_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'OPENAI_API_KEY',
  'ZAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'MERCURY_CONFIG_DIR',
  'MERCURY_AUTH_SCOPE_DIR',
  'MERCURY_EFFORT_LEVEL',
  'MERCURY_OPENAI_API_BASE',
  'MERCURY_OPENROUTER_API_BASE',
  'MERCURY_OPENROUTER_AUTH_BASE',
  'MERCURY_GEMINI_API_BASE',
  'MERCURY_COMPAT_BASE_URL',
  'MERCURY_LOCAL_PROBE_TARGETS',
  'MERCURY_THINKING_BUDGET',
  'MERCURY_EFFORT',
]) {
  delete process.env[key]
}
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'prove-submodel-effort-'))
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_EVOLUTION_LEDGER = '0'
process.env.FORCE_COLOR = '0'
process.env.MERCURY_OPENAI_API_BASE = 'http://127.0.0.1:9'
process.env.MERCURY_OPENROUTER_API_BASE = 'https://fixture.invalid/api/v1'
process.env.MERCURY_OPENROUTER_AUTH_BASE = 'https://fixture.invalid/auth'
process.env.MERCURY_GEMINI_API_BASE = 'https://fixture.invalid/v1beta'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'ollama=http://fixture.invalid:11434'
process.env.ANTHROPIC_API_KEY = 'sk-ant-api03-effort-dial-proof-00000000'
process.env.OPENAI_API_KEY = 'prover-key'
process.env.OPENROUTER_API_KEY = 'sk-or-v1-EFFORTDIALPROOF00000000'
process.env.GEMINI_API_KEY = 'AIza-EFFORT-DIAL-PROOF-00000'

let failures = 0
let hintArea = 'rig'
const hintByArea: Record<string, string> = {
  rig: 'a fixture catalogue did not load: see the refresh function of that catalogue (src/models/roads/openai/openaiCatalogue.ts, openrouter/openrouterCatalogue.ts, gemini/geminiCatalogue.ts, local/localDiscovery.ts) and the fixture payload in this file',
  store: 'change setSubModelEffort, resolveSubModelEffort, setSubModel or resolveSubModel in src/models/catalogue/subModelSlots.ts',
  strip: 'change subModelEffortStrip or subModelEffortContext in src/models/catalogue/subModelSlots.ts, or the levels owner resolveEffortTruth in src/models/effort/effort.ts',
  dispatch: 'change subModelDispatchEffort in src/models/catalogue/subModelSlots.ts, or the family wire builder the check names (configureEffortParams in src/models/roads/anthropic/requestParams.ts, buildOpenaiResponsesRequest in src/models/roads/openai/responsesBridge.ts, buildZaiChatRequest in src/models/roads/zai/zaiCodec.ts, buildMoonshotExtras and buildDeepseekExtras in src/models/roads/openaicompat/compatWire.ts)',
  copy: 'change subModelEffortClause, setSubModelEffort or setSubModel in src/models/catalogue/subModelSlots.ts (the receipt and clause wording)',
  panel: 'change the effort strip of the Advisor panel in src/commands/submodels/SubModelPicker.tsx, or the registry in composeSubModelRegistry in src/models/catalogue/subModelSlots.ts',
}
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond ? ` — ${detail ? `${detail} · ` : ''}${hintByArea[hintArea]}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const ESC = String.fromCharCode(27)

const { enableConfigs, getGlobalConfig, saveGlobalConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const slots = await import('../../src/models/catalogue/subModelSlots.ts')
const effort = await import('../../src/models/effort/effort.ts')
const thinking = await import('../../src/models/effort/thinking.ts')
const requestParams = await import('../../src/models/roads/anthropic/requestParams.ts')
const openaiCatalogue = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const responsesBridge = await import('../../src/models/roads/openai/responsesBridge.ts')
const gptPins = await import('../../src/models/facts/pins/gptPins.ts')
const glmPins = await import('../../src/models/facts/pins/glmPins.ts')
const zaiCodec = await import('../../src/models/roads/zai/zaiCodec.ts')
const wire = await import('../../src/models/roads/openaicompat/compatWire.ts')
const openrouter = await import('../../src/models/roads/openrouter/openrouterCatalogue.ts')
const gemini = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const localDiscovery = await import('../../src/models/roads/local/localDiscovery.ts')
const localCatalogue = await import('../../src/models/roads/local/localCatalogue.ts')

type Level = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
const LEVELS: Level[] = ['low', 'medium', 'high', 'xhigh', 'max']
type Container = 'advisor'
const CONTAINERS: Container[] = ['advisor']

const GPT_ROWS = [
  { id: 'gpt-5.6-sol', display_name: 'GPT-5.6 Sol', visibility: 'list', priority: 1, supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max'], default_reasoning_level: 'low' },
  { id: 'gpt-5.6-luna', display_name: 'GPT-5.6 Luna', visibility: 'list', priority: 2, supported_reasoning_levels: ['low', 'medium', 'high'], default_reasoning_level: 'medium' },
  { id: 'gpt-5.6-deep', display_name: 'GPT-5.6 Deep', visibility: 'list', priority: 3, supported_reasoning_levels: ['high', 'xhigh'], default_reasoning_level: 'high' },
  { id: 'gpt-5.6-void', display_name: 'GPT-5.6 Void', visibility: 'list', priority: 4, supported_reasoning_levels: [], default_reasoning_level: 'medium' },
  { id: 'gpt-5.6-bare', display_name: 'GPT-5.6 Bare', visibility: 'list', priority: 5 },
]
const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const gptFetch: typeof fetch = (async () => jsonResponse({ data: GPT_ROWS })) as unknown as typeof fetch
const OPENROUTER_PAGE = {
  data: [
    { id: 'google/gemini-fixture-pro', name: 'Gemini Fixture Pro', context_length: 1_050_000, supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' } },
    { id: 'deep/deep-fixture-tall', name: 'Deep Fixture Tall', context_length: 128_000, supported_parameters: ['tools', 'reasoning'], reasoning: { supported_efforts: ['high', 'max'] } },
    { id: 'qwen/qwen-fixture-small', name: 'Qwen Fixture Small', context_length: 32_000, supported_parameters: ['tools', 'reasoning'] },
    { id: 'anthropic/claude-opus-5', name: 'Anthropic: Claude Opus 5 (via the carrier)', context_length: 200_000, supported_parameters: ['tools'] },
    { id: 'mistral/mistral-fixture-bare', name: 'Mistral Fixture Bare' },
  ],
  total_count: 5,
  links: { next: null },
}
const openrouterFetch: typeof fetch = (async () => jsonResponse(OPENROUTER_PAGE)) as unknown as typeof fetch
const GEMINI_PAGE = {
  models: [
    { name: 'models/gemini-fixture-pro', displayName: 'Gemini Fixture Pro', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, supportedGenerationMethods: ['generateContent'], thinking: true },
    { name: 'models/gemini-fixture-lite', displayName: 'Gemini Fixture Lite', supportedGenerationMethods: ['generateContent'] },
  ],
}
const geminiFetch: typeof fetch = (async () => jsonResponse(GEMINI_PAGE)) as unknown as typeof fetch
const OLLAMA_CAPS: Record<string, string[]> = {
  'qwen3:8b': ['completion', 'tools', 'thinking'],
  'llama3.2:latest': ['completion', 'tools'],
}
const ollamaFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.endsWith('/api/tags')) return jsonResponse({ models: Object.keys(OLLAMA_CAPS).map(model => ({ model, name: model, digest: 'f1x7ure0d1ge5' })) })
  if (url.endsWith('/api/version')) return jsonResponse({ version: '0.fixture' })
  if (url.endsWith('/api/ps')) return jsonResponse({ models: [] })
  if (url.endsWith('/api/show')) {
    const model = String((JSON.parse(String(init?.body ?? '{}')) as { model?: string }).model ?? '')
    return jsonResponse({ capabilities: OLLAMA_CAPS[model] ?? [] })
  }
  return new Response('', { status: 404 })
}) as unknown as typeof fetch
async function armEveryCatalogue(): Promise<void> {
  openaiCatalogue.__resetOpenaiCatalogueForTest()
  await openaiCatalogue.refreshOpenaiCatalogue('api-key', { force: true, fetchImpl: gptFetch })
  openrouter.__resetOpenrouterCatalogueForTest()
  await openrouter.refreshOpenrouterCatalogue('env', { force: true, fetchImpl: openrouterFetch })
  gemini.__resetGeminiCatalogueForTest()
  await gemini.refreshGeminiCatalogue('api-key', { force: true, fetchImpl: geminiFetch })
  localDiscovery.__resetLocalDiscoveryForTest()
  await localDiscovery.refreshLocalDiscovery({ force: true, fetchImpl: ollamaFetch, env: process.env })
}
function liveRow(id: string): Parameters<typeof openaiCatalogue.resolveGptReasoningProfile>[1] {
  const row = openaiCatalogue.getCachedOpenaiCatalogue('api-key')?.models.find(m => m.id === id)
  if (!row) throw new Error(`fixture row missing: ${id}`)
  return row
}

const reads = {
  options: () => [
    { value: 'claude-opus-5', label: 'Opus 5', description: '' },
    { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6', description: '' },
    { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', description: '' },
    { value: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', description: '' },
    { value: 'kimi-k3', label: 'Kimi K3', description: '' },
  ],
  presences: () => [
    { id: 'anthropic', available: true, credentialed: true, credentialLabel: 'Anthropic API key' },
    { id: 'openai', available: true, credentialed: true, credentialLabel: 'OpenAI API key' },
    { id: 'moonshot', available: true, credentialed: true, credentialLabel: 'Moonshot API key' },
  ],
  providers: () =>
    [
      { id: 'anthropic', description: { capabilities: ['streaming', 'tool-calls', 'structured-output'] } },
      { id: 'openai', description: { capabilities: ['streaming', 'tool-calls', 'structured-output'] } },
      { id: 'moonshot', description: { capabilities: ['streaming', 'tool-calls'] } },
    ] as never,
} as never

console.log('the sub-model effort dial — e on a row, true levels only, persisted per container, carried by the calls')
await armEveryCatalogue()
thinking.noteSessionThinkingConfig({ type: 'adaptive' })
check('rig: the GPT fixture catalogue landed', openaiCatalogue.getCachedOpenaiCatalogue('api-key')?.models.length === GPT_ROWS.length)
check('rig: the OpenRouter fixture catalogue landed', openrouter.getCachedOpenrouterCatalogue('env')?.models.length === 5)
check('rig: the Gemini fixture catalogue landed', gemini.getCachedGeminiCatalogue('api-key')?.models.length === 2)
check('rig: the Ollama fixture was discovered', localCatalogue.localRecordFor('local/qwen3:8b')?.server === 'ollama' && localCatalogue.localRecordFor('local/llama3.2:latest') !== undefined)

section('§1 the persistence owner: normalize · refuse typed · per container · validated at read · no residue')
hintArea = 'store'
{
  check('nothing saved ⇒ no effort for the container', slots.resolveSubModelEffort('advisor') === undefined)
  const junk = slots.setSubModelEffort('advisor', 'ludicrous speed')
  check('junk refuses typed, naming the whole ladder', !junk.ok && /low \| medium \| high \| xhigh \| max/.test(junk.ok ? '' : junk.reason), JSON.stringify(junk))
  check('…config untouched', getGlobalConfig().subModels === undefined, JSON.stringify(getGlobalConfig().subModels))
  const spoken = slots.setSubModelEffort('advisor', 'x high')
  check("'x high' applies through the one normalizer; the config carries the canonical word", spoken.ok && getGlobalConfig().subModels?.effort?.advisor === 'xhigh', JSON.stringify(getGlobalConfig().subModels))
  check('…the receipt says it applies when a model is pinned (the Advisor is unset)', spoken.ok && spoken.receipt === 'Advisor effort set to xhigh — applies when a model is pinned', JSON.stringify(spoken))
  saveGlobalConfig(c => ({ ...c, subModels: { ...c.subModels, effort: { ...c.subModels?.effort, advisor: 'hyper' } } }))
  check('a hand-poisoned spelling reads absent (no guess, no substitute)', slots.resolveSubModelEffort('advisor') === undefined)
  saveGlobalConfig(c => ({ ...c, subModels: { ...c.subModels, effort: { ...c.subModels?.effort, advisor: 'low' } } }))
  check('a lawful stored spelling reads back', slots.resolveSubModelEffort('advisor') === 'low')
  const cleared = slots.setSubModelEffort('advisor', null)
  check('null clears the container', cleared.ok && getGlobalConfig().subModels?.effort?.advisor === undefined, JSON.stringify(getGlobalConfig().subModels))
  check('…with a receipt that names the default', cleared.ok && cleared.receipt === 'Advisor effort cleared — the model default applies')
  check('clearing the last effort leaves NO residue key', getGlobalConfig().subModels === undefined, JSON.stringify(getGlobalConfig().subModels))
  const written = slots.setSubModel('advisor', 'claude-opus-5', reads)
  check('rig: a model pick lands over the injected catalogue', written.ok, JSON.stringify(written))
  slots.setSubModelEffort('advisor', 'high')
  check('a model pick and an effort pick coexist in the sub-models config', getGlobalConfig().subModels?.advisor === 'claude-opus-5' && getGlobalConfig().subModels?.effort?.advisor === 'high', JSON.stringify(getGlobalConfig().subModels))
  slots.setSubModel('advisor', null, reads)
  check("clearing the model keeps the effort (the dial is the container's, not the model's)", slots.resolveSubModel('advisor').origin === 'unset' && slots.resolveSubModelEffort('advisor') === 'high', JSON.stringify(getGlobalConfig().subModels))
  slots.setSubModelEffort('advisor', null)
  check('the env model pin locks the model, not the dial: the effort still writes', (() => { process.env.MERCURY_ADVISOR_MODEL = 'claude-opus-5'; const r = slots.setSubModelEffort('advisor', 'low'); delete process.env.MERCURY_ADVISOR_MODEL; slots.setSubModelEffort('advisor', null); return r.ok && r.receipt.includes('claude-opus-5 runs @low (chosen)') })())
}

section("§2 cross-family accuracy: the strip lists exactly the owner's levels under the container's call context")
hintArea = 'strip'
{
  const roster = [
    'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5-1', 'claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001',
    'gpt-5.6-sol', 'gpt-5.6-luna', 'gpt-5.6-deep', 'gpt-5.6-void', 'gpt-5.6-bare',
    'glm-5.2', 'glm-5.3', 'glm-4',
    'kimi-k3', 'deepseek-flash',
    'gemini-fixture-pro', 'gemini-fixture-lite',
    'openrouter/google/gemini-fixture-pro', 'openrouter/deep/deep-fixture-tall', 'openrouter/qwen/qwen-fixture-small', 'openrouter/anthropic/claude-opus-5', 'openrouter/mistral/mistral-fixture-bare',
    'local/qwen3:8b', 'local/llama3.2:latest',
    'huggingface/openai/gpt-oss-120b', 'compat/fixture-model',
  ]
  for (const container of CONTAINERS) {
    for (const model of roster) {
      const ctx = slots.subModelEffortContext(container)
      const truth = effort.resolveEffortTruth(model, undefined, ctx)
      const strip = slots.subModelEffortStrip(container, model)
      if (strip.kind === 'levels') {
        check(
          `${container} · ${model}: the strip is exactly the owner's [${truth.selectable.join(' ')}]`,
          truth.supportsEffort && truth.suppressedBy === undefined && JSON.stringify(strip.levels) === JSON.stringify(truth.selectable) && strip.levels.every(l => LEVELS.includes(l)) && strip.levels.includes(strip.current),
          JSON.stringify(strip),
        )
      } else {
        const why = !truth.supportsEffort ? 'no effort control' : truth.suppressedBy === 'thinking-off' || truth.flooredBy === 'thinking-off' ? 'the dial is the reasoning dial and this container calls with thinking off' : 'UNEXPLAINED'
        check(`${container} · ${model}: no strip — ${why}; the receipt names the model`, why !== 'UNEXPLAINED' && strip.receipt.includes(model) && (why === 'no effort control' || (container === 'advisor' && strip.receipt.includes('Advisor calls with thinking off'))), JSON.stringify(strip))
      }
    }
  }
  check("the advisor container's call context is thinking off (its one-shot note call)", JSON.stringify(slots.subModelEffortContext('advisor')) === JSON.stringify({ thinkingEnabled: false }), JSON.stringify(slots.subModelEffortContext('advisor')))
  const thinkingDial = roster.find(model => { const truth = effort.resolveEffortTruth(model, undefined, { thinkingEnabled: false }); return truth.supportsEffort && (truth.suppressedBy === 'thinking-off' || truth.flooredBy === 'thinking-off') })
  check('a model whose effort dial is its reasoning dial answers the advisor with the thinking-off receipt', thinkingDial !== undefined && slots.subModelEffortStrip('advisor', thinkingDial).kind === 'none', JSON.stringify({ thinkingDial, advisor: thinkingDial === undefined ? null : slots.subModelEffortStrip('advisor', thinkingDial) }))
  slots.setSubModelEffort('advisor', 'max')
  const opusStrip = slots.subModelEffortStrip('advisor', 'claude-opus-5')
  check("the bracket sits on the chosen level where offered ('max' on opus-5)", opusStrip.kind === 'levels' && opusStrip.current === 'max', JSON.stringify(opusStrip))
  const lunaStrip = slots.subModelEffortStrip('advisor', 'gpt-5.6-luna')
  check("…and on the owner's default where the pick is not offered (luna: low|medium|high, default medium)", lunaStrip.kind === 'levels' && lunaStrip.current === 'medium' && lunaStrip.current === effort.resolveEffortTruth('gpt-5.6-luna', undefined).applied, JSON.stringify(lunaStrip))
  slots.setSubModelEffort('advisor', null)
  const restStrip = slots.subModelEffortStrip('advisor', 'claude-opus-5')
  check('no pick ⇒ the bracket is the model default (opus-5: high)', restStrip.kind === 'levels' && restStrip.current === 'high' && restStrip.current === effort.resolveEffortTruth('claude-opus-5', undefined).applied, JSON.stringify(restStrip))
  const bareStrip = slots.subModelEffortStrip('advisor', 'gpt-5.6-bare')
  check("an unstated GPT catalogue row offers the owner's full ladder (dispatch re-validates live); the bracket rests on high", bareStrip.kind === 'levels' && JSON.stringify(bareStrip.levels) === JSON.stringify(LEVELS) && bareStrip.current === 'high', JSON.stringify(bareStrip))
}

section("§3 the dispatch: the chosen level rides each family's wire field; a model that lacks it runs the model default, never a foreign level")
hintArea = 'dispatch'
{
  const anthropicWire = (model: string, value: Level | undefined): string | undefined => {
    const outputConfig: Record<string, unknown> = {}
    requestParams.configureEffortParams(effort.resolveAppliedEffort(model, value), outputConfig as never, {}, model)
    return outputConfig.effort as string | undefined
  }
  const gptWire = (model: string, value: Level | undefined): string | undefined => {
    const profile = openaiCatalogue.resolveGptReasoningProfile(effort.resolveWireRequestedEffort(model, value), liveRow(model))
    const body = responsesBridge.buildOpenaiResponsesRequest({ model, messages: [], ...(profile.wireEffort ? { reasoningEffort: profile.wireEffort } : {}) })
    return body.reasoning?.effort
  }
  const glmWire = (model: string, value: Level | undefined): string | undefined => {
    const requested = effort.resolveWireRequestedEffort(model, value)
    const vocabulary = glmPins.glmEffortsFor(model)
    const wireEffort =
      requested && vocabulary
        ? glmPins.glmAcceptsEffort(model, requested)
          ? requested
          : gptPins.nearestSupportedWireEffort(requested, [...vocabulary])
        : undefined
    const body = zaiCodec.buildZaiChatRequest({ model, system: '', messages: [], ...(wireEffort ? { reasoningEffort: wireEffort } : {}), thinkingEnabled: true })
    return (body as { reasoning_effort?: string }).reasoning_effort
  }
  const compat = (wireModel: string, value: Level | undefined, thinkingEnabled: boolean, model = wireModel) => ({
    wireModel,
    effortValue: effort.resolveWireRequestedEffort(model, value),
    thinkingEnabled,
    maxOutputTokensOverride: undefined,
  })

  slots.setSubModelEffort('advisor', 'xhigh')
  const opus = slots.subModelDispatchEffort('advisor', 'claude-opus-5')
  check('opus-5 · xhigh chosen: the call carries xhigh and output_config.effort is xhigh', opus.effortValue === 'xhigh' && opus.fallback === undefined && anthropicWire('claude-opus-5', opus.effortValue) === 'xhigh', JSON.stringify(opus))
  const sonnet = slots.subModelDispatchEffort('advisor', 'claude-sonnet-4-6')
  const sonnetDefault = effort.resolveEffortTruth('claude-sonnet-4-6', undefined, slots.subModelEffortContext('advisor'))
  check(
    'sonnet-4-6 lacks xhigh: no level rides, the wire is the model default, the receipt says so — never the nearest tier',
    sonnet.effortValue === undefined && /claude-sonnet-4-6 does not offer xhigh — runs @/.test(sonnet.fallback ?? '') && /\(the model default\); xhigh stays saved/.test(sonnet.fallback ?? '') && anthropicWire('claude-sonnet-4-6', sonnet.effortValue) === sonnetDefault.wire && effort.resolveEffortTruth('claude-sonnet-4-6', 'xhigh').wire === 'high' && anthropicWire('claude-sonnet-4-6', sonnet.effortValue) !== 'high',
    JSON.stringify({ sonnet, defaultWire: sonnetDefault.wire }),
  )
  const haiku = slots.subModelDispatchEffort('advisor', 'claude-haiku-4-5-20251001')
  check('a no-dial first-party family: no level, the receipt names the absence and the saved pick', haiku.effortValue === undefined && /claude-haiku-4-5-20251001 has no effort control — xhigh stays saved/.test(haiku.fallback ?? '') && anthropicWire('claude-haiku-4-5-20251001', haiku.effortValue) === undefined, JSON.stringify(haiku))
  slots.setSubModelEffort('advisor', null)
  check('no pick: the call carries nothing and the wire is the model default (opus-5: high)', slots.subModelDispatchEffort('advisor', 'claude-opus-5').effortValue === undefined && anthropicWire('claude-opus-5', undefined) === effort.resolveEffortTruth('claude-opus-5', undefined).wire)

  slots.setSubModelEffort('advisor', 'high')
  const luna = slots.subModelDispatchEffort('advisor', 'gpt-5.6-luna')
  check('luna · high chosen: reasoning.effort is high', luna.effortValue === 'high' && gptWire('gpt-5.6-luna', luna.effortValue) === 'high', JSON.stringify(luna))
  slots.setSubModelEffort('advisor', 'low')
  const deep = slots.subModelDispatchEffort('advisor', 'gpt-5.6-deep')
  check('deep (high|xhigh) · low chosen: no level rides, the wire is its catalogue default (high), never low', deep.effortValue === undefined && /gpt-5.6-deep does not offer low/.test(deep.fallback ?? '') && gptWire('gpt-5.6-deep', deep.effortValue) === 'high', JSON.stringify(deep))
  const voidRow = slots.subModelDispatchEffort('advisor', 'gpt-5.6-void')
  check('a known-empty GPT row: no level, the absence receipt, no key on the wire', voidRow.effortValue === undefined && /gpt-5.6-void has no effort control/.test(voidRow.fallback ?? '') && gptWire('gpt-5.6-void', voidRow.effortValue) === undefined, JSON.stringify(voidRow))
  slots.setSubModelEffort('advisor', 'max')
  const bare = slots.subModelDispatchEffort('advisor', 'gpt-5.6-bare')
  check('an unstated GPT row: the chosen level rides the call for the builder to resolve live; the fixture wire omits the key', bare.effortValue === 'max' && bare.fallback === undefined && gptWire('gpt-5.6-bare', bare.effortValue) === undefined, JSON.stringify(bare))

  const glm = slots.subModelDispatchEffort('advisor', 'glm-5.3')
  check('glm-5.3 · max chosen: reasoning_effort is max', glm.effortValue === 'max' && glmWire('glm-5.3', glm.effortValue) === 'max', JSON.stringify(glm))
  slots.setSubModelEffort('advisor', 'medium')
  const glmMedium = slots.subModelDispatchEffort('advisor', 'glm-5.3')
  check('glm-5.3 (low|high|max) · medium chosen: no level rides and no key is sent — never low, the nearest tier', glmMedium.effortValue === undefined && /glm-5.3 does not offer medium/.test(glmMedium.fallback ?? '') && glmWire('glm-5.3', glmMedium.effortValue) === undefined && effort.resolveEffortTruth('glm-5.3', 'medium').wire === 'low', JSON.stringify(glmMedium))

  slots.setSubModelEffort('advisor', 'low')
  const kimiAdvisor = slots.subModelDispatchEffort('advisor', 'kimi-k3')
  check('kimi-k3 · low chosen: reasoning_effort low on the advisor (thinking off)',
    kimiAdvisor.effortValue === 'low' && (wire.buildMoonshotExtras(compat('kimi-k3', kimiAdvisor.effortValue, false)) as { reasoning_effort?: string }).reasoning_effort === 'low',
    JSON.stringify({ kimiAdvisor }))
  slots.setSubModelEffort('advisor', 'high')
  const dsAdvisor = slots.subModelDispatchEffort('advisor', 'deepseek-flash')
  const dsWire = (value: Level | undefined, thinkingEnabled: boolean): string | undefined =>
    (wire.buildDeepseekExtras(compat('deepseek-flash', value, thinkingEnabled)) as { reasoning_effort?: string }).reasoning_effort
  const dsNested = (value: Level | undefined, thinkingEnabled: boolean): string | undefined =>
    ((wire.buildDeepseekExtras(compat('deepseek-flash', value, thinkingEnabled)) as { thinking?: { reasoning_effort?: string } }).thinking ?? {}).reasoning_effort
  check('deepseek · high chosen: the advisor (thinking off) sends no reasoning_effort, top-level or nested, and the receipt says so', dsAdvisor.effortValue === undefined && /deepseek-flash sends no effort dial on Advisor's thinking-off calls/.test(dsAdvisor.fallback ?? '') && dsWire(dsAdvisor.effortValue, false) === undefined && dsNested(dsAdvisor.effortValue, false) === undefined, JSON.stringify(dsAdvisor))
  slots.setSubModelEffort('advisor', null)

}

section('§4 the copy: one clause for what the model runs; the model-pick receipt names the effort')
hintArea = 'copy'
{
  const clause = (container: Container, model: string): string => slots.subModelEffortClause(container, model)
  slots.setSubModelEffort('advisor', null)
  const opusDefault = effort.resolveEffortTruth('claude-opus-5', undefined, slots.subModelEffortContext('advisor')).label
  check(`no pick: runs @${opusDefault} (the model default)`, clause('advisor', 'claude-opus-5') === `runs @${opusDefault} (the model default)`, clause('advisor', 'claude-opus-5'))
  check('no pick, no effort control: the one absence word', clause('advisor', 'claude-haiku-4-5-20251001') === effort.NO_EFFORT_CONTROL_LABEL, clause('advisor', 'claude-haiku-4-5-20251001'))
  slots.setSubModelEffort('advisor', 'xhigh')
  check('chosen and offered: runs @xhigh (chosen)', clause('advisor', 'claude-opus-5') === 'runs @xhigh (chosen)', clause('advisor', 'claude-opus-5'))
  check('chosen, not offered: the fallback sentence names the default and the saved pick', /^claude-sonnet-4-6 does not offer xhigh — runs @.+ \(the model default\); xhigh stays saved$/.test(clause('advisor', 'claude-sonnet-4-6')), clause('advisor', 'claude-sonnet-4-6'))
  check('chosen over no effort control: the absence and the saved pick', clause('advisor', 'claude-haiku-4-5-20251001') === 'claude-haiku-4-5-20251001 has no effort control — xhigh stays saved and applies when Advisor runs an effort-capable model', clause('advisor', 'claude-haiku-4-5-20251001'))
  slots.setSubModelEffort('advisor', 'max')
  check('an unstated GPT row: runs @default, the pick named as resolved live', clause('advisor', 'gpt-5.6-bare') === 'runs @default (max chosen — resolved live at dispatch)', clause('advisor', 'gpt-5.6-bare'))
  slots.setSubModelEffort('advisor', 'xhigh')
  const pick = slots.setSubModel('advisor', 'claude-opus-5', reads)
  check('the model-pick receipt names the effort beside the model', pick.ok && pick.receipt === 'Advisor model set to Opus 5 (Anthropic), runs @xhigh (chosen) (live on the next note)', JSON.stringify(pick))
  const pick2 = slots.setSubModel('advisor', 'claude-sonnet-4-6', reads)
  check('…and the fallback at the moment the pick stops applying (a model change under a standing pick)', pick2.ok && /Sonnet 4\.6 \(Anthropic\), claude-sonnet-4-6 does not offer xhigh — runs @/.test(pick2.receipt), JSON.stringify(pick2))
  const set = slots.setSubModelEffort('advisor', 'high')
  check("the effort receipt names the pinned model's clause", set.ok && set.receipt === 'Advisor effort set to high — claude-sonnet-4-6 runs @high (chosen)', JSON.stringify(set))
  process.env.MERCURY_EFFORT_LEVEL = 'low'
  check('the env door outranks the dial and the clause says so', clause('advisor', 'claude-sonnet-4-6') === 'runs @low (pinned by MERCURY_EFFORT_LEVEL)', clause('advisor', 'claude-sonnet-4-6'))
  delete process.env.MERCURY_EFFORT_LEVEL
  slots.setSubModel('advisor', null, reads)
  slots.setSubModelEffort('advisor', null)
}

section('§5 the panel, driven: e opens the strip, → moves, ↵ persists and the row says (chosen), esc keeps; a no-control row answers the receipt')
hintArea = 'panel'
{
  const React = (await import('react')).default
  const { render } = await import('../../src/screen/themedRenderer.js')
  const { SubModelPicker } = await import('../../src/commands/submodels/SubModelPicker.js')
  const SYNC_BEGIN = `${ESC}[?2026h`
  const SYNC_END = `${ESC}[?2026l`
  const lastFrame = (output: string): string => {
    const windows: string[] = []
    let cursor = 0
    for (;;) {
      const begin = output.indexOf(SYNC_BEGIN, cursor)
      if (begin === -1) break
      const start = begin + SYNC_BEGIN.length
      const end = output.indexOf(SYNC_END, start)
      if (end === -1) break
      windows.push(output.slice(start, end))
      cursor = end + SYNC_END.length
    }
    for (let i = windows.length - 1; i >= 0; i--) {
      if (stripAnsi(windows[i]!).trim() !== '') return stripAnsi(windows[i]!)
    }
    const HEADER = 'main: '
    const segments = stripAnsi(output).split(HEADER)
    return segments.length > 1 ? HEADER + segments[segments.length - 1]! : stripAnsi(output)
  }
  const mountPanel = async (initialModelId: string) => {
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      isRaw: false,
      setRawMode() { return this },
      ref() { return this },
      unref() { return this },
    })
    const stdout = Object.assign(new PassThrough(), { columns: 120, rows: 40 })
    let output = ''
    stdout.on('data', (chunk: Buffer | string) => { output += chunk.toString() })
    const instance = await render(
      React.createElement(SubModelPicker, { onClose: () => {}, onRoute: () => {}, initialContainer: 'advisor', initialModelId }),
      { stdout: stdout as never, stdin: stdin as never, patchConsole: false },
    )
    await sleep(150)
    return {
      press: async (bytes: string): Promise<void> => { stdin.write(bytes); await sleep(120) },
      frame: (): string => lastFrame(output),
      unmount: (): void => { instance.unmount() },
    }
  }
  const flat = (frame: string): string => frame.replace(/\s+/g, ' ')

  const registry = slots.composeSubModelRegistry()
  const opusRow = registry.entries.find(entry => entry.modelId === 'claude-opus-5')
  check('rig: the live registry offers claude-opus-5 selectable (the fixture Anthropic key)', opusRow?.state === 'selectable', JSON.stringify(opusRow ?? registry.families))
  slots.setSubModelEffort('advisor', null)
  const opusLevels = effort.resolveEffortTruth('claude-opus-5', undefined, slots.subModelEffortContext('advisor')).selectable
  const panel = await mountPanel('claude-opus-5')
  const rest = flat(panel.frame())
  check('at rest the hovered row spells the range and runs @high (the model default)', new RegExp(`effort ${opusLevels.join(' · ')} — runs @high \\(the model default\\)`).test(rest), rest)
  await panel.press('e')
  const opened = flat(panel.frame())
  const stripLine = `effort ${opusLevels.map(l => (l === 'high' ? `[${l}]` : l)).join(' ')}`
  check("e opens the strip with exactly the owner's levels, the bracket on the default", opened.includes(stripLine), opened)
  check('…the note line teaches the strip keys', /Opus 5 · ←→ choose · ↵ sets the advisor effort · esc keeps it/.test(opened), opened)
  await panel.press(`${ESC}[C`)
  check('→ moves the bracket one stop', flat(panel.frame()).includes('[xhigh]'), flat(panel.frame()))
  await panel.press('\r')
  const picked = flat(panel.frame())
  check('↵ persists per container (subModels.effort.advisor)', getGlobalConfig().subModels?.effort?.advisor === 'xhigh', JSON.stringify(getGlobalConfig().subModels))
  check('…the row reads runs @xhigh (chosen) and the receipt paints on the note line', /runs @xhigh \(chosen\)/.test(picked) && /Advisor effort set to xhigh/.test(picked), picked)
  check('…and the strip is gone', !picked.includes('[xhigh] max') && !/←→ choose/.test(picked), picked)
  await panel.press('e')
  check('reopening brackets the chosen level', flat(panel.frame()).includes('[xhigh]'), flat(panel.frame()))
  await panel.press(`${ESC}[D`)
  check('← moves back', flat(panel.frame()).includes('[high]'), flat(panel.frame()))
  await panel.press(ESC)
  await sleep(300)
  const kept = flat(panel.frame())
  check('esc keeps the saved level and closes the strip', getGlobalConfig().subModels?.effort?.advisor === 'xhigh' && !/←→ choose/.test(kept) && /advisor effort kept/.test(kept), kept)
  panel.unmount()

  const llamaRow = registry.entries.find(entry => entry.modelId === 'local/llama3.2:latest')
  check('rig: the discovered local server lists llama3.2 selectable', llamaRow?.state === 'selectable', JSON.stringify(llamaRow ?? registry.families))
  const panel2 = await mountPanel('local/llama3.2:latest')
  await panel2.press('e')
  const answered = flat(panel2.frame())
  check('e over a no-control model answers the receipt on the note line and opens no strip', /local\/llama3\.2:latest has no effort control/.test(answered) && !/←→ choose/.test(answered) && !/\[high\]/.test(answered), answered)
  panel2.unmount()
  slots.setSubModelEffort('advisor', null)
}


console.log('\n' + '═'.repeat(60))
console.log(failures ? `❌ SUBMODEL-EFFORT-DIAL RED (${failures})` : '✅ SUBMODEL-EFFORT-DIAL GREEN')
process.exit(failures ? 1 : 0)
