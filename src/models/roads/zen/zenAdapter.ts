import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { zenCatalogueRows } from './zenCatalogue.js'
import { resolveZenAccount } from './zenAccounts.js'
import { zenDisplayPin, zenQualifiedId } from '../../facts/pins/zenPins.js'

const road = compatRoadAdapter({
  provider: 'zen', modelClass: 'zen', specialists: 'OpenCode Zen', noAccount: 'no OpenCode Zen API key detected',
  rows: zenCatalogueRows, efforts: id => zenDisplayPin(id)?.efforts ?? [], account: resolveZenAccount, entryId: zenQualifiedId,
})

export const zenCatalogueEntries = road.catalogueEntries
export const zenCatalogueEntry = road.catalogueEntry
export const zenProviderAdapter = road.providerAdapter
