import type { CallModelRoute } from '../facts/providerRoute.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { MODEL_ALIASES } from '../facts/aliases.js'
import { MISTRAL_HOSTED_DEEPSEEK_IDS } from '../facts/pins/mistralPins.js'
import { BEDROCK_QUALIFIED_IDS } from '../facts/pins/bedrockPins.js'
import { isFirstPartyAnthropicBaseUrl } from '../facts/providers.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'

export type { CallModelRoute }

export interface ProviderIdSpace {
  route: Exclude<CallModelRoute, 'anthropic'>
  qualifiedPrefix?: string
  heldIds?: readonly string[]
  barePrefixes?: readonly string[]
  bareAliases?: readonly string[]
  bareModelIds?: readonly string[]
  innerGrammar?: 'segments-2' | 'segments-1-or-2' | 'named'
}

export const PROVIDER_ID_SPACES: readonly ProviderIdSpace[] = [
  { route: 'openai-compat', qualifiedPrefix: 'compat/', innerGrammar: 'named' },
  { route: 'openrouter', qualifiedPrefix: 'openrouter/', innerGrammar: 'segments-2' },
  { route: 'huggingface', qualifiedPrefix: 'huggingface/', innerGrammar: 'segments-2' },
  { route: 'local', qualifiedPrefix: 'local/', innerGrammar: 'named' },
  { route: 'zai', barePrefixes: ['glm-'], bareAliases: ['glm'] },
  { route: 'openai', barePrefixes: ['gpt-'], bareAliases: ['gpt'] },
  { route: 'moonshot', barePrefixes: ['kimi-', 'moonshot-'], bareAliases: ['kimi'] },
  { route: 'deepseek', barePrefixes: ['deepseek-'], bareAliases: ['deepseek'] },
  { route: 'xai', barePrefixes: ['grok-'], bareAliases: ['grok'] },
  { route: 'meta', barePrefixes: ['muse-'], bareAliases: ['muse'] },
  { route: 'gemini', qualifiedPrefix: 'google/', innerGrammar: 'named', barePrefixes: ['gemini-'], bareAliases: ['gemini'] },
  { route: 'mistral', barePrefixes: ['mistral-', 'ministral-', 'codestral-', 'zai-glm-'], bareAliases: ['mistral'], bareModelIds: MISTRAL_HOSTED_DEEPSEEK_IDS },
  { route: 'nous', qualifiedPrefix: 'nous/', innerGrammar: 'segments-2' },
  { route: 'together', qualifiedPrefix: 'together/', innerGrammar: 'segments-2' },
  { route: 'minimax', barePrefixes: ['minimax-'], bareAliases: ['minimax'] },
  { route: 'cohere', barePrefixes: ['command-', 'north-', 'c4ai-aya-', 'tiny-aya-'], bareAliases: ['cohere'] },
  { route: 'groq', qualifiedPrefix: 'groq/', innerGrammar: 'named' },
  { route: 'melious', qualifiedPrefix: 'melious/', innerGrammar: 'named' },
  { route: 'orcarouter', qualifiedPrefix: 'orcarouter/', innerGrammar: 'segments-1-or-2' },
  { route: 'cerebras', qualifiedPrefix: 'cerebras/', innerGrammar: 'named' },
  { route: 'fireworks', qualifiedPrefix: 'fireworks/', innerGrammar: 'named' },
  { route: 'qwen', barePrefixes: ['qwen-', 'qwen4', 'qwen3', 'qwen2', 'qwq-', 'qvq-'], bareAliases: ['qwen'] },
  { route: 'devin', qualifiedPrefix: 'devin/', innerGrammar: 'named' },
  { route: 'bedrock', qualifiedPrefix: 'bedrock/', innerGrammar: 'named', heldIds: BEDROCK_QUALIFIED_IDS },
  { route: 'zen', qualifiedPrefix: 'zen/', innerGrammar: 'named' },
]

export const COMPAT_MODEL_PREFIX = 'compat/'

