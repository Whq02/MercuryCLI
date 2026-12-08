import { getEssentialTrafficOnlyReason } from './privacyLevel.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'

export type CatalogueFamily = 'anthropic' | 'huggingface' | 'openrouter' | 'gemini' | 'openai' | 'deepseek' | 'xai' | 'meta' | 'moonshot' | 'zai' | 'local' | 'mistral' | 'nous' | 'zen' | 'minimax' | 'together' | 'cohere' | 'groq' | 'orcarouter' | 'melious' | 'cerebras' | 'fireworks' | 'qwen' | 'devin' | 'openai-compat'

type CatalogueGateVerdict =
  | { allowed: true; exempt?: 'local-endpoint' }
  | {
      allowed: false
      why: 'no-credential' | 'traffic-off'
      reason: string
    }

const FAMILY_NAMES: Record<Exclude<CatalogueFamily, 'local'>, string> = {
  'openai-compat': 'Custom endpoint',
  anthropic: 'Anthropic',
  huggingface: 'Hugging Face',
  openrouter: 'OpenRouter',
  gemini: 'Gemini',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  xai: 'xAI',
  meta: 'Meta',
  moonshot: 'Moonshot',
  zai: 'Z.AI',
  mistral: 'Mistral',
  nous: 'Nous Portal',
  zen: 'OpenCode Zen',
  minimax: 'MiniMax',
  together: 'Together AI',
  cohere: 'Cohere',
  groq: 'Groq',
  melious: 'Melious AI',
  orcarouter: 'OrcaRouter',
  cerebras: 'Cerebras',
  fireworks: 'Fireworks',
  qwen: 'Qwen',
  devin: 'Devin',
}

export function connectToBrowseReason(family: Exclude<CatalogueFamily, 'local'>): string {
  return `connect ${FAMILY_NAMES[family]} to browse its models`
}

