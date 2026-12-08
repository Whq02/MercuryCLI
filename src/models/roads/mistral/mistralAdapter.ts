import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { mistralCatalogueRows, mistralModelFacts } from './mistralCatalogue.js'
import { resolveMistralAccount } from './mistralAccounts.js'

const road = compatRoadAdapter({
  provider: 'mistral', modelClass: 'mistral', specialists: 'Mistral', noAccount: 'no Mistral API key detected',
  rows: mistralCatalogueRows, efforts: id => mistralModelFacts(id).efforts, account: resolveMistralAccount,
})

export const mistralCatalogueEntries = road.catalogueEntries
export const mistralCatalogueEntry = road.catalogueEntry
export const mistralProviderAdapter = road.providerAdapter
