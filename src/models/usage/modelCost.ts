import { setHasUnknownModelCost } from '../../boot/process-state/processState.js'
import { usageCount } from '../../engine/request-parts/emptyUsage.js'
import { operatorModelFacts } from '../catalogue/modelOverrides.js'
import { deepseekDisplayPin, deepseekRatePeriod } from '../facts/pins/deepseekPins.js'
import { metaDisplayPin } from '../facts/pins/metaPins.js'
import { mistralDisplayPin } from '../facts/pins/mistralPins.js'
import { geminiPricePin, geminiPriceTierFor } from '../facts/pins/geminiPins.js'
import { huggingfaceDisplayPin } from '../facts/pins/huggingfacePins.js'
import type { CallModelRoute } from '../roads/idSpaces.js'
import { kimiDisplayPin } from '../facts/pins/kimiPins.js'
import { gptDisplayPin, gptPriceTierFor } from '../facts/pins/gptPins.js'
import { declaredRouteOf } from '../roads/routeLaw.js'
import { glmPricePin } from '../facts/pins/glmPins.js'
import { zenDisplayPin } from '../facts/pins/zenPins.js'
import { minimaxDisplayPin } from '../facts/pins/minimaxPins.js'
import { togetherDisplayPin } from '../facts/pins/togetherPins.js'
import { cohereDisplayPin } from '../facts/pins/coherePins.js'
import { groqDisplayPin } from '../facts/pins/groqPins.js'
import { cerebrasDisplayPin } from '../facts/pins/cerebrasPins.js'
import { fireworksDisplayPin } from '../facts/pins/fireworksPins.js'
import { bedrockDisplayPin } from '../facts/pins/bedrockPins.js'
import { getCanonicalName, getDefaultEngineModelSetting, type ModelShortName } from '../catalogue/engineModel.js'
import { ALL_MODEL_CONFIGS, familyHeadOf } from '../facts/builtInModelTable.js'
import { passedOver } from '../../platform/errors/passedOver.js'


type ModelCosts = {
  inputTokens: number
  outputTokens: number
  promptCacheWriteTokens: number
  promptCacheReadTokens: number
  longWritePerInput?: number
  fastMultiplier?: number
  webSearchRequests: number
}

export type PricingBasis = 'recorded' | 'floor' | 'family-estimate' | 'unpriced'

export interface ResolvedModelPricing {
  costs: ModelCosts
  basis: PricingBasis
  missingCache?: { read: boolean; write: boolean }
}

const WEB_SEARCH_PER_REQUEST = 0.01
const OPENAI_WEB_SEARCH_TOOL_PER_CALL = 0.01
const OPENAI_12H_WRITE_PER_INPUT = 2.5

function tierFromInputOutput(input: number, output: number): ModelCosts {
  return {
    inputTokens: input,
    outputTokens: output,
    promptCacheWriteTokens: input * 1.25,
    promptCacheReadTokens: input * 0.1,
    webSearchRequests: WEB_SEARCH_PER_REQUEST,
  }
}

const COST_TIER_2_10: ModelCosts = tierFromInputOutput(2, 10)
const COST_TIER_3_15: ModelCosts = tierFromInputOutput(3, 15)
const COST_TIER_15_75: ModelCosts = tierFromInputOutput(15, 75)
const COST_TIER_5_25: ModelCosts = tierFromInputOutput(5, 25)
const COST_TIER_10_50: ModelCosts = tierFromInputOutput(10, 50)
const COST_FABLE_5_1: ModelCosts = {
  ...COST_TIER_10_50,
  promptCacheReadTokens: 0.25,
}
const COST_FABLE_5_2: ModelCosts = {
  ...tierFromInputOutput(8, 40),
  promptCacheReadTokens: 0.2,
}
const COST_OPUS_5_5: ModelCosts = {
  ...tierFromInputOutput(4, 20),
  promptCacheReadTokens: 0.2,
}
const COST_SONNET_5_5: ModelCosts = { ...COST_TIER_2_10, promptCacheReadTokens: 0.1 }
const COST_HAIKU_45: ModelCosts = tierFromInputOutput(1, 5)
const COST_HAIKU_55: ModelCosts = tierFromInputOutput(0.1, 0.5)
const COST_HAIKU_55_LONG: ModelCosts = tierFromInputOutput(0.5, 2.5)

