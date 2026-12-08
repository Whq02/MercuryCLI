import { readStoredTogetherApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

export const TOGETHER_ENV_KEY = 'TOGETHER_API_KEY'

const road = compatRoadAccounts({
  lane: 'together', baseFlag: 'MERCURY_TOGETHER_API_BASE', baseUrl: 'https://api.together.ai/v1',
  envKeys: [TOGETHER_ENV_KEY, 'TOGETHER_AI_API_KEY'], readStored: readStoredTogetherApiKey, storedLabel: 'Together AI API key (stored, auth-scoped)',
})

export const togetherApiBase = road.apiBase
export const togetherChatCompletionsUrl = road.chatCompletionsUrl
export const togetherEnvKey = road.envKey
export const resolveTogetherApiKey = road.resolveApiKey
export const resolveTogetherAccount = road.resolveAccount
