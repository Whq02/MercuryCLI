import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { metaCatalogueRows } from './metaCatalogue.js'
import { resolveMetaAccount } from './metaAccounts.js'
import { metaDisplayPin } from '../../facts/pins/metaPins.js'

const road = compatRoadAdapter({
  provider: 'meta', modelClass: 'muse', specialists: 'Meta', noAccount: 'no Meta Model API key detected',
  rows: metaCatalogueRows, efforts: id => metaDisplayPin(id)?.efforts ?? [],
  account: () => {
    const account = resolveMetaAccount()
    return account ? { kind: account.kind === 'muse-code' ? 'provider-oauth' : 'api-key', label: account.label } : undefined
  },
})

export const metaCatalogueEntries = road.catalogueEntries
export const metaCatalogueEntry = road.catalogueEntry
export const metaProviderAdapter = road.providerAdapter
