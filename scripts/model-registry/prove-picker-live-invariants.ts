#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
delete process.env.MERCURY_EFFORT_LEVEL

writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ credentials: { googleSignInAtOwnRisk: true } }))
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

const { modelChoiceOf, orderedModelChoices } = await import('../../src/commands/model/picker/rows.ts')
const { hasAlias, isModelRow } = await import('../../src/models/facts/modelPickerGroups.ts')
const { selectableEffortLevels } = await import('../../src/models/effort/effort.ts')
const { effortVocabularyFor } = await import('../../src/models/facts/capabilities.ts')
const { getModelOptions, ANTHROPIC_MODEL_GROUP } = await import('../../src/models/catalogue/modelOptions.ts')
const { __resetGeminiCatalogueForTest, refreshGeminiCatalogue, getGeminiModelOptions, geminiEffortVocabularyFor } = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const { buildGeminiRequest } = await import('../../src/models/roads/gemini/geminiCodec.ts')
const { buildGeminiExtras, buildXaiExtras, buildDeepseekExtras, buildMoonshotExtras, buildOpenrouterExtras, buildLocalExtras, buildHostedExtras } = await import('../../src/models/roads/openaicompat/compatWire.ts')
const { resolveGptReasoningProfile } = await import('../../src/models/roads/openai/openaiCatalogue.ts')
const { xaiDisplayName } = await import('../../src/models/facts/pins/xaiPins.ts')
const { mistralDisplayName } = await import('../../src/models/facts/pins/mistralPins.ts')
const { metaDisplayName } = await import('../../src/models/facts/pins/metaPins.ts')
const { cohereDisplayName } = await import('../../src/models/facts/pins/coherePins.ts')
const { minimaxDisplayName } = await import('../../src/models/facts/pins/minimaxPins.ts')
const { qwenDisplayName } = await import('../../src/models/facts/pins/qwenPins.ts')
const { deepseekDisplayName } = await import('../../src/models/facts/pins/deepseekPins.ts')
const { glmDisplayName, glmAcceptsEffort } = await import('../../src/models/facts/pins/glmPins.ts')
const { kimiDisplayName } = await import('../../src/models/facts/pins/kimiPins.ts')
const { groqDisplayName } = await import('../../src/models/facts/pins/groqPins.ts')
const { cerebrasDisplayName } = await import('../../src/models/facts/pins/cerebrasPins.ts')
const { fireworksDisplayName } = await import('../../src/models/facts/pins/fireworksPins.ts')
const { bedrockDisplayPin } = await import('../../src/models/facts/pins/bedrockPins.ts')
const { zenDisplayName } = await import('../../src/models/facts/pins/zenPins.ts')
const { togetherDisplayPin } = await import('../../src/models/facts/pins/togetherPins.ts')
const { buildMistralExtras } = await import('../../src/models/roads/mistral/mistralCallModel.ts')
const { buildMetaExtras } = await import('../../src/models/roads/meta/metaCallModel.ts')
const { buildCohereExtras } = await import('../../src/models/roads/cohere/cohereCallModel.ts')
const { buildMinimaxExtras } = await import('../../src/models/roads/minimax/minimaxCallModel.ts')
const { buildQwenExtras } = await import('../../src/models/roads/qwen/qwenCallModel.ts')
const { buildGroqExtras } = await import('../../src/models/roads/groq/groqCallModel.ts')
const { buildCerebrasExtras } = await import('../../src/models/roads/cerebras/cerebrasCallModel.ts')
const { buildFireworksExtras } = await import('../../src/models/roads/fireworks/fireworksCallModel.ts')
const { buildBedrockExtras } = await import('../../src/models/roads/bedrock/bedrockCallModel.ts')
const { buildTogetherExtras } = await import('../../src/models/roads/together/togetherCallModel.ts')
const { buildZenExtras } = await import('../../src/models/roads/zen/zenCallModel.ts')
const { buildMeliousExtras } = await import('../../src/models/roads/melious/meliousCallModel.ts')
const { refreshMeliousCatalogue, meliousCatalogueRows, meliousWireId } = await import('../../src/models/roads/melious/meliousCatalogue.ts')
const { refreshOrcarouterCatalogue, orcarouterCatalogueRows } = await import('../../src/models/roads/orcarouter/orcarouterCatalogue.ts')
const { refreshOpenrouterCatalogue, getOpenrouterModelOptions, openrouterEffortVocabularyFor } = await import('../../src/models/roads/openrouter/openrouterCatalogue.ts')
const { refreshNousCatalogue, getNousModelOptions, nousEffortVocabularyFor } = await import('../../src/models/roads/nous/nousCatalogue.ts')
const { registerDefaultProviderCapabilities } = await import('../../src/models/roads/registerCapabilities.ts')
const { knownModelsReference } = await import('../../src/integrations/resources/adapters/models.ts')

