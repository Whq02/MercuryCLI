import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'charm-hyper',
  label: 'Charm Hyper',
  baseUrl: 'https://hyper.charm.land/v1',
  dialect: 'chat-completions',
  keyEnv: ['HYPER_API_KEY', 'CHARM_HYPER_API_KEY'],
  keyPage: 'https://hyper.charm.land/',
  keyPrefix: 'sk-hyper-',
  models: [
    { id: 'glm-5.3', contextWindow: 1000000, maxOutputTokens: 128000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'kimi-k3.1-pro', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4.1-flash-1017', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'qwen3.8-max', contextWindow: 1000000, maxOutputTokens: 65536, images: true, efforts: ['minimal', 'low', 'medium', 'high'] },
    { id: 'minimax-m3', contextWindow: 512000, maxOutputTokens: 512000, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'prism', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
  ],
  liveList: true,
  note: 'trains on prompts sent on personal plans; pay-as-you-go keeps none',
  sources: [
    { url: 'https://hyper.charm.land/docs/', read: '2026-12-04' },
    { url: 'https://hyper.charm.land/docs/api/authentication', read: '2026-12-04' },
    { url: 'https://hyper.charm.land/docs/api/openai-chat-completions', read: '2026-12-04' },
    { url: 'https://hyper.charm.land/docs/api/list-models', read: '2026-12-04' },
    { url: 'https://hyper.charm.land/v1/models', read: '2026-12-04' },
  ],
}
