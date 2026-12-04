import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'abliteration',
  label: 'Abliteration',
  baseUrl: 'https://api.abliteration.ai/v1',
  dialect: 'responses',
  keyEnv: ['ABLIT_KEY', 'ABLITERATION_API_KEY'],
  keyPage: 'https://abliteration.ai/console',
  keyPrefix: 'ak_',
  models: [
    { id: 'abliterated-model-large-flash', contextWindow: 1048576, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'abliterated-model', contextWindow: 262144, maxOutputTokens: 262134, images: true, efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
    { id: 'abliterated-model-large-v2', contextWindow: 1000000, maxOutputTokens: 999990, images: false, efforts: ['low', 'high', 'max'] },
  ],
  liveList: true,
  sources: [
    { url: 'https://docs.abliteration.ai/api/openai-compatibility.md', read: '2026-12-04' },
    { url: 'https://docs.abliteration.ai/api/authentication.md', read: '2026-12-04' },
    { url: 'https://docs.abliteration.ai/models.md', read: '2026-12-04' },
    { url: 'https://docs.abliteration.ai/capabilities/thinking.md', read: '2026-12-04' },
    { url: 'https://docs.abliteration.ai/api-reference/responses/create-a-stateless-openai-responses-compatible-response.md', read: '2026-12-04' },
  ],
}
