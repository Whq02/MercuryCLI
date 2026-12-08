import { writeStoredCerebrasApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadKeyLogin } from '../openaicompat/compatRoadLogin.js'
import { cerebrasApiBase, cerebrasEnvKey } from './cerebrasAccounts.js'
import { fetchCerebrasLiveModels, CerebrasCatalogueHttpError } from './cerebrasCatalogue.js'

export const storeCerebrasApiKeyLogin = compatRoadKeyLogin({
  lane: 'cerebras', keyOf: 'Cerebras', keyPage: 'create a key at cloud.cerebras.ai',
  receiptTail: 'Text models only. Trial and paid accounts have different context and rate limits; account spend is shown at cloud.cerebras.ai, Analytics → Cost.',
  apiBase: cerebrasApiBase, envKey: cerebrasEnvKey, fetchLive: fetchCerebrasLiveModels, refusal: CerebrasCatalogueHttpError, writeStored: writeStoredCerebrasApiKey,
  setAside: listed => listed.otherLines > 0 ? ` (${listed.otherLines} non-chat rows set aside)` : '',
})
