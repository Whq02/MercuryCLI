import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'umans',
  label: 'Umans AI',
  baseUrl: 'https://api.code.umans.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['UMANS_AI_API_KEY', 'UMANS_AI_CODING_PLAN_API_KEY'],
  keyPage: 'https://app.umans.ai/billing',
  models: [
    { id: 'umans-coder', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'umans-deepseek-v4.1-flash', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'umans-kimi-k3.1-pro', contextWindow: 1048576, maxOutputTokens: 131072, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'umans-glm-5.3', contextWindow: 1048576, maxOutputTokens: 131072, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'umans-flash', contextWindow: 262144, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
  ],
  replyCapField: 'max_completion_tokens',
  liveList: true,
  note: 'bills a prepaid wallet per token; its flat Code plans ended on 1 Aug 2026',
  sources: [
    { url: 'https://app.umans.ai/offers/code/docs', read: '2026-12-04' },
    { url: 'https://app.umans.ai/landing', read: '2026-12-04' },
    { url: 'https://api.code.umans.ai/v1/models/info', read: '2026-12-04' },
  ],
}
