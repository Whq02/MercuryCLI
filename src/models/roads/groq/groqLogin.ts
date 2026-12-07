import { writeStoredGroqApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadKeyLogin } from '../openaicompat/compatRoadLogin.js'
import { groqApiBase, groqEnvKey } from './groqAccounts.js'
import { fetchGroqLiveModels, GroqCatalogueHttpError } from './groqCatalogue.js'

export const storeGroqApiKeyLogin = compatRoadKeyLogin({
  lane: 'groq', keyOf: 'Groq', keyPage: 'create a key at console.groq.com/keys',
  receiptTail: 'Groq Free-tier token limits can be too small for tool-bearing turns; the Developer tier offers higher limits. Account spend is shown at console.groq.com/dashboard/usage.',
  apiBase: groqApiBase, envKey: groqEnvKey, fetchLive: fetchGroqLiveModels, refusal: GroqCatalogueHttpError, writeStored: writeStoredGroqApiKey,
  setAside: listed => listed.otherLines > 0 ? ` (${listed.otherLines} non-chat rows set aside)` : '',
})
