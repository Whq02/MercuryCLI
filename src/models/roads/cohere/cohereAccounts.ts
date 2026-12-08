import { readStoredCohereApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

export const COHERE_ENV_KEY = 'COHERE_API_KEY'

const road = compatRoadAccounts({
  lane: 'cohere', baseFlag: 'MERCURY_COHERE_API_BASE', baseUrl: 'https://api.cohere.ai/compatibility/v1',
  envKeys: [COHERE_ENV_KEY, 'CO_API_KEY'], readStored: readStoredCohereApiKey, storedLabel: 'Cohere API key (stored, auth-scoped)',
})

export const cohereApiBase = road.apiBase
export const cohereChatCompletionsUrl = road.chatCompletionsUrl
export const cohereEnvKey = road.envKey
export const resolveCohereApiKey = road.resolveApiKey
export const resolveCohereAccount = road.resolveAccount
