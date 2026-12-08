import { readStoredGroqApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'groq', baseFlag: 'MERCURY_GROQ_API_BASE', baseUrl: 'https://api.groq.com/openai/v1',
  envKeys: ['GROQ_API_KEY'], readStored: readStoredGroqApiKey, storedLabel: 'Groq API key (stored, auth-scoped)',
})

export const groqApiBase = road.apiBase
export const groqChatCompletionsUrl = road.chatCompletionsUrl
export const groqEnvKey = road.envKey
export const resolveGroqApiKey = road.resolveApiKey
export const resolveGroqAccount = road.resolveAccount