const COST_LOCAL_SERVER: ModelCosts = {
  inputTokens: 0,
  outputTokens: 0,
  promptCacheWriteTokens: 0,
  promptCacheReadTokens: 0,
  webSearchRequests: 0,
}

const COST_UNPRICED: ModelCosts = { ...COST_LOCAL_SERVER }

const MODEL_COSTS: Record<ModelShortName, ModelCosts> = {
  'claude-haiku-4-5': COST_HAIKU_45,
  'claude-haiku-5-5': COST_HAIKU_55,
  'claude-sonnet-4-5': COST_TIER_3_15,
  'claude-sonnet-4-6': COST_TIER_3_15,
  'claude-sonnet-5': COST_TIER_2_10,
  'claude-sonnet-5-5': COST_SONNET_5_5,
  'claude-opus-4-1': COST_TIER_15_75,
  'claude-opus-4-5': COST_TIER_5_25,
  'claude-opus-4-6': COST_TIER_5_25,
  'claude-opus-5': COST_TIER_5_25,
  'claude-opus-5-5': COST_OPUS_5_5,
  'claude-fable-5': COST_TIER_10_50,
  'claude-fable-5-1': COST_FABLE_5_1,
  'claude-fable-5-2': COST_FABLE_5_2,
}

type UsageLike = {
  service_tier?: string | null
  input_tokens: number
  output_tokens: number
  request_started_at_ms?: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null
  server_tool_use?: { web_search_requests?: number } | null
}

function engineTier(
  pin:
    | { costInPerMtok?: number; costOutPerMtok?: number; cachedInPerMtok?: number; cacheWritePerMtok?: number }
    | undefined,
): ModelCosts | undefined {
  if (!pin || pin.costInPerMtok === undefined || pin.costOutPerMtok === undefined) return undefined
  return {
    inputTokens: pin.costInPerMtok,
    outputTokens: pin.costOutPerMtok,
    promptCacheWriteTokens: pin.cacheWritePerMtok ?? pin.costInPerMtok,
    promptCacheReadTokens: pin.cachedInPerMtok ?? pin.costInPerMtok * 0.1,
    webSearchRequests: 0,
  }
}

const recorded = (costs: ModelCosts | undefined): ResolvedModelPricing | undefined =>
  costs === undefined ? undefined : { costs, basis: 'recorded' }

const FIRST_PARTY_FALLBACK_TIER: ModelCosts = COST_TIER_5_25

function firstPartyCosts(model: string, promptTokens: number | undefined): ModelCosts | undefined {
  const canonical = getCanonicalName(model)
  if (canonical === 'claude-haiku-5-5' && promptTokens !== undefined && promptTokens > 100_000) return COST_HAIKU_55_LONG
  return MODEL_COSTS[canonical]
}

function firstPartyPricing(model: string, promptTokens: number | undefined): ResolvedModelPricing {
  const tier = firstPartyCosts(model, promptTokens)
  if (tier) return { costs: tier, basis: 'recorded' }
  const head = familyHeadOf(model)
  const estimateFrom = head !== null ? ALL_MODEL_CONFIGS[head].firstParty : firstPartyDefaultSetting()
  if (estimateFrom !== undefined) {
    const fallback = firstPartyCosts(estimateFrom, promptTokens)
    if (fallback) return { costs: fallback, basis: 'family-estimate' }
  }
  return { costs: FIRST_PARTY_FALLBACK_TIER, basis: 'family-estimate' }
}

function firstPartyDefaultSetting(): string | undefined {
  const defaultModel = getDefaultEngineModelSetting()
  return typeof defaultModel === 'string' && declaredRouteOf(defaultModel) === 'anthropic' ? defaultModel : undefined
}

function perMtokFromPerToken(perToken: string | undefined): number | undefined {
  if (perToken === undefined) return undefined
  const value = Number(perToken)
  return Number.isFinite(value) && value >= 0 ? value * 1e6 : undefined
}