export type LiveListFamily = 'moonshot' | 'deepseek' | 'xai' | 'meta' | 'openai' | 'gemini' | 'mistral' | 'minimax' | 'cohere' | 'qwen'

export const LIVE_LIST_FAMILIES: readonly LiveListFamily[] = ['moonshot', 'deepseek', 'xai', 'meta', 'openai', 'gemini', 'mistral', 'minimax', 'cohere', 'qwen']

type LiveIdsReader = { cachedLiveIds?: (env?: NodeJS.ProcessEnv) => ReadonlySet<string> }

function liveIdsReaderOf(family: LiveListFamily): LiveIdsReader {
  switch (family) {
    case 'moonshot':
      return require('./moonshot/moonshotCatalogue.js') as LiveIdsReader
    case 'deepseek':
      return require('./deepseek/deepseekCatalogue.js') as LiveIdsReader
    case 'xai':
      return require('./xai/xaiCatalogue.js') as LiveIdsReader
    case 'meta':
      return require('./meta/metaCatalogue.js') as LiveIdsReader
    case 'openai':
      return require('./openai/openaiCatalogue.js') as LiveIdsReader
    case 'gemini':
      return require('./gemini/geminiCatalogue.js') as LiveIdsReader
    case 'mistral':
      return require('./mistral/mistralCatalogue.js') as LiveIdsReader
    case 'minimax':
      return require('./minimax/minimaxCatalogue.js') as LiveIdsReader
    case 'cohere':
      return require('./cohere/cohereCatalogue.js') as LiveIdsReader
    case 'qwen':
      return require('./qwen/qwenCatalogue.js') as LiveIdsReader
  }
}

