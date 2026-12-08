import { readStoredFireworksApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'fireworks', baseFlag: 'MERCURY_FIREWORKS_API_BASE', baseUrl: 'https://api.fireworks.ai/inference/v1',
  envKeys: ['FIREWORKS_API_KEY'], readStored: readStoredFireworksApiKey, storedLabel: 'Fireworks API key (stored, auth-scoped)',
})

export const fireworksApiBase = road.apiBase
export const fireworksChatCompletionsUrl = road.chatCompletionsUrl
export const fireworksEnvKey = road.envKey
export const resolveFireworksApiKey = road.resolveApiKey
export const resolveFireworksAccount = road.resolveAccount
