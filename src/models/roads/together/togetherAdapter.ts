import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { togetherCatalogueRows } from './togetherCatalogue.js'
import { resolveTogetherAccount } from './togetherAccounts.js'
import { togetherEffortVocabulary } from '../../facts/pins/togetherPins.js'

const road = compatRoadAdapter({
  provider: 'together', modelClass: 'together', specialists: 'Together AI', noAccount: 'no Together AI API key detected',
  rows: togetherCatalogueRows, efforts: togetherEffortVocabulary, account: resolveTogetherAccount,
})

export const togetherCatalogueEntries = road.catalogueEntries
export const togetherCatalogueEntry = road.catalogueEntry
export const togetherProviderAdapter = road.providerAdapter
