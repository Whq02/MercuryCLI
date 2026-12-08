import { readStoredMeliousApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'melious', baseFlag: 'MERCURY_MELIOUS_API_BASE', baseUrl: 'https://api.melious.ai/v1',
  envKeys: ['MELIOUS_API_KEY'], readStored: readStoredMeliousApiKey, storedLabel: 'Melious AI API key (stored)',
})

export const meliousApiBase = road.apiBase
export const meliousChatCompletionsUrl = road.chatCompletionsUrl
export const meliousEnvKey = road.envKey
export const resolveMeliousApiKey = road.resolveApiKey
export const resolveMeliousAccount = road.resolveAccount
