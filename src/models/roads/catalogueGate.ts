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

type FamilyRow = { name: string; credentialed: (env: NodeJS.ProcessEnv) => boolean }

const FAMILIES: Record<Exclude<CatalogueFamily, 'local'>, FamilyRow> = {
  'openai-compat': { name: 'Custom endpoint', credentialed: env => (require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')).configuredCompatEndpoints(env).length > 0 },
  anthropic: { name: 'Anthropic', credentialed: () => (require('./providerUsage.js') as typeof import('./providerUsage.js')).anthropicCredentialPresence().credentialed },
  huggingface: { name: 'Hugging Face', credentialed: env => (require('./huggingface/huggingfaceAccounts.js') as typeof import('./huggingface/huggingfaceAccounts.js')).resolveHuggingfaceApiKey(env) !== undefined },
  openrouter: { name: 'OpenRouter', credentialed: env => (require('./openrouter/openrouterAccounts.js') as typeof import('./openrouter/openrouterAccounts.js')).resolveOpenrouterRequestAuth(env) !== undefined },
  gemini: { name: 'Gemini', credentialed: env => (require('./gemini/geminiAccounts.js') as typeof import('./gemini/geminiAccounts.js')).resolveGeminiAccount(env) !== undefined },
  openai: { name: 'OpenAI', credentialed: env => (require('./openai/openaiAccounts.js') as typeof import('./openai/openaiAccounts.js')).resolveOpenaiAccount(env) !== undefined },
  deepseek: { name: 'DeepSeek', credentialed: env => (require('./deepseek/deepseekAccounts.js') as typeof import('./deepseek/deepseekAccounts.js')).resolveDeepseekApiKey(env) !== undefined },
  xai: { name: 'xAI', credentialed: env => (require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')).resolveXaiCredentialSnapshot(env) !== undefined },
  meta: { name: 'Meta', credentialed: env => (require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')).resolveMetaApiKey(env) !== undefined },
  moonshot: { name: 'Moonshot', credentialed: env => (require('./moonshot/moonshotAccounts.js') as typeof import('./moonshot/moonshotAccounts.js')).resolveMoonshotAccount(env) !== undefined },
  zai: { name: 'Z.AI', credentialed: env => (require('./providerDiscovery.js') as typeof import('./providerDiscovery.js')).resolveZaiDispatch(env) !== undefined },
  mistral: { name: 'Mistral', credentialed: env => (require('./mistral/mistralAccounts.js') as typeof import('./mistral/mistralAccounts.js')).resolveMistralApiKey(env) !== undefined },
  nous: { name: 'Nous Portal', credentialed: env => (require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')).resolveNousCredentialSnapshot(env) !== undefined },
  zen: { name: 'OpenCode Zen', credentialed: env => (require('./zen/zenAccounts.js') as typeof import('./zen/zenAccounts.js')).resolveZenApiKey(env) !== undefined },
  minimax: { name: 'MiniMax', credentialed: env => (require('./minimax/minimaxAccounts.js') as typeof import('./minimax/minimaxAccounts.js')).resolveMinimaxApiKey(env) !== undefined },
  together: { name: 'Together AI', credentialed: env => (require('./together/togetherAccounts.js') as typeof import('./together/togetherAccounts.js')).resolveTogetherApiKey(env) !== undefined },
  cohere: { name: 'Cohere', credentialed: env => (require('./cohere/cohereAccounts.js') as typeof import('./cohere/cohereAccounts.js')).resolveCohereApiKey(env) !== undefined },
  groq: { name: 'Groq', credentialed: env => (require('./groq/groqAccounts.js') as typeof import('./groq/groqAccounts.js')).resolveGroqApiKey(env) !== undefined },
  melious: { name: 'Melious AI', credentialed: env => (require('./melious/meliousAccounts.js') as typeof import('./melious/meliousAccounts.js')).resolveMeliousApiKey(env) !== undefined },
  orcarouter: { name: 'OrcaRouter', credentialed: env => (require('./orcarouter/orcarouterAccounts.js') as typeof import('./orcarouter/orcarouterAccounts.js')).resolveOrcarouterApiKey(env) !== undefined },
  cerebras: { name: 'Cerebras', credentialed: env => (require('./cerebras/cerebrasAccounts.js') as typeof import('./cerebras/cerebrasAccounts.js')).resolveCerebrasApiKey(env) !== undefined },
  fireworks: { name: 'Fireworks', credentialed: env => (require('./fireworks/fireworksAccounts.js') as typeof import('./fireworks/fireworksAccounts.js')).resolveFireworksApiKey(env) !== undefined },
  qwen: { name: 'Qwen', credentialed: env => (require('./qwen/qwenAccounts.js') as typeof import('./qwen/qwenAccounts.js')).resolveQwenCredentialSnapshot(env) !== undefined },
  devin: { name: 'Devin', credentialed: env => (require('./devin/devinAccounts.js') as typeof import('./devin/devinAccounts.js')).resolveDevinCredential(env) !== undefined },
}

export function connectToBrowseReason(family: Exclude<CatalogueFamily, 'local'>): string {
  return `connect ${FAMILIES[family].name} to browse its models`
}

export function catalogueTrafficVerdict(
  family: CatalogueFamily,
  env: NodeJS.ProcessEnv = hostEnv(),
): CatalogueGateVerdict {
  if (family === 'local') return { allowed: true, exempt: 'local-endpoint' }
  if (!FAMILIES[family].credentialed(env)) {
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
