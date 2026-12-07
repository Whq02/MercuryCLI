import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { cerebrasCatalogueRows } from './cerebrasCatalogue.js'
import { resolveCerebrasAccount } from './cerebrasAccounts.js'
import { cerebrasEffortVocabulary } from '../../facts/pins/cerebrasPins.js'

const road = compatRoadAdapter({
  provider: 'cerebras', modelClass: 'cerebras', specialists: 'Cerebras', noAccount: 'no Cerebras API key detected',
  rows: cerebrasCatalogueRows, efforts: cerebrasEffortVocabulary, account: resolveCerebrasAccount, listsPins: true,
})

export const cerebrasCatalogueEntries = road.catalogueEntries
export const cerebrasCatalogueEntry = road.catalogueEntry
export const cerebrasProviderAdapter = road.providerAdapter
