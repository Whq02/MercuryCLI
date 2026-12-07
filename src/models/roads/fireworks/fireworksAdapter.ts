import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { fireworksCatalogueRows } from './fireworksCatalogue.js'
import { resolveFireworksAccount } from './fireworksAccounts.js'
import { fireworksEffortVocabulary, fireworksQualifiedId } from '../../facts/pins/fireworksPins.js'

const road = compatRoadAdapter({
  provider: 'fireworks', modelClass: 'fireworks', specialists: 'Fireworks', noAccount: 'no Fireworks API key detected',
  rows: fireworksCatalogueRows, efforts: fireworksEffortVocabulary, account: resolveFireworksAccount, listsPins: true, lookupId: fireworksQualifiedId,
})

export const fireworksCatalogueEntries = road.catalogueEntries
export const fireworksCatalogueEntry = road.catalogueEntry
export const fireworksProviderAdapter = road.providerAdapter
