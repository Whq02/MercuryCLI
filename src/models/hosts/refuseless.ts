import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'refuseless',
  label: 'Refuseless',
  baseUrl: 'https://api.refuseless.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['REFUSELESS_API_KEY'],
  keyPage: 'https://refuseless.com',
  keyPrefix: 'abl_',
  models: [
    { id: 'glm-5.3-abliterated', contextWindow: 1048576, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4.1-flash-abliterated', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'kimi-k3.1-pro-abliterated', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'glm-5.3-flash-abliterated', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'kimi-k3.1-pro', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4.1-flash-fast', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
  ],
  liveList: true,
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.refuseless.com/introduction', read: '2026-12-04' },
    { url: 'https://docs.refuseless.com/authentication.md', read: '2026-12-04' },
    { url: 'https://docs.refuseless.com/api/models.md', read: '2026-12-04' },
    { url: 'https://docs.refuseless.com/api/chat-completions.md', read: '2026-12-04' },
    { url: 'https://docs.refuseless.com/guides/reasoning.md', read: '2026-12-04' },
  ],
}
