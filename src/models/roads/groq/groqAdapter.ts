import { compatRoadAdapter } from '../openaicompat/compatRoadAdapter.js'
import { groqCatalogueRows } from './groqCatalogue.js'
import { resolveGroqAccount } from './groqAccounts.js'
import { groqEffortVocabulary } from '../../facts/pins/groqPins.js'

const road = compatRoadAdapter({
  provider: 'groq', modelClass: 'groq', specialists: 'Groq', noAccount: 'no Groq API key detected',
  rows: groqCatalogueRows, efforts: groqEffortVocabulary, account: resolveGroqAccount, listsPins: true,
})

export const groqCatalogueEntries = road.catalogueEntries
export const groqCatalogueEntry = road.catalogueEntry
export const groqProviderAdapter = road.providerAdapter