function openrouterCataloguePricing(model: string): ResolvedModelPricing | undefined {
  let listed: { pricing?: { prompt?: string; completion?: string; inputCacheRead?: string; inputCacheWrite?: string } } | undefined
  try {
    const { openrouterListedModel } =
      require('../roads/openrouter/openrouterCatalogue.js') as typeof import('../roads/openrouter/openrouterCatalogue.js')
    listed = openrouterListedModel(model)
  } catch (error) {
    passedOver(error)
    return undefined
  }
  const input = perMtokFromPerToken(listed?.pricing?.prompt)
  const output = perMtokFromPerToken(listed?.pricing?.completion)
  if (input === undefined || output === undefined) return undefined
  const cacheRead = perMtokFromPerToken(listed?.pricing?.inputCacheRead)
  const cacheWrite = perMtokFromPerToken(listed?.pricing?.inputCacheWrite)
  return {
    costs: {
      inputTokens: input,
      outputTokens: output,
      promptCacheWriteTokens: cacheWrite ?? input,
      promptCacheReadTokens: cacheRead ?? input,
      webSearchRequests: 0,
    },
    basis: 'recorded',
  }
}

function nousCataloguePricing(model: string, promptTokens: number | undefined): ResolvedModelPricing | undefined {
  type Rates = { prompt?: string; completion?: string; inputCacheRead?: string; inputCacheWrite?: string }
  let listed: { pricing?: Rates & { overrides?: ReadonlyArray<Rates & { minPromptTokens: number }> } } | undefined
  try {
    const { nousListedModel } =
      require('../roads/nous/nousCatalogue.js') as typeof import('../roads/nous/nousCatalogue.js')
    listed = nousListedModel(model)
  } catch (error) {
    passedOver(error)
    return undefined
  }
  const base = listed?.pricing
  const tier = promptTokens === undefined
    ? undefined
    : (base?.overrides ?? []).filter(row => promptTokens >= row.minPromptTokens).sort((a, b) => b.minPromptTokens - a.minPromptTokens)[0]
  const rate = (field: keyof Rates): number | undefined => {
    const value = perMtokFromPerToken(tier?.[field] ?? base?.[field])
    return value === undefined ? undefined : Number(value.toPrecision(12))
  }
  const input = rate('prompt')
  const output = rate('completion')
  if (input === undefined || output === undefined) return undefined
  const cacheRead = rate('inputCacheRead')
  const cacheWrite = rate('inputCacheWrite')
  return {
    costs: {
      inputTokens: input,
      outputTokens: output,
      promptCacheWriteTokens: cacheWrite ?? input,
      promptCacheReadTokens: cacheRead ?? input,
      webSearchRequests: 0,
    },
    basis: 'recorded',
  }
}

function huggingfaceFloorPricing(model: string): ResolvedModelPricing | undefined {
  const pin = huggingfaceDisplayPin(model)
  if (!pin || pin.priceFloorInPerMtok === undefined || pin.priceFloorOutPerMtok === undefined) return undefined
  const costs = engineTier({ costInPerMtok: pin.priceFloorInPerMtok, costOutPerMtok: pin.priceFloorOutPerMtok })
  return costs === undefined ? undefined : { costs, basis: 'floor' }
}

function deepseekPricing(model: string, startedAtMs: number | undefined): ResolvedModelPricing | undefined {
  const resolved = recorded(engineTier(deepseekDisplayPin(model)))
  if (resolved === undefined || startedAtMs === undefined) return resolved
  const period = deepseekRatePeriod(startedAtMs)
  if (period === 'holiday-unknown') return { ...resolved, basis: 'family-estimate' }
  if (period !== 'off-peak') return resolved
  return { basis: resolved.basis, costs: {
    inputTokens: resolved.costs.inputTokens / 2, outputTokens: resolved.costs.outputTokens / 2,
    promptCacheReadTokens: resolved.costs.promptCacheReadTokens / 2,
    promptCacheWriteTokens: resolved.costs.promptCacheWriteTokens / 2, webSearchRequests: resolved.costs.webSearchRequests,
  } }
}

function utcDayOf(startedAtMs: number | undefined): string | undefined {
  const date = new Date(startedAtMs ?? NaN)
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : undefined
}

