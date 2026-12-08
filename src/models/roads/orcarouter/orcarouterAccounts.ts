import { readStoredOrcarouterApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadAccounts } from '../openaicompat/compatRoadAccounts.js'

const road = compatRoadAccounts({
  lane: 'orcarouter', baseFlag: 'MERCURY_ORCAROUTER_API_BASE', baseUrl: 'https://api.orcarouter.ai/v1',
  envKeys: ['ORCAROUTER_API_KEY'], readStored: readStoredOrcarouterApiKey, storedLabel: 'OrcaRouter API key (stored, auth-scoped)',
})

export const orcarouterApiBase = road.apiBase
export const resolveOrcarouterApiKey = road.resolveApiKey
export const resolveOrcarouterAccount = road.resolveAccount
