import { writeStoredFireworksApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadKeyLogin } from '../openaicompat/compatRoadLogin.js'
import { fireworksApiBase, fireworksEnvKey } from './fireworksAccounts.js'
import { fetchFireworksLiveModels, FireworksCatalogueHttpError } from './fireworksCatalogue.js'

export const storeFireworksApiKeyLogin = compatRoadKeyLogin({
  lane: 'fireworks', keyOf: 'Fireworks', keyPage: 'create a key at app.fireworks.ai/api-keys',
  receiptTail: 'Text models only. Standard keys bill at the model’s price; Fire Pass keys work only on their enabled routers. The Fireworks console shows account credits and spend.',
  apiBase: fireworksApiBase, envKey: fireworksEnvKey, fetchLive: fetchFireworksLiveModels, refusal: FireworksCatalogueHttpError, writeStored: writeStoredFireworksApiKey,
  setAside: listed => listed.otherLines > 0 ? ` (${listed.otherLines} non-chat rows set aside)` : '',
})
