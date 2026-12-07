import { canonicalWireModelId, declaredRouteOf, type CallModelRoute } from '../roads/routeLaw.js'
import { GEMINI_TIER_ROW } from '../facts/pins/geminiPins.js'
import { isModelAllowed } from './modelAllowlist.js'
import { GPT_DISPLAY_PINS, gptDisplayName, parseGptModelId } from '../facts/pins/gptPins.js'
import { frontierOperatorDecision } from './frontierPolicy.js'
import {
  getDefaultSonnetModel,
  getMarketingNameForModel,
} from './engineModel.js'
import { keyLanePins } from './modelOptions.js'
import { moonshotCatalogueSourceWords } from '../roads/moonshot/moonshotCatalogue.js'
import { deepseekCatalogueSourceWords } from '../roads/deepseek/deepseekCatalogue.js'
import { zaiCatalogueSourceWords } from '../roads/zai/zaiCatalogue.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export interface ProviderFrontierFact {
  modelId: string
  displayName: string
  observedAt?: string
}

export function providerFrontierFact(route: CallModelRoute): ProviderFrontierFact | undefined {
  try {
    switch (route) {
      case 'anthropic': {
        const decision = frontierOperatorDecision()
        const aware = decision.candidates[0]
        if (!aware) return undefined
        return {
          modelId: aware.id,
          displayName: getMarketingNameForModel(aware.id) ?? aware.id,
        }
      }
      case 'openai': {
        let best: { pin: (typeof GPT_DISPLAY_PINS)[number]; major: number; minor: number } | undefined
        for (const pin of GPT_DISPLAY_PINS) {
          const identity = parseGptModelId(pin.id)
          if (!identity) continue
          if (
            best === undefined ||
            identity.major > best.major ||
            (identity.major === best.major && identity.minor > best.minor)
          ) {
            best = { pin, major: identity.major, minor: identity.minor }
          }
        }
        if (!best) return undefined
        return { modelId: best.pin.id, displayName: best.pin.displayName, observedAt: best.pin.observedAt }
      }
      case 'xai': {
        const { xaiCatalogueRows } = require('../roads/xai/xaiCatalogue.js') as typeof import('../roads/xai/xaiCatalogue.js')
        const row = xaiCatalogueRows().rows[0]
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'meta': {
        const { newestMetaModel, metaCatalogueRows } = require('../roads/meta/metaCatalogue.js') as typeof import('../roads/meta/metaCatalogue.js')
        const row = metaCatalogueRows().rows.find(row => row.id === newestMetaModel())
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'mistral': {
        const { mistralCatalogueRows } = require('../roads/mistral/mistralCatalogue.js') as typeof import('../roads/mistral/mistralCatalogue.js')
        const row = mistralCatalogueRows().rows[0]
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'zai':
      case 'moonshot':
      case 'deepseek': {
        const pin = keyLanePins(route)[0]
        if (!pin) return undefined
        const liveWords = route === 'deepseek' ? deepseekCatalogueSourceWords() : route === 'moonshot' ? moonshotCatalogueSourceWords() : zaiCatalogueSourceWords()
        if (liveWords !== undefined) return { modelId: pin.id, displayName: pin.displayName }
        return { modelId: pin.id, displayName: pin.displayName, observedAt: pin.observedAt }
      }
      case 'gemini':
      case 'openrouter':
      case 'openai-compat':
      case 'local':
      case 'zen':
      case 'together':
      case 'groq':
      case 'melious':
      case 'orcarouter':
      case 'cerebras':
      case 'fireworks':
      case 'devin':
      case 'bedrock':
        return undefined
      case 'minimax': {
        const { minimaxCatalogueRows } = require('../roads/minimax/minimaxCatalogue.js') as typeof import('../roads/minimax/minimaxCatalogue.js')
        const row = minimaxCatalogueRows().rows[0]
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'cohere': {
        const { cohereCatalogueRows } = require('../roads/cohere/cohereCatalogue.js') as typeof import('../roads/cohere/cohereCatalogue.js')
        const row = cohereCatalogueRows().rows[0]
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'qwen': {
        const { qwenCatalogueRows } = require('../roads/qwen/qwenCatalogue.js') as typeof import('../roads/qwen/qwenCatalogue.js')
        const row = qwenCatalogueRows().rows[0]
        return row ? { modelId: row.id, displayName: row.displayName } : undefined
      }
      case 'huggingface': {
        const { getCachedHuggingfaceCatalogue } =
          require('../roads/huggingface/huggingfaceCatalogue.js') as typeof import('../roads/huggingface/huggingfaceCatalogue.js')
        const live = getCachedHuggingfaceCatalogue()?.models[0]
        if (live) {
          const { huggingfaceSlugModelName } =
            require('../facts/pins/huggingfacePins.js') as typeof import('../facts/pins/huggingfacePins.js')
          return { modelId: `huggingface/${live.id}`, displayName: huggingfaceSlugModelName(live.id) }
        }
        const { HUGGINGFACE_DISPLAY_PINS } =
          require('../facts/pins/huggingfacePins.js') as typeof import('../facts/pins/huggingfacePins.js')
        const pin = HUGGINGFACE_DISPLAY_PINS[0]
        if (!pin) return undefined
        return { modelId: `huggingface/${pin.id}`, displayName: pin.displayName, observedAt: pin.observedAt }
      }
      case 'nous': {
        const { getNousModelOptions, NOUS_MODEL_PREFIX } =
          require('../roads/nous/nousCatalogue.js') as typeof import('../roads/nous/nousCatalogue.js')
        const row = getNousModelOptions().find(option => option.value.startsWith(NOUS_MODEL_PREFIX) && option.unavailable === undefined)
        return row ? { modelId: row.value, displayName: row.label } : undefined
      }
    }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

type GptRank = { id: string; major: number; minor: number }

function newerThan(a: GptRank, b: GptRank): boolean {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor)
}

const OPENAI_SESSION_TIER = 'sol'

export function openaiSessionDefault(served: readonly string[]): ProviderFrontierFact | undefined {
  const general: Array<GptRank & { variant: string; pin: (typeof GPT_DISPLAY_PINS)[number] }> = []
  for (const pin of GPT_DISPLAY_PINS) {
    const identity = parseGptModelId(pin.id)
    if (identity && pin.variantKind === undefined && pin.status !== 'deprecated' && served.includes(pin.id)) general.push({ id: pin.id, major: identity.major, minor: identity.minor, variant: identity.variant, pin })
  }
  let newest: GptRank | undefined
  for (const row of general) if (newest === undefined || newerThan(row, newest)) newest = row
  if (newest === undefined) return undefined
  const release = general.filter(row => row.major === newest.major && row.minor === newest.minor)
  const pick = release.find(row => row.variant === OPENAI_SESSION_TIER) ?? release[0]!
  return { modelId: pick.pin.id, displayName: pick.pin.displayName, observedAt: pick.pin.observedAt }
}

function openaiServedIds(): string[] | undefined {
  const { resolveOpenaiAccount } =
    require('../roads/openai/openaiAccounts.js') as typeof import('../roads/openai/openaiAccounts.js')
  const { qualifiedGptCandidates } =
    require('../roads/openai/openaiCatalogue.js') as typeof import('../roads/openai/openaiCatalogue.js')
  const account = resolveOpenaiAccount()
  if (!account) return undefined
  return qualifiedGptCandidates('specialist', account.kind).map(candidate => candidate.identity.canonicalId)
}

export function openaiLightChoice(served: readonly string[], ceiling: { major: number; minor: number } | undefined): string | undefined {
  if (!ceiling) return undefined
  let best: GptRank | undefined
  for (const raw of served) {
    const identity = parseGptModelId(raw)
    if (!identity || identity.variant !== '') continue
    const below = identity.major < ceiling.major || (identity.major === ceiling.major && identity.minor < ceiling.minor)
    if (!below) continue
    const row = { id: identity.canonicalId, major: identity.major, minor: identity.minor }
    if (best === undefined || newerThan(row, best)) best = row
  }
  return best?.id
}

export function providerLightFact(route: CallModelRoute): ProviderFrontierFact | undefined {
  try {
    switch (route) {
      case 'anthropic': {
        const modelId = getDefaultSonnetModel()
        return { modelId, displayName: getMarketingNameForModel(modelId) ?? modelId }
      }
      case 'openai': {
        const frontier = providerFrontierFact('openai')
        const ceiling = frontier ? parseGptModelId(frontier.modelId) : undefined
        const served = openaiServedIds()
        if (!ceiling || !served) return undefined
        const modelId = openaiLightChoice(served, ceiling)
        if (!modelId) return undefined
        return { modelId, displayName: gptDisplayName(modelId) ?? modelId }
      }
      default:
        return undefined
    }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function labelCandidates(route: CallModelRoute): string[] {
  switch (route) {
    case 'anthropic': {
      const { isClaudeAISubscriber, getAuthTokenSource } = require('../sign-in/credentials/auth.js') as typeof import('../sign-in/credentials/auth.js')
      const { getCachedAnthropicDoorCatalogue } = require('../roads/anthropic/anthropicCatalogue.js') as typeof import('../roads/anthropic/anthropicCatalogue.js')
      const door = isClaudeAISubscriber() ? 'subscription' : getAuthTokenSource().source === 'ANTHROPIC_AUTH_TOKEN' ? 'bearer' : 'api-key'
      return getCachedAnthropicDoorCatalogue(door)?.models.map(row => row.id) ?? []
    }
    case 'openai': return openaiServedIds() ?? []
    case 'gemini': {
      const { resolveGeminiAccount } = require('../roads/gemini/geminiAccounts.js') as typeof import('../roads/gemini/geminiAccounts.js')
      const { geminiGenerateModels, getCachedGeminiCatalogue } = require('../roads/gemini/geminiCatalogue.js') as typeof import('../roads/gemini/geminiCatalogue.js')
      const source = resolveGeminiAccount()?.kind
      return source ? geminiGenerateModels(getCachedGeminiCatalogue(source)).map(row => row.id) : []
    }
    case 'openrouter': {
      const { resolveOpenrouterAccount } = require('../roads/openrouter/openrouterAccounts.js') as typeof import('../roads/openrouter/openrouterAccounts.js')
      const { getCachedOpenrouterCatalogue } = require('../roads/openrouter/openrouterCatalogue.js') as typeof import('../roads/openrouter/openrouterCatalogue.js')
      const account = resolveOpenrouterAccount()
      return account ? getCachedOpenrouterCatalogue(account.keySource)?.models.filter(row => row.outputModalities?.includes('text')).map(row => `openrouter/${row.id}`) ?? [] : []
    }
    case 'melious': {
      const { getCachedMeliousCatalogue } = require('../roads/melious/meliousCatalogue.js') as typeof import('../roads/melious/meliousCatalogue.js')
      return getCachedMeliousCatalogue()?.models.map(row => `melious/${row.id}`) ?? []
    }
    case 'nous': {
      const { getCachedNousCatalogue } = require('../roads/nous/nousCatalogue.js') as typeof import('../roads/nous/nousCatalogue.js')
      return getCachedNousCatalogue()?.models.map(row => `nous/${row.id}`) ?? []
    }
    case 'huggingface':
    case 'openai-compat':
    case 'local': return []
    default: return keyLanePins(route).filter(row => row.listedLive).map(row => row.id)
  }
}

function labelPrice(id: string, route: CallModelRoute): { inputTokens: number; outputTokens: number } | undefined {
  if (route === 'melious') {
    const { meliousListedModel } = require('../roads/melious/meliousCatalogue.js') as typeof import('../roads/melious/meliousCatalogue.js')
    const rate = meliousListedModel(id)?.pricing
    return rate && { inputTokens: rate.inputPerMtokEUR, outputTokens: rate.outputPerMtokEUR }
  }
  if (route === 'together') {
    const { getCachedTogetherCatalogue, togetherListedModel } = require('../roads/together/togetherCatalogue.js') as typeof import('../roads/together/togetherCatalogue.js')
    const rate = togetherListedModel(getCachedTogetherCatalogue(), id)?.pricing
    if (rate?.input !== undefined && rate.output !== undefined) return { inputTokens: rate.input, outputTokens: rate.output }
  }
  const { resolveModelPricing } = require('../usage/modelCost.js') as typeof import('../usage/modelCost.js')
  const { basis, costs } = resolveModelPricing(route === 'gemini' ? id.replace(GEMINI_TIER_ROW, '') : id)
  return basis === 'recorded' ? costs : undefined
}

export function labelModelOnRoute(seat: string, route: CallModelRoute): string {
  try {
    const ceiling = labelPrice(seat, route)
    if (!ceiling) return seat
    let best = seat
    let lowest = ceiling.inputTokens + ceiling.outputTokens
    for (const id of labelCandidates(route)) {
      if (id === seat || declaredRouteOf(id) !== route || !canonicalWireModelId(id).ok || !isModelAllowed(id)) continue
      const costs = labelPrice(id, route)
      if (!costs || costs.inputTokens > ceiling.inputTokens || costs.outputTokens > ceiling.outputTokens) continue
      const rate = costs.inputTokens + costs.outputTokens
      if (rate < lowest) {
        best = id
        lowest = rate
      }
    }
    return best
  } catch (error) {
    passedOver(error)
    return seat
  }
}