type PricingOwner = (model: string, promptTokens: number | undefined, startedAtMs: number | undefined) => ResolvedModelPricing | undefined

const PRICING_OWNERS: Record<CallModelRoute, PricingOwner> = {
  anthropic: (model, promptTokens) => firstPartyPricing(model, promptTokens),
  openai: (model, promptTokens, startedAtMs) => {
    const pin = gptDisplayPin(model)
    const price = pin === undefined ? undefined : gptPriceTierFor(pin, promptTokens, utcDayOf(startedAtMs))
    const tier = engineTier(price)
    return recorded(tier === undefined ? undefined : { ...tier, ...(pin?.fastMultiplier === undefined ? {} : { fastMultiplier: pin.fastMultiplier }), ...(price?.cacheWritePerMtok !== undefined ? { longWritePerInput: OPENAI_12H_WRITE_PER_INPUT } : {}), webSearchRequests: OPENAI_WEB_SEARCH_TOOL_PER_CALL })
  },
  zai: model => recorded(engineTier(glmPricePin(model))),
  moonshot: model => recorded(engineTier(kimiDisplayPin(model))),
  deepseek: (model, _promptTokens, startedAtMs) => deepseekPricing(model, startedAtMs),
  xai: (model, promptTokens) => {
    const { xaiModelFacts } = require('../roads/xai/xaiCatalogue.js') as typeof import('../roads/xai/xaiCatalogue.js')
    const pin = xaiModelFacts(model)
    return recorded(engineTier(pin?.longContext && promptTokens !== undefined && promptTokens >= (pin.longContextThreshold ?? Infinity) ? pin.longContext : pin))
  },
  meta: (model, promptTokens) => {
    const pin = metaDisplayPin(model)
    return recorded(engineTier(pin?.longContext && promptTokens !== undefined && promptTokens > (pin.longContextThreshold ?? Infinity) ? pin.longContext : pin))
  },
  gemini: (model, promptTokens, startedAtMs) => {
    const pin = geminiPricePin(model)
    return pin === undefined ? undefined : recorded(engineTier(geminiPriceTierFor(pin, promptTokens, utcDayOf(startedAtMs))))
  },
  openrouter: model => openrouterCataloguePricing(model),
  huggingface: model => huggingfaceFloorPricing(model),
  local: model => {
    const { localRecordFor } = require('../roads/local/localCatalogue.js') as typeof import('../roads/local/localCatalogue.js')
    const record = localRecordFor(model)
    return record === undefined || record.executionOrigin?.kind === 'remote' ? undefined : { costs: COST_LOCAL_SERVER, basis: 'recorded' }
  },
  'openai-compat': () => undefined,
  mistral: model => recorded(engineTier(mistralDisplayPin(model))),
  nous: (model, promptTokens) => nousCataloguePricing(model, promptTokens),
  zen: (model, promptTokens) => {
    const pin = zenDisplayPin(model)
    const { zenListedPrice } = require('../roads/zen/zenCatalogue.js') as typeof import('../roads/zen/zenCatalogue.js')
    return recorded(engineTier(zenListedPrice(model) ?? (pin?.longContext && promptTokens !== undefined && promptTokens > (pin.longContextThreshold ?? Infinity) ? pin.longContext : pin)))
  },
  minimax: (model, promptTokens) => {
    const pin = minimaxDisplayPin(model)
    return recorded(engineTier(pin?.longContext && promptTokens !== undefined && promptTokens > (pin.longContextThreshold ?? Infinity) ? pin.longContext : pin))
  },
  together: model => recorded(engineTier(togetherDisplayPin(model))),
  cohere: model => recorded(engineTier(cohereDisplayPin(model))),
  groq: model => recorded(engineTier(groqDisplayPin(model))),
  melious: () => undefined,
  orcarouter: model => {
    const { orcarouterListedModel } = require('../roads/orcarouter/orcarouterCatalogue.js') as typeof import('../roads/orcarouter/orcarouterCatalogue.js')
    const price = orcarouterListedModel(model)?.pricing
    if (price?.prompt === undefined || price.completion === undefined) return undefined
    return recorded({ inputTokens: price.prompt * 1e6, outputTokens: price.completion * 1e6, promptCacheReadTokens: price.prompt * 1e6, promptCacheWriteTokens: price.prompt * 1e6, webSearchRequests: 0 })
  },
  cerebras: model => recorded(engineTier(cerebrasDisplayPin(model))),
  fireworks: model => recorded(engineTier(fireworksDisplayPin(model))),
  qwen: (model, promptTokens) => {
    const { qwenResolvedPricing } = require('../roads/qwen/qwenPricing.js') as typeof import('../roads/qwen/qwenPricing.js')
    return qwenResolvedPricing(model, promptTokens)
  },
  devin: () => undefined,
  bedrock: model => recorded(engineTier(bedrockDisplayPin(model))),
}