export function cachedLiveIdsOf(family: LiveListFamily, env: Record<string, string | undefined> = hostEnv()): ReadonlySet<string> | undefined {
  try {
    return liveIdsReaderOf(family).cachedLiveIds?.(env as NodeJS.ProcessEnv)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function liveListedRouteOf(
  model: string,
  env: Record<string, string | undefined> = hostEnv(),
): LiveListFamily | undefined {
  const lowered = model.trim().replace(ANNOTATION_RE, '').toLowerCase()
  if (lowered === '' || lowered.includes('/')) return undefined
  for (const family of LIVE_LIST_FAMILIES) {
    if (cachedLiveIdsOf(family, env)?.has(lowered)) return family
  }
  return undefined
}

export function qualifiedIdSpaceOf(model: string, env: Record<string, string | undefined> = hostEnv()): ProviderIdSpace | undefined {
  const lowered = model.trim().toLowerCase()
  return PROVIDER_ID_SPACES.find(
    space => space.qualifiedPrefix !== undefined && lowered.startsWith(space.qualifiedPrefix) && (space.heldIds === undefined || space.heldIds.includes(lowered.replace(ANNOTATION_RE, '')) || isFirstPartyAnthropicBaseUrl(env)),
  )
}

export function isQualifiedProviderId(model: string): boolean {
  return qualifiedIdSpaceOf(model) !== undefined
}

export function isCarrierShapedId(model: string): boolean {
  return model.includes('/') || qualifiedIdSpaceOf(model) !== undefined
}


export const FIRST_PARTY_ID_MARK = 'claude-'

const FIRST_PARTY_ALIASES: ReadonlySet<string> = new Set([
  ...MODEL_ALIASES.map(alias => alias.replace(/\[1m\]$/i, '')),
  'sonnet5',
  'sonnet55',
  'haiku55',
  'opus5',
  'opus55',
])

export const FIRST_PARTY_MODEL_ENV_PINS = [
  'MERCURY_MODEL',
  'MERCURY_DEFAULT_OPUS_MODEL',
  'MERCURY_DEFAULT_SONNET_MODEL',
  'MERCURY_DEFAULT_HAIKU_MODEL',
  'MERCURY_DEFAULT_FABLE_MODEL',
  'MERCURY_CUSTOM_MODEL_OPTION',
] as const

const ANNOTATION_RE = /\[(?:[0-9]+m|served)\]/gi

export type ModelIdRecognition =
  | { kind: 'declared'; route: Exclude<CallModelRoute, 'anthropic'> }
  | { kind: 'first-party'; why: 'claude-mark' | 'alias' | 'env-pin'; envPin?: string }
  | { kind: 'carrier-shaped' }
  | { kind: 'unrecognised' }

export function recognizeModelId(
  model: string,
  env: Record<string, string | undefined> = hostEnv(),
): ModelIdRecognition {
  const bare = model.trim().replace(ANNOTATION_RE, '')
  const lowered = bare.toLowerCase()
  const qualified = qualifiedIdSpaceOf(lowered, env)
  if (qualified !== undefined) return { kind: 'declared', route: qualified.route }
  const exact = PROVIDER_ID_SPACES.find(space => space.bareModelIds?.includes(lowered))
  if (exact !== undefined) return { kind: 'declared', route: exact.route }
  const listed = liveListedRouteOf(lowered, env)
  if (listed !== undefined) return { kind: 'declared', route: listed }
  for (const space of PROVIDER_ID_SPACES) {
    if (space.bareAliases?.includes(lowered)) return { kind: 'declared', route: space.route }
    if (space.barePrefixes?.some(prefix => lowered.startsWith(prefix))) {
      return { kind: 'declared', route: space.route }
    }
  }
  if (lowered.includes('/')) return { kind: 'carrier-shaped' }
  for (const pin of FIRST_PARTY_MODEL_ENV_PINS) {
    const value = flagEnv(pin, env)?.trim().replace(ANNOTATION_RE, '').toLowerCase()
    if (value !== undefined && value !== '' && value === lowered) {
      return { kind: 'first-party', why: 'env-pin', envPin: pin }
    }
  }
  if (FIRST_PARTY_ALIASES.has(lowered)) return { kind: 'first-party', why: 'alias' }
  if (lowered.includes(FIRST_PARTY_ID_MARK)) return { kind: 'first-party', why: 'claude-mark' }
  return { kind: 'unrecognised' }
}


export type ModelRouteVerdict =
  | { kind: 'route'; route: CallModelRoute; why?: 'claude-mark' | 'alias' | 'env-pin' }
  | { kind: 'unrecognised'; carrierShaped: boolean }
  | { kind: 'absence' }

export function classifyModelRoute(
  model: string | undefined,
  env: Record<string, string | undefined> = hostEnv(),
): ModelRouteVerdict {
  if (model === undefined || model.trim() === '') return { kind: 'absence' }
  const recognition = recognizeModelId(model, env)
  switch (recognition.kind) {
    case 'declared':
      return { kind: 'route', route: recognition.route }
    case 'first-party':
      return { kind: 'route', route: 'anthropic', why: recognition.why }
    case 'carrier-shaped':
      return { kind: 'unrecognised', carrierShaped: true }
    case 'unrecognised':
      return { kind: 'unrecognised', carrierShaped: false }
  }
}

export function declaredIdSpacesLine(): string {
  const families = PROVIDER_ID_SPACES.map(space =>
    [...(space.qualifiedPrefix !== undefined ? [`${space.qualifiedPrefix}…`] : []), ...(space.barePrefixes ?? []).map(prefix => `${prefix}*`)].join('/'),
  )
  return [`${FIRST_PARTY_ID_MARK}* (and the opus/sonnet/haiku/fable aliases)`, ...families].join(' · ')
}

export function unrecognisedModelIdReason(model: string): string {
  return `'${model.trim()}' is not a model id any provider family declares (${declaredIdSpacesLine()}); only an operator-owned fact puts it on the home wire — a MERCURY_MODEL, MERCURY_DEFAULT_*_MODEL or MERCURY_CUSTOM_MODEL_OPTION pin naming it, or ANTHROPIC_BASE_URL re-pointed at a gateway that serves it`
}
