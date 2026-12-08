import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { minimaxCatalogueRows, minimaxModelFacts } from './minimaxCatalogue.js'
import { resolveMinimaxAccount } from './minimaxAccounts.js'

const road = compatRoadAdapter({
  provider: 'minimax', modelClass: 'minimax', specialists: 'MiniMax', noAccount: 'no MiniMax API key detected',
  rows: minimaxCatalogueRows, efforts: id => minimaxModelFacts(id).efforts, account: resolveMinimaxAccount,
})

export const minimaxCatalogueEntries = road.catalogueEntries
export const minimaxCatalogueEntry = road.catalogueEntry
export const minimaxProviderAdapter = road.providerAdapter
