import { writeStoredCohereApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadKeyLogin } from '../openaicompat/compatRoadLogin.js'
import { cohereApiBase, cohereEnvKey } from './cohereAccounts.js'
import { fetchCohereLiveModels, CohereCatalogueHttpError } from './cohereCatalogue.js'

export const storeCohereApiKeyLogin = compatRoadKeyLogin({
  lane: 'cohere', keyOf: 'Cohere', keyPage: 'create an API key at dashboard.cohere.com/api-keys',
  receiptTail: 'A trial key is rate-limited and for evaluation; a production key bills pay-as-you-go, with spend shown at dashboard.cohere.com.',
  apiBase: cohereApiBase, envKey: cohereEnvKey, fetchLive: fetchCohereLiveModels, refusal: CohereCatalogueHttpError, writeStored: writeStoredCohereApiKey,
})
