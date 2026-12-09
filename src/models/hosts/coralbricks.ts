import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'coralbricks',
  label: 'CoralBricks',
  baseUrl: 'https://inference.coralbricks.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['CORAL_API_KEY', 'CORALBRICKS_API_KEY'],
  keyPage: 'https://www.coralbricks.ai/api-keys',
  models: [
    { id: 'coralbricks/deepseek-v4.1-flash-fast', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'coralbricks/deepseek-v4.1-flash', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'coralbricks/deepseek-v4.1-flash-value', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'coralbricks/amazon-ergo-1.0-value', contextWindow: 1048576, maxOutputTokens: 131072, images: false },
  ],
  liveList: true,
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://www.coralbricks.ai/docs.md', read: '2026-12-09' },
    { url: 'https://www.coralbricks.ai/models', read: '2026-12-04' },
    { url: 'https://www.coralbricks.ai/api/public/models', read: '2026-12-04' },
    { url: 'https://inference.coralbricks.ai/v1/models', read: '2026-12-09' },
  ],
}
