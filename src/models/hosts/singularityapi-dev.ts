import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'singularityapi-dev',
  label: 'SingularityAPI',
  baseUrl: 'https://api.singularityapi.dev/v1',
  dialect: 'chat-completions',
  keyEnv: ['SINGULARITY_API_KEY', 'SINGULARITYAPI_DEV_API_KEY'],
  keyPage: 'https://app.singularityapi.dev',
  keyPrefix: 'sapi_',
  models: [
    { id: 'deepseek-v4-flash', contextWindow: 1000000, maxOutputTokens: 384000, efforts: ['minimal', 'low', 'medium', 'high'] },
    { id: 'deepseek-v4.1-flash', contextWindow: 1048576, maxOutputTokens: 384000, efforts: ['minimal', 'low', 'medium', 'high'] },
    { id: 'deepseek-v4-pro', contextWindow: 1000000, maxOutputTokens: 384000, efforts: ['minimal', 'low', 'medium', 'high'] },
    { id: 'kimi-k3', contextWindow: 1048576, maxOutputTokens: 262144, efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'glm-5.3', contextWindow: 1048573, maxOutputTokens: 131072, efforts: ['low', 'medium', 'high'] },
    { id: 'claude-sonnet-5-5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
  ],
  needsReplyCap: true,
  liveList: true,
  skip: ['flux', 'gpt-image'],
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.singularityapi.dev/get-started/quickstart.md', read: '2026-12-04' },
    { url: 'https://docs.singularityapi.dev/get-started/open-ai-compatibility.md', read: '2026-12-04' },
    { url: 'https://docs.singularityapi.dev/get-started/models-pricing.md', read: '2026-12-06' },
    { url: 'https://docs.singularityapi.dev/api/chat-completions.md', read: '2026-12-04' },
    { url: 'https://docs.singularityapi.dev/api/models-receipts.md', read: '2026-12-04' },
  ],
}