type ModelOption = import('../../src/models/catalogue/modelOptions.ts').ModelOption
type ModelChoice = import('../../src/commands/model/picker/MercuryModelPicker.tsx').ModelChoice

registerDefaultProviderCapabilities()

let failures = 0
let checks = 0
function check(name: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

function buildPickerChoices(options: readonly ModelOption[]): ModelChoice[] {
  const raw = options.map(opt => modelChoiceOf(opt, undefined))
  return orderedModelChoices(raw, '')
}

function stripPrefix(id: string): string {
  return id.replace(/^(?:google|openrouter|nous|orcarouter|melious|groq|cerebras|fireworks|zen|together|local|hf|devin|bedrock)\//i, '').replace(/^compat\/[^/]+\//i, '')
}

function checkGroupNameInvariants(road: string, choices: readonly ModelChoice[]): void {
  const modelRows = choices.filter(isModelRow)
  const unnamed = modelRows.filter(row => !hasAlias(row) || row.name.trim() === stripPrefix(row.id))
  check(
    `${road}: every live row has a display name (never empty or raw id)`,
    modelRows.length > 0 && unnamed.length === 0,
    unnamed.map(row => `${row.id} -> ${JSON.stringify(row.name)}`).join(', '),
  )
  const byBucket = new Map<string, Map<string, string[]>>()
  for (const row of modelRows) {
    const bucketKey = `${row.group}::${row.door ?? ''}`
    let names = byBucket.get(bucketKey)
    if (!names) {
      names = new Map()
      byBucket.set(bucketKey, names)
    }
    const key = row.name.trim().toLowerCase()
    const ids = names.get(key) ?? []
    ids.push(`${row.id} (${row.name})`)
    names.set(key, ids)
  }
  const collisions: string[] = []
  for (const [bucket, names] of byBucket) {
    for (const [, ids] of names) {
      if (ids.length > 1) collisions.push(`${bucket}: ${ids.join(' == ')}`)
    }
  }
  check(
    `${road}: no two rows in one group share a display name`,
    collisions.length === 0,
    collisions.join('; '),
  )
}

function geminiWireAcceptsEffort(id: string, level: string, vocabulary: readonly string[]): boolean {
  const wireId = id.startsWith('google/') ? id.slice('google/'.length) : id
  const extra = buildGeminiExtras({ wireModel: wireId, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, acceptsEffort: vocabulary.length > 0, vocabulary })
  if (extra.reasoning_effort !== level) return false
  const native = buildGeminiRequest({ model: wireId, messages: [{ role: 'user', content: 'hi' }], extra }, [])
  const thinking = native.generationConfig?.thinkingConfig as Record<string, unknown> | undefined
  if (level === 'xhigh' && wireId.endsWith('-xhigh')) return thinking === undefined
  if (level === 'xhigh') return thinking?.thinkingLevel === 'XHIGH'
  if (wireId.startsWith('claude-')) return typeof thinking?.thinkingBudget === 'number' && thinking.includeThoughts === true
  if (wireId.startsWith('gemini-2.5')) return typeof thinking?.thinkingBudget === 'number'
  return thinking?.thinkingLevel === level.toUpperCase()
}

try {
  console.log('— §1 Gemini Google sign-in (plan): exact picture list + unnamed/colliding/effort/variant rows —')
  {
    writeFileSync(join(proofHome, '.gemini-auth.json'), JSON.stringify({
      version: 1,
      preferredSource: 'plan',
      plan: {
        tokens: { accessToken: 'ya29.invariants-fixture', refreshToken: '1//refresh-fixture', accessTokenExpiresAtMs: Date.now() + 3_600_000 },
        projectId: 'project-invariants-123',
        tier: { paid: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } },
        tierReadAtMs: Date.now(),
      },
    }))
    __resetGeminiCatalogueForTest()
    const rosterModels: Record<string, Record<string, unknown>> = {
      tab_flash_lite_preview: { maxTokens: 16_384 },
      'gemini-4-hydrogen-tiered-xhigh': { displayName: 'Gemini 4 Hydrogen (XHigh)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-hydrogen-high': { maxTokens: 1_048_576, supportsThinking: true },
      'gemini-2.5-flash-lite': { maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-hydrogen-sonar': { maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-hydrogen-xhigh': { displayName: 'Gemini 4 Hydrogen (XHigh)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-hydrogen-medium': { displayName: 'Gemini 4 Hydrogen (Medium)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-hydrogen-low': { displayName: 'Gemini 4 Hydrogen (Low)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-neon-medium': { displayName: 'Gemini 4 Neon (Medium)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-neon-low': { displayName: 'Gemini 4 Neon (Low)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-neon-xhigh': { displayName: 'Gemini 4 Neon (XHigh)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-carbon-high': { displayName: 'Gemini 4 Carbon (High)', maxTokens: 1_048_576, supportsThinking: true },
      'gemini-4-argon-high': { displayName: 'Gemini 4 Argon (High)', maxTokens: 1_048_576, supportsThinking: true },
      'claude-sonnet-5-5-low': { displayName: 'Claude Sonnet 5.5 (Low)', maxTokens: 200_000, supportsThinking: true },
      'claude-sonnet-5-5-high': { displayName: 'Claude Sonnet 5.5 (High)', maxTokens: 200_000, supportsThinking: true },
      'claude-opus-5-5-low': { displayName: 'Claude Opus 5.5 (Low)', maxTokens: 200_000, supportsThinking: true },
      'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)', maxTokens: 200_000, supportsThinking: true },
      'gemini-3-flash': { displayName: 'Gemini 3 Flash', maxTokens: 1_048_576, supportsThinking: true },
    }
    await refreshGeminiCatalogue('plan', {
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({ models: rosterModels }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch,
    })
    const choices = buildPickerChoices(getGeminiModelOptions())
    checkGroupNameInvariants('gemini-plan', choices)
    const byId = new Map(choices.map(row => [row.id, row.name]))
    check(
      'gemini-plan: all 6 previously dashed rows carry clear names',
      byId.get('google/tab_flash_lite_preview') === 'Tab Flash Lite Preview'
        && byId.get('gemini-2.5-flash-lite') === 'Gemini 2.5 Flash-Lite'
        && byId.get('gemini-4-hydrogen-high') === 'Gemini 4 Hydrogen (High)'
        && byId.get('gemini-4-hydrogen-xhigh') === 'Gemini 4 Hydrogen (XHigh)'
        && byId.get('gemini-4-hydrogen-tiered-xhigh') === 'Gemini 4 Hydrogen Tiered (XHigh)'
        && byId.get('gemini-4-hydrogen-sonar') === 'Gemini 4 Hydrogen Sonar',
      JSON.stringify(Object.fromEntries(['google/tab_flash_lite_preview', 'gemini-2.5-flash-lite', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-xhigh', 'gemini-4-hydrogen-tiered-xhigh', 'gemini-4-hydrogen-sonar'].map(id => [id, byId.get(id)]))),
    )
    const hydrogenOrder = choices.filter(row => row.id.startsWith('gemini-4-hydrogen-')).map(row => row.id)
    check(
      'gemini-plan: Hydrogen effort rows order Low < Medium < High < XHigh < Tiered (XHigh) < Sonar',
      hydrogenOrder.join(',') === 'gemini-4-hydrogen-low,gemini-4-hydrogen-medium,gemini-4-hydrogen-high,gemini-4-hydrogen-xhigh,gemini-4-hydrogen-tiered-xhigh,gemini-4-hydrogen-sonar',
      hydrogenOrder.join(','),
    )
    const tabLevels = selectableEffortLevels('google/tab_flash_lite_preview')
    check('gemini-plan: tab_flash_lite_preview exposes no effort levels', tabLevels.length === 0, JSON.stringify(tabLevels))
    const sonarLevels = selectableEffortLevels('gemini-4-hydrogen-sonar')
    check('gemini-plan: gemini-4-hydrogen-sonar restricts selectable effort to low only', sonarLevels.join(',') === 'low', JSON.stringify(sonarLevels))
    for (const row of choices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const wireVocab = row.id === 'gemini-4-hydrogen-sonar'
        ? ['low']
        : row.id === 'google/tab_flash_lite_preview'
          ? []
          : row.id.endsWith('-xhigh')
            ? ['low', 'medium', 'high', 'xhigh']
            : ['low', 'medium', 'high']
      const bad = shown.filter(level => !geminiWireAcceptsEffort(row.id, level, wireVocab))
      check(`gemini-plan effort wire: ${row.id} (${shown.join(',') || 'none'})`, bad.length === 0, `bad=${bad.join(',')}`)
    }
    rmSync(join(proofHome, '.gemini-auth.json'), { force: true })
    __resetGeminiCatalogueForTest()
  }

  console.log('— §2 Gemini API key (/v1beta/models): colliding, unknown, and gemini-3-pro-preview effort —')
  {
    process.env.GEMINI_API_KEY = 'AIza-INVARIANTS-000000000000000'
    process.env.MERCURY_GEMINI_API_BASE = 'https://fixture.invalid/v1beta'
    __resetGeminiCatalogueForTest()
    await refreshGeminiCatalogue('api-key', {
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        models: [
          { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
          { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
          { name: 'models/gemini-3-pro-preview', displayName: 'Gemini 3 Pro Preview', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 3.5 Flash Lite', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
          { name: 'models/gemini-2.5-flash-lite', displayName: 'Gemini 3.5 Flash Lite', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
          { name: 'models/gemini-4.5-preview', inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const choices = buildPickerChoices(getGeminiModelOptions())
    checkGroupNameInvariants('gemini-api-key', choices)
    const pro3Levels = selectableEffortLevels('gemini-3-pro-preview')
    check('gemini-api-key: gemini-3-pro-preview exposes low,high only (no medium)', pro3Levels.join(',') === 'low,high', JSON.stringify(pro3Levels))
    for (const row of choices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const wireVocab = row.id === 'gemini-3-pro-preview' ? ['low', 'high'] : geminiEffortVocabularyFor(row.id)
      const bad = shown.filter(level => !geminiWireAcceptsEffort(row.id, level, wireVocab))
      check(`gemini-api-key effort wire: ${row.id} (${shown.join(',') || 'none'})`, bad.length === 0, `bad=${bad.join(',')}`)
    }
    delete process.env.GEMINI_API_KEY
    delete process.env.MERCURY_GEMINI_API_BASE
    __resetGeminiCatalogueForTest()
  }

  console.log('— §3 Anthropic (/v1/models): declared + undeclared live rows —')
  {
    const options = getModelOptions({
      anthropicCredentialed: () => true,
      anthropicLiveRows: () => [
        { id: 'claude-opus-5-7', displayName: 'Claude Opus 5.7', doors: ['Anthropic API key'] },
        { id: 'claude-sonnet-5-7-preview', displayName: '', doors: ['Anthropic API key'] },
      ],
    }).filter(opt => opt.group === undefined || opt.group === ANTHROPIC_MODEL_GROUP)
    const choices = buildPickerChoices(options)
    checkGroupNameInvariants('anthropic', choices)
    const byId = new Map(choices.map(row => [row.id, row.name]))
    check(
      'anthropic: undeclared live rows carry vendor display name or derived name',
      byId.get('claude-opus-5-7') === 'Claude Opus 5.7' && byId.get('claude-sonnet-5-7-preview') === 'Claude Sonnet 5.7 Preview',
      JSON.stringify([byId.get('claude-opus-5-7'), byId.get('claude-sonnet-5-7-preview')]),
    )
    for (const row of choices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const view = effortVocabularyFor(row.id)
      const vocab = view.kind === 'ladder' || view.kind === 'provider' ? view.vocabulary : []
      const bad = shown.filter(level => !vocab.includes(level))
      check(`anthropic effort wire: ${row.id}`, bad.length === 0, `bad=${bad.join(',')}`)
    }
  }

  console.log('— §4 OpenAI (subscription + api-key shapes): known, unparsed, colliding, and effort-suffixed —')
  {
    const liveModels = [
      { id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningEffortsStated: true },
      { id: 'gpt-6.2-sol-2026-11-01', displayName: 'GPT-6.2 Sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningEffortsStated: true },
      { id: 'gpt-6.2-sol-2026-12-01', displayName: 'GPT-6.2 Sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], reasoningEffortsStated: true },
      { id: 'gpt-7-frontier-preview-high', displayName: undefined, supportedReasoningEfforts: ['low', 'medium', 'high'], reasoningEffortsStated: true },
      { id: 'gpt-7-frontier-preview-low', displayName: undefined, supportedReasoningEfforts: ['low', 'medium', 'high'], reasoningEffortsStated: true },
    ]
    const options: ModelOption[] = liveModels.map(m => ({
      value: m.id,
      label: m.displayName ?? m.id,
      description: '',
      group: 'Mercury — GPT models',
      statedContextWindow: 1_050_000,
    }))
    const choices = buildPickerChoices(options)
    checkGroupNameInvariants('openai', choices)
    for (const m of liveModels) {
      const bad = m.supportedReasoningEfforts.filter(level => resolveGptReasoningProfile(level, m).wireEffort !== level)
      check(`openai effort wire: ${m.id}`, bad.length === 0, `bad=${bad.join(',')}`)
    }
  }

  console.log('— §5 Key-lane roads (xAI, Mistral, Meta, Cohere, MiniMax, Qwen, DeepSeek, Z.AI, Moonshot, Groq, Cerebras, Fireworks, Amazon Bedrock, Together, Zen) —')
  {
    const keyLanes: Array<{
      road: string
      group: string
      rows: Array<{ id: string; label: string; wireCheck: (level: string) => boolean }>
    }> = [
      {
        road: 'xai',
        group: 'Mercury — xAI models',
        rows: ['grok-4.7', 'grok-4.20-0309-non-reasoning', 'grok-5-preview', 'grok-5-preview-high', 'grok-5-preview-low'].map(id => ({
          id,
          label: xaiDisplayName(id),
          wireCheck: level => {
            const view = effortVocabularyFor(id)
            const vocabulary = view.kind === 'provider' ? view.vocabulary : []
            return buildXaiExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, vocabulary }).reasoning_effort === level
          },
        })),
      },
      {
        road: 'mistral',
        group: 'Mercury — Mistral models',
        rows: ['mistral-large-4', 'mistral-medium-3-5', 'codestral-2508', 'mistral-large-5-preview'].map(id => ({
          id,
          label: mistralDisplayName(id),
          wireCheck: level => buildMistralExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'meta',
        group: 'Mercury — Meta models',
        rows: ['muse-spark-1.3', 'muse-spark-1.3-contributor', 'muse-spark-1.4', 'muse-spark-1.4-contributor'].map(id => ({
          id,
          label: metaDisplayName(id),
          wireCheck: level => buildMetaExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'cohere',
        group: 'Mercury — Cohere models',
        rows: ['command-a-plus-05-2026', 'command-a-03-2025', 'command-a-next-2026'].map(id => ({
          id,
          label: cohereDisplayName(id),
          wireCheck: level => buildCohereExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'minimax',
        group: 'Mercury — MiniMax models',
        rows: ['MiniMax-M3.1-Flash', 'MiniMax-M3', 'MiniMax-M4-Preview'].map(id => ({
          id,
          label: minimaxDisplayName(id),
          wireCheck: level => buildMinimaxExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'qwen',
        group: 'Mercury — Qwen models',
        rows: ['qwen4-max', 'qwen3.8-max', 'qwen3-coder-flash', 'qwen4.5-flash'].map(id => ({
          id,
          label: qwenDisplayName(id),
          wireCheck: level => buildQwenExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'deepseek',
        group: 'Mercury — DeepSeek models',
        rows: ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-v5-preview'].map(id => ({
          id,
          label: deepseekDisplayName(id),
          wireCheck: level => buildDeepseekExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'zai',
        group: 'Mercury — Z.AI models',
        rows: ['glm-5.3', 'glm-5.2', 'glm-6-preview'].map(id => ({
          id,
          label: glmDisplayName(id),
          wireCheck: level => glmAcceptsEffort(id, level),
        })),
      },
      {
        road: 'moonshot',
        group: 'Mercury — Moonshot models',
        rows: ['kimi-k3', 'kimi-k2.6', 'kimi-k4-preview'].map(id => ({
          id,
          label: kimiDisplayName(id) ?? id,
          wireCheck: level => buildMoonshotExtras({ wireModel: id, effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'groq',
        group: 'Mercury — Groq models',
        rows: ['groq/openai/gpt-oss-120b', 'groq/llama-3.3-70b-versatile', 'groq/acme/fast-model-70b'].map(id => ({
          id,
          label: groqDisplayName(id),
          wireCheck: level => buildGroqExtras({ wireModel: id.slice('groq/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'cerebras',
        group: 'Mercury — Cerebras models',
        rows: ['cerebras/gpt-oss-120b', 'cerebras/gemma-4-31b', 'cerebras/llama-4-scout-17b'].map(id => ({
          id,
          label: cerebrasDisplayName(id),
          wireCheck: level => buildCerebrasExtras({ wireModel: id.slice('cerebras/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'fireworks',
        group: 'Mercury — Fireworks models',
        rows: ['fireworks/accounts/fireworks/models/kimi-k3', 'fireworks/accounts/fireworks/models/new-coder-32b'].map(id => ({
          id,
          label: fireworksDisplayName(id),
          wireCheck: level => buildFireworksExtras({ wireModel: id.slice('fireworks/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'bedrock',
        group: 'Mercury — Amazon Bedrock models',
        rows: ['bedrock/global.amazon.ergo-1.0', 'bedrock/us.amazon.ergo-1.0'].map(id => ({
          id,
          label: bedrockDisplayPin(id)?.displayName ?? id,
          wireCheck: level => buildBedrockExtras(bedrockDisplayPin(id)!, { wireModel: id.slice('bedrock/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'together',
        group: 'Mercury — Together AI models',
        rows: ['together/openai/gpt-oss-120b', 'together/deepseek-ai/DeepSeek-V4-Pro-0813', 'together/org-a/shared-chat', 'together/org-b/shared-chat'].map(id => ({
          id,
          label: togetherDisplayPin(id)?.displayName ?? id.slice('together/'.length),
          wireCheck: level => buildTogetherExtras({ wireModel: id.slice('together/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
      {
        road: 'zen',
        group: 'Mercury — OpenCode Zen models',
        rows: ['zen/gpt-6.2-astra', 'zen/big-pickle', 'zen/zen-preview-free'].map(id => ({
          id,
          label: zenDisplayName(id),
          wireCheck: level => buildZenExtras({ wireModel: id.slice('zen/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort === level,
        })),
      },
    ]

    for (const lane of keyLanes) {
      const options: ModelOption[] = lane.rows.map(row => ({
        value: row.id,
        label: row.label,
        description: '',
        group: lane.group,
        liveUnknown: true,
      }))
      const choices = buildPickerChoices(options)
      checkGroupNameInvariants(lane.road, choices)
      for (const row of lane.rows) {
        const shown = selectableEffortLevels(row.id)
        const bad = shown.filter(level => !row.wireCheck(level))
        check(`${lane.road} effort wire: ${row.id} (${shown.join(',') || 'none'})`, bad.length === 0, `bad=${bad.join(',')}`)
      }
    }
  }

  console.log('— §6 Gateway & carrier roads (OpenRouter, Nous, OrcaRouter, Melious, HuggingFace, Devin, Local, Compat) —')
  {
    process.env.OPENROUTER_API_KEY = 'sk-or-invariants-not-real'
    await refreshOpenrouterCatalogue('env', {
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        data: [
          { id: 'anthropic/claude-sonnet-4.6', name: 'Anthropic: Claude Sonnet 4.6', context_length: 200_000, supported_parameters: ['reasoning'], reasoning: { supported_efforts: ['low', 'medium', 'high', 'max'] } },
          { id: 'acme/new-reasoner', context_length: 128_000, supported_parameters: ['reasoning'] },
          { id: 'vendor-a/llama-4', name: 'Llama 4', context_length: 128_000 },
          { id: 'vendor-b/llama-4', name: 'Llama 4', context_length: 128_000 },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const orChoices = buildPickerChoices(getOpenrouterModelOptions())
    checkGroupNameInvariants('openrouter', orChoices)
    for (const row of orChoices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const vocabulary = openrouterEffortVocabularyFor(row.id)
      const bad = shown.filter(level => {
        const extra = buildOpenrouterExtras({ wireModel: row.id.slice('openrouter/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, vocabulary })
        return (extra.reasoning as { effort?: string } | undefined)?.effort !== level
      })
      check(`openrouter effort wire: ${row.id}`, bad.length === 0, `bad=${bad.join(',')}`)
    }
    delete process.env.OPENROUTER_API_KEY

    process.env.NOUS_API_KEY = 'sk-nous-invariants-not-real'
    await refreshNousCatalogue({
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        data: [
          { id: 'nousresearch/hermes-4-70b', name: 'Hermes 4 70B', context_length: 131_072, supported_parameters: ['reasoning'] },
          { id: 'nousresearch/hermes-5-preview', context_length: 262_144, supported_parameters: ['reasoning'] },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const nousChoices = buildPickerChoices(getNousModelOptions())
    checkGroupNameInvariants('nous', nousChoices)
    for (const row of nousChoices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const vocabulary = nousEffortVocabularyFor(row.id)
      const bad = shown.filter(level => {
        const extra = buildOpenrouterExtras({ wireModel: row.id.slice('nous/'.length), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, vocabulary })
        return (extra.reasoning as { effort?: string } | undefined)?.effort !== level
      })
      check(`nous effort wire: ${row.id}`, bad.length === 0, `bad=${bad.join(',')}`)
    }
    delete process.env.NOUS_API_KEY

    process.env.ORCAROUTER_API_KEY = 'orca-invariants-not-real'
    await refreshOrcarouterCatalogue({
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        data: [
          { id: 'orcarouter/auto', name: 'OrcaRouter Auto', context_length: 200_000 },
          { id: 'openai/gpt-4o-mini', name: 'openai/gpt-4o-mini', context_length: 128_000 },
          { id: 'anthropic/claude-opus-5-7', context_length: 1_000_000 },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const orcaChoices = buildPickerChoices(orcarouterCatalogueRows().rows.map(row => ({
      value: row.id,
      label: row.displayName,
      description: '',
      group: 'Mercury — OrcaRouter models',
      statedContextWindow: row.contextWindow,
      liveUnknown: true,
    })))
    checkGroupNameInvariants('orcarouter', orcaChoices)
    for (const row of orcaChoices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const view = effortVocabularyFor(row.id)
      const vocab = view.kind === 'provider' ? view.vocabulary : []
      check(`orcarouter effort wire: ${row.id}`, shown.every(level => vocab.includes(level)), shown.join(','))
    }
    delete process.env.ORCAROUTER_API_KEY

    process.env.MELIOUS_API_KEY = 'melious-invariants-not-real'
    await refreshMeliousCatalogue({
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        data: [
          { id: 'acme/reasoner-1', _meta: { type: 'chat', context_length: 131_072, reasoning_effort: 'medium' } },
          { id: 'acme/plain-chat', _meta: { type: 'chat', context_length: 131_072 } },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const meliousChoices = buildPickerChoices(meliousCatalogueRows().rows.map(row => ({
      value: row.id,
      label: row.displayName,
      description: '',
      group: 'Mercury — Melious AI models',
      statedContextWindow: row.contextWindow,
      liveUnknown: true,
    })))
    checkGroupNameInvariants('melious', meliousChoices)
    for (const row of meliousChoices.filter(isModelRow)) {
      const shown = selectableEffortLevels(row.id)
      const bad = shown.filter(level => buildMeliousExtras({ wireModel: meliousWireId(row.id), effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined }).reasoning_effort !== level)
      check(`melious effort wire: ${row.id}`, bad.length === 0, `bad=${bad.join(',')}`)
    }
    delete process.env.MELIOUS_API_KEY

    const carrierStatic: Array<{ road: string; group: string; ids: string[]; given?: Record<string, string> }> = [
      { road: 'huggingface', group: 'Mercury — HuggingFace models', ids: ['hf/Qwen/Qwen3-Coder-480B', 'hf/meta-llama/Llama-4-Scout'] },
      { road: 'devin', group: 'Mercury — Devin models', ids: ['devin/swe-1.5', 'devin/swe-2-preview'] },
      { road: 'local', group: 'Mercury — Local models', ids: ['local/qwen3.5-35b-a3b', 'local/llama-4-scout'], given: { 'local/qwen3.5-35b-a3b': 'qwen3.5-35b-a3b', 'local/llama-4-scout': 'Llama 4 Scout 17B' } },
      { road: 'compat', group: 'Mercury — Custom endpoints', ids: ['compat/myhost/custom-model-v2-high', 'compat/myhost/custom-model-v2-low'], given: { 'compat/myhost/custom-model-v2-high': 'custom-model-v2-high', 'compat/myhost/custom-model-v2-low': 'custom-model-v2-low' } },
    ]
    for (const carrier of carrierStatic) {
      const choices = buildPickerChoices(carrier.ids.map(id => ({
        value: id,
        label: carrier.given?.[id] ?? id,
        description: '',
        group: carrier.group,
        liveUnknown: true,
      })))
      if (carrier.given === undefined) checkGroupNameInvariants(carrier.road, choices)
      else {
        const rows = choices.filter(isModelRow)
        const renamed = rows.filter(row => row.name !== carrier.given?.[row.id])
        check(`${carrier.road}: every row keeps the name its catalogue gives it, the user's id or the server's own name, as 1.1.2 painted it`, rows.length === carrier.ids.length && renamed.length === 0, `${renamed.map(row => `${row.id} -> ${JSON.stringify(row.name)}`).join(', ')} — choiceNameOf in src/commands/model/picker/rows.ts must name a local or configured-endpoint row by its label, and normalizePickerRows in src/models/facts/liveModelName.ts must keep it`)
      }
      if (carrier.road === 'local') {
        for (const level of ['low', 'medium', 'high', 'max']) {
          const extra = buildLocalExtras({ wireModel: 'qwen3.5-35b-a3b', effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, server: 'ollama', acceptsEffort: true })
          check(`local effort wire: ollama ${level}`, extra.reasoning_effort === level, JSON.stringify(extra))
        }
      }
      if (carrier.road === 'compat') {
        const order = choices.filter(isModelRow).map(row => row.id)
        check('compat: the endpoint\'s -high and -low ids come out in the order the catalogue gave them, not sorted as effort tiers', order.join(',') === carrier.ids.join(','), `${order.join(',')} — orderVariantSiblings in src/models/facts/liveModelName.ts must leave a row namedByTheUser (src/commands/model/picker/rows.ts) in the catalogue's order`)
        for (const level of ['low', 'medium', 'high']) {
          const extra = buildHostedExtras({ wireModel: 'custom-model-v2', effortValue: level, thinkingEnabled: true, maxOutputTokensOverride: undefined, dialect: 'vllm', vocabulary: ['low', 'medium', 'high'] })
          check(`compat effort wire: vllm ${level}`, extra.reasoning_effort === level, JSON.stringify(extra))
        }
      }
    }
  }

  console.log('— §6 the known page (mercury://models/known): every pin of every family, signed in or not, reads as the picker reads that id —')
  {
    const known = await knownModelsReference()
    const pins = known.providers.flatMap(page => page.models.map(row => ({ provider: page.provider, id: row.id, name: row.displayName })))
    const fix = 'knownModelsReference (src/integrations/resources/adapters/models.ts) names each pin with deriveLiveModelName (src/models/facts/liveModelName.ts), the function modelChoiceOf names a hosted picker row with'
    const unnamed = pins.filter(pin => [pin.id, stripPrefix(pin.id), ''].includes(pin.name.trim()))
    check(`known: each of the ${pins.length} pins carries a name, never empty or its raw id`, pins.length > 0 && unnamed.length === 0, `${unnamed.map(pin => `${pin.provider} ${pin.id} -> ${JSON.stringify(pin.name)}`).join(', ')} — ${fix}`)
    const pickerName = (id: string, label: string): string => buildPickerChoices([{ value: id, label, description: '' }]).find(row => row.id === id)?.name ?? ''
    const unlike = pins.filter(pin => pickerName(pin.id, pin.name) !== pin.name)
    check('known: each pin reads as the picker names that id under that name', unlike.length === 0, `${unlike.map(pin => `${pin.provider} ${pin.id}: page "${pin.name}", picker "${pickerName(pin.id, pin.name)}"`).join(', ')} — ${fix}`)
    const gemini = pins.filter(pin => pin.provider === 'gemini')
    process.env.GEMINI_API_KEY = 'AIza-INVARIANTS-000000000000000'
    process.env.MERCURY_GEMINI_API_BASE = 'https://fixture.invalid/v1beta'
    __resetGeminiCatalogueForTest()
    await refreshGeminiCatalogue('api-key', {
      force: true,
      fetchImpl: (async () => new Response(JSON.stringify({
        models: gemini.map(pin => ({ name: `models/${pin.id}`, inputTokenLimit: 1_048_576, supportedGenerationMethods: ['generateContent'], thinking: true })),
      }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
    })
    const painted = new Map(buildPickerChoices(getGeminiModelOptions()).filter(isModelRow).map(row => [row.id, row.name]))
    const geminiUnlike = gemini.filter(pin => painted.get(pin.id) !== pin.name)
    check(`known: each of the ${gemini.length} Gemini pins reads as the picker paints that id from a live list that names none`, gemini.length > 0 && geminiUnlike.length === 0, `${geminiUnlike.map(pin => `${pin.id}: page "${pin.name}", picker "${painted.get(pin.id) ?? 'no row'}"`).join(', ')} — ${fix}`)
    delete process.env.GEMINI_API_KEY
    delete process.env.MERCURY_GEMINI_API_BASE
    __resetGeminiCatalogueForTest()
  }
} finally {
  rmSync(proofHome, { recursive: true, force: true })
}

console.log(`\nprove-picker-live-invariants: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
