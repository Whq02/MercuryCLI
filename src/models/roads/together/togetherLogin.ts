import { writeStoredTogetherApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { compatRoadKeyLogin } from '../openaicompat/compatRoadLogin.js'
import { togetherApiBase, togetherEnvKey } from './togetherAccounts.js'
import { fetchTogetherLiveModels, TogetherCatalogueHttpError } from './togetherCatalogue.js'

export const storeTogetherApiKeyLogin = compatRoadKeyLogin({
  lane: 'together', keyOf: 'Together AI', keyPage: "create a key at api.together.ai/settings (the project's API Keys page)",
  receiptTail: 'Requests draw the prepaid balance at the vendor\'s per-model prices; the balance and spend controls live at api.together.ai/settings/billing.',
  apiBase: togetherApiBase, envKey: togetherEnvKey, fetchLive: fetchTogetherLiveModels, refusal: TogetherCatalogueHttpError, writeStored: writeStoredTogetherApiKey,
  setAside: listed => listed.otherKinds > 0 ? ` (${listed.otherKinds} image, video and audio rows set aside)` : '',
})