function credentialPresent(family: Exclude<CatalogueFamily, 'local'>, env: NodeJS.ProcessEnv): boolean {
  switch (family) {
    case 'openai-compat': {
      const { configuredCompatEndpoints } = require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
      return configuredCompatEndpoints(env).length > 0
    }
    case 'anthropic': {
      const { anthropicCredentialPresence } =
        require('./providerUsage.js') as typeof import('./providerUsage.js')
      return anthropicCredentialPresence().credentialed
    }
    case 'huggingface': {
      const { resolveHuggingfaceApiKey } = require('./huggingface/huggingfaceAccounts.js') as typeof import('./huggingface/huggingfaceAccounts.js')
      return resolveHuggingfaceApiKey(env) !== undefined
    }
    case 'openrouter': {
      const { resolveOpenrouterRequestAuth } = require('./openrouter/openrouterAccounts.js') as typeof import('./openrouter/openrouterAccounts.js')
      return resolveOpenrouterRequestAuth(env) !== undefined
    }
    case 'gemini': {
      const { resolveGeminiAccount } = require('./gemini/geminiAccounts.js') as typeof import('./gemini/geminiAccounts.js')
      return resolveGeminiAccount(env) !== undefined
    }
    case 'openai': {
      const { resolveOpenaiAccount } = require('./openai/openaiAccounts.js') as typeof import('./openai/openaiAccounts.js')
      return resolveOpenaiAccount(env) !== undefined
    }
    case 'deepseek': {
      const { resolveDeepseekApiKey } = require('./deepseek/deepseekAccounts.js') as typeof import('./deepseek/deepseekAccounts.js')
      return resolveDeepseekApiKey(env) !== undefined
    }
    case 'xai': {
      const { resolveXaiCredentialSnapshot } = require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')
      return resolveXaiCredentialSnapshot(env) !== undefined
    }
    case 'meta': {
      const { resolveMetaApiKey } = require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')
      return resolveMetaApiKey(env) !== undefined
    }
    case 'moonshot': {
      const { resolveMoonshotAccount } = require('./moonshot/moonshotAccounts.js') as typeof import('./moonshot/moonshotAccounts.js')
      return resolveMoonshotAccount(env) !== undefined
    }
    case 'zai': {
      const { resolveZaiDispatch } =
        require('./providerDiscovery.js') as typeof import('./providerDiscovery.js')
      return resolveZaiDispatch(env) !== undefined
    }
    case 'mistral': {
      const { resolveMistralApiKey } = require('./mistral/mistralAccounts.js') as typeof import('./mistral/mistralAccounts.js')
      return resolveMistralApiKey(env) !== undefined
    }
    case 'nous': {
      const { resolveNousCredentialSnapshot } = require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')
      return resolveNousCredentialSnapshot(env) !== undefined
    }
    case 'zen': {
      const { resolveZenApiKey } = require('./zen/zenAccounts.js') as typeof import('./zen/zenAccounts.js')
      return resolveZenApiKey(env) !== undefined
    }
    case 'minimax': {
      const { resolveMinimaxApiKey } = require('./minimax/minimaxAccounts.js') as typeof import('./minimax/minimaxAccounts.js')
      return resolveMinimaxApiKey(env) !== undefined
    }
    case 'together': {
      const { resolveTogetherApiKey } = require('./together/togetherAccounts.js') as typeof import('./together/togetherAccounts.js')
      return resolveTogetherApiKey(env) !== undefined
    }
    case 'cohere': {
      const { resolveCohereApiKey } = require('./cohere/cohereAccounts.js') as typeof import('./cohere/cohereAccounts.js')
      return resolveCohereApiKey(env) !== undefined
    }
    case 'groq': {
      const { resolveGroqApiKey } = require('./groq/groqAccounts.js') as typeof import('./groq/groqAccounts.js')
      return resolveGroqApiKey(env) !== undefined
    }
    case 'melious': {
      const { resolveMeliousApiKey } = require('./melious/meliousAccounts.js') as typeof import('./melious/meliousAccounts.js')
      return resolveMeliousApiKey(env) !== undefined
    }
    case 'orcarouter': {
      const { resolveOrcarouterApiKey } = require('./orcarouter/orcarouterAccounts.js') as typeof import('./orcarouter/orcarouterAccounts.js')
      return resolveOrcarouterApiKey(env) !== undefined
    }
    case 'cerebras': {
      const { resolveCerebrasApiKey } = require('./cerebras/cerebrasAccounts.js') as typeof import('./cerebras/cerebrasAccounts.js')
      return resolveCerebrasApiKey(env) !== undefined
    }
    case 'fireworks': {
      const { resolveFireworksApiKey } = require('./fireworks/fireworksAccounts.js') as typeof import('./fireworks/fireworksAccounts.js')
      return resolveFireworksApiKey(env) !== undefined
    }
    case 'qwen': {
      const { resolveQwenCredentialSnapshot } = require('./qwen/qwenAccounts.js') as typeof import('./qwen/qwenAccounts.js')
      return resolveQwenCredentialSnapshot(env) !== undefined
    }
    case 'devin': {
      const { resolveDevinCredential } = require('./devin/devinAccounts.js') as typeof import('./devin/devinAccounts.js')
      return resolveDevinCredential(env) !== undefined
    }
  }
}

export function catalogueTrafficVerdict(
  family: CatalogueFamily,
  env: NodeJS.ProcessEnv = hostEnv(),
): CatalogueGateVerdict {
  if (family === 'local') return { allowed: true, exempt: 'local-endpoint' }
  if (!credentialPresent(family, env)) {
    return {
      allowed: false,
      why: 'no-credential',
      reason: `${connectToBrowseReason(family)} — /logins connects`,
    }
  }
  const trafficOff = getEssentialTrafficOnlyReason(env)
  if (trafficOff) {
    return {
      allowed: false,
      why: 'traffic-off',
      reason: `catalogue traffic is off (${trafficOff}) — unset it to browse live models`,
    }
  }
  return { allowed: true }
}
