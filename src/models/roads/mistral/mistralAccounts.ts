import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { readStoredMistralAdminApiKey, readStoredMistralApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'mistral', baseFlag: 'MERCURY_MISTRAL_API_BASE', baseUrl: 'https://api.mistral.ai/v1',
  envKeys: ['MISTRAL_API_KEY'], readStored: readStoredMistralApiKey, storedLabel: 'Mistral API key (stored, auth-scoped)',
})

export const mistralApiBase = road.apiBase
export const mistralChatCompletionsUrl = road.chatCompletionsUrl
export const mistralEnvKey = road.envKey
export const resolveMistralApiKey = road.resolveApiKey
export const resolveMistralAccount = road.resolveAccount

export function resolveMistralAdminApiKey(env: NodeJS.ProcessEnv = hostEnv()): { key: string; source: 'env' | 'stored' } | undefined {
  const key = env.MISTRAL_ADMIN_API_KEY?.trim()
  if (key) return { key, source: 'env' }
  const stored = readStoredMistralAdminApiKey()
  return stored ? { key: stored, source: 'stored' } : undefined
}

export function mistralKeyHeaders(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, 'x-api-key': key }
}
