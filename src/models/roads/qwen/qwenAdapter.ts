import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { qwenCatalogueRows } from './qwenCatalogue.js'
import { resolveQwenAccount, resolveQwenCredentialSnapshot } from './qwenAccounts.js'

const road = compatRoadAdapter({
  provider: 'qwen', modelClass: 'qwen', specialists: 'Qwen', noAccount: 'no QwenCloud or Model Studio API key detected',
  rows: qwenCatalogueRows, efforts: () => [], account: resolveQwenAccount, available: resolveQwenCredentialSnapshot,
})

export const qwenCatalogueEntries = road.catalogueEntries
export const qwenCatalogueEntry = road.catalogueEntry
export const qwenProviderAdapter = road.providerAdapter
