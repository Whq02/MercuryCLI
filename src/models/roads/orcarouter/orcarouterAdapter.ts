import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { orcarouterCatalogueRows, orcarouterEffortVocabulary } from './orcarouterCatalogue.js'
import { resolveOrcarouterAccount } from './orcarouterAccounts.js'

const road = compatRoadAdapter({
  provider: 'orcarouter', modelClass: 'orcarouter', specialists: 'OrcaRouter', noAccount: 'no OrcaRouter API key detected',
  rows: orcarouterCatalogueRows, efforts: orcarouterEffortVocabulary, account: resolveOrcarouterAccount, listsPins: true, reasoningDeltas: true,
})

export const orcarouterCatalogueEntries = road.catalogueEntries
export const orcarouterCatalogueEntry = road.catalogueEntry
export const orcarouterProviderAdapter = road.providerAdapter
