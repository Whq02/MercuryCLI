import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { cohereCatalogueRows, cohereModelFacts } from './cohereCatalogue.js'
import { resolveCohereAccount } from './cohereAccounts.js'

const road = compatRoadAdapter({
  provider: 'cohere', modelClass: 'cohere', specialists: 'Cohere', noAccount: 'no Cohere API key detected',
  rows: cohereCatalogueRows, efforts: id => cohereModelFacts(id).efforts, account: resolveCohereAccount,
})

export const cohereCatalogueEntries = road.catalogueEntries
export const cohereCatalogueEntry = road.catalogueEntry
export const cohereProviderAdapter = road.providerAdapter
