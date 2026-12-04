import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'venice',
  label: 'Venice',
  baseUrl: 'https://api.venice.ai/api/v1',
  dialect: 'chat-completions',
  keyEnv: ['VENICE_API_KEY'],
  keyPage: 'https://venice.ai/settings/api',
  models: [
    { id: 'claude-opus-5-5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'claude-sonnet-5-5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'kimi-k3-1-pro', contextWindow: 1000000, maxOutputTokens: 131072, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4-1-flash', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'z-ai-glm-5-3', contextWindow: 1000000, maxOutputTokens: 131072, images: false },
    { id: 'grok-4-7', contextWindow: 500000, maxOutputTokens: 200000, images: true, efforts: ['low', 'medium', 'high', 'xhigh'] },
  ],
  alwaysSend: { venice_parameters: { include_venice_system_prompt: false } },
  liveList: true,
  skip: ['^e2ee-'],
  note: 'runs nothing until the account holds credit',
  sources: [
    { url: 'https://docs.venice.ai/api-reference/api-spec.md', read: '2026-12-04' },
    { url: 'https://docs.venice.ai/api-reference/endpoint/chat/completions', read: '2026-12-04' },
    { url: 'https://docs.venice.ai/guides/getting-started/generating-api-key.md', read: '2026-12-04' },
    { url: 'https://docs.venice.ai/getting-started/quick-start', read: '2026-12-04' },
    { url: 'https://api.venice.ai/api/v1/models', read: '2026-12-04' },
  ],
}
