import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { meliousCatalogueRows, meliousEffortVocabulary } from './meliousCatalogue.js'
import { resolveMeliousAccount } from './meliousAccounts.js'

const road = compatRoadAdapter({
  provider: 'melious', modelClass: 'melious', specialists: 'Melious', noAccount: 'no Melious AI API key detected',
  rows: meliousCatalogueRows, efforts: meliousEffortVocabulary, account: resolveMeliousAccount, listsPins: true, unreadSource: 'live-discovery',
})

export const meliousCatalogueEntries = road.catalogueEntries
export const meliousCatalogueEntry = road.catalogueEntry
export const meliousProviderAdapter = road.providerAdapter
