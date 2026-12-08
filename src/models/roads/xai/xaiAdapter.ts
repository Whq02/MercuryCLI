import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { getCachedProviderDiscovery, primeXaiDiscovery } from '../providerDiscovery.js'
import { xaiCatalogueRows, xaiModelFacts } from './xaiCatalogue.js'

const road = compatRoadAdapter({
  provider: 'xai', modelClass: 'grok', specialists: 'xAI', noAccount: 'no Grok sign-in or xAI API key detected',
  rows: xaiCatalogueRows, efforts: id => xaiModelFacts(id)?.efforts ?? [], reasoningDeltas: true,
  account: () => {
    const discovery = getCachedProviderDiscovery('xai')
    const record = discovery?.provider === 'xai' ? discovery : undefined
    if (!record?.keyPresent) return undefined
    return { kind: record.keySource === 'oauth' ? 'provider-oauth' : 'api-key', label: record.keySource === 'oauth' ? 'Grok subscription' : record.keySource === 'stored' ? 'xAI API key (stored, auth-scoped)' : 'XAI_API_KEY (env)' }
  },
  available: () => primeXaiDiscovery()?.keyPresent,
})

export const xaiCatalogueEntries = road.catalogueEntries
export const xaiCatalogueEntry = road.catalogueEntry
export const xaiProviderAdapter = road.providerAdapter
