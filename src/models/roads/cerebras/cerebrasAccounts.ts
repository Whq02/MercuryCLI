import { readStoredCerebrasApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'cerebras', baseFlag: 'MERCURY_CEREBRAS_API_BASE', baseUrl: 'https://api.cerebras.ai/v1',
  envKeys: ['CEREBRAS_API_KEY'], readStored: readStoredCerebrasApiKey, storedLabel: 'Cerebras API key (stored, auth-scoped)',
})

export const cerebrasApiBase = road.apiBase
export const cerebrasChatCompletionsUrl = road.chatCompletionsUrl
export const cerebrasEnvKey = road.envKey
export const resolveCerebrasApiKey = road.resolveApiKey
export const resolveCerebrasAccount = road.resolveAccount
