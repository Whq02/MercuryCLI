import type { MessageParam } from '../../../engine/message-shapes/wire.js'
import { normalizeModelStringForAPI } from '../../catalogue/engineModel.js'
import { getModelBetas } from '../../facts/capabilities.js'
import type { DocumentCounter } from '../documentCount.js'
import { getAnthropicClient } from './anthropicClientFactory.js'

const COUNT_TIMEOUT_MS = 30_000

export const countAnthropicDocuments: DocumentCounter = async (model, documents, signal, asking) => {
  const betas = getModelBetas(model)
  const client = await getAnthropicClient({ maxRetries: 0, source: 'count_tokens' })
  asking()
  const counted = await client.beta.messages.countTokens(
    { model: normalizeModelStringForAPI(model), messages: [{ role: 'user', content: documents } as MessageParam], ...(betas.length > 0 ? { betas } : {}) },
    { signal, timeout: COUNT_TIMEOUT_MS },
  )
  return counted.input_tokens
}