export function resolveModelPricing(model: string, opts?: { promptTokens?: number; startedAtMs?: number }): ResolvedModelPricing {
  const route = declaredRouteOf(model)
  const resolved = route === null ? undefined : PRICING_OWNERS[route](model, opts?.promptTokens, opts?.startedAtMs)
  const base: ResolvedModelPricing = resolved ?? { costs: COST_UNPRICED, basis: 'unpriced' }
  const prices = operatorModelFacts(model)?.prices
  if (!prices) return base
  const missingCache = {
    read: base.missingCache?.read === true && prices.cacheRead === undefined,
    write: base.missingCache?.write === true && prices.cacheWrite === undefined,
  }
  return { costs: { ...base.costs, inputTokens: prices.input ?? base.costs.inputTokens, outputTokens: prices.output ?? base.costs.outputTokens,
    promptCacheReadTokens: prices.cacheRead ?? base.costs.promptCacheReadTokens, promptCacheWriteTokens: prices.cacheWrite ?? base.costs.promptCacheWriteTokens },
    ...(missingCache.read || missingCache.write ? { basis: 'unpriced', missingCache } : {
      basis: base.missingCache || (prices.input !== undefined && prices.output !== undefined) ? 'recorded' : base.basis,
    }) }
}

export function modelPricingBasis(model: string): PricingBasis {
  return resolveModelPricing(model).basis
}

export function statedChargeUSD(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function priceRequest(resolvedModel: string, usage: UsageLike, stated?: number): { costUSD: number; basis: PricingBasis | 'wire-stated' } {
  const charge = statedChargeUSD(stated)
  if (charge !== undefined) return { costUSD: charge, basis: 'wire-stated' }
  const input = usageCount(usage.input_tokens)
  const output = usageCount(usage.output_tokens)
  const reads = usageCount(usage.cache_read_input_tokens)
  const writes = usageCount(usage.cache_creation_input_tokens)
  const longWrites = Math.min(writes, usageCount(usage.cache_creation?.ephemeral_1h_input_tokens))
  const searches = usageCount(usage.server_tool_use?.web_search_requests)
  const pricing = resolveModelPricing(resolvedModel, { promptTokens: input + reads + writes, startedAtMs: usage.request_started_at_ms })
  const { costs, missingCache } = pricing
  const basis = missingCache && !(missingCache.read && reads > 0) && !(missingCache.write && writes > 0) ? 'recorded' : pricing.basis
  if (basis !== 'recorded') setHasUnknownModelCost()
  const longWritePrice = missingCache?.write ? 0 : operatorModelFacts(resolvedModel)?.prices?.cacheWrite ?? (costs.longWritePerInput ?? 2) * costs.inputTokens
  const tokens = input * costs.inputTokens / 1_000_000 +
    output * costs.outputTokens / 1_000_000 +
    reads * costs.promptCacheReadTokens / 1_000_000 +
    (writes - longWrites) * costs.promptCacheWriteTokens / 1_000_000 +
    longWrites * longWritePrice / 1_000_000
  const multiplier = usage.service_tier === 'priority' ? costs.fastMultiplier ?? 1 : 1
  return { costUSD: tokens * multiplier + searches * costs.webSearchRequests, basis }
}

export function calculateUSDCost(resolvedModel: string, usage: UsageLike): number {
  return priceRequest(resolvedModel, usage).costUSD
}
