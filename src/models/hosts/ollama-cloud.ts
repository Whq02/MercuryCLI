import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'ollama-cloud',
  label: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['OLLAMA_API_KEY', 'OLLAMA_CLOUD_API_KEY'],
  keyPage: 'https://ollama.com/settings/keys',
  models: [
    { id: 'glm-5.4', contextWindow: 1000000, maxOutputTokens: 128000, images: true },
    { id: 'kimi-k3.1-pro', contextWindow: 1000000, images: true },
    { id: 'deepseek-v4.1-flash', contextWindow: 1000000, images: true },
    { id: 'minimax-m3.1-flash', contextWindow: 976000, images: true },
    { id: 'kimi-k2.7-code', contextWindow: 256000, images: true },
  ],
  liveList: true,
  skip: ['clef'],
  note: 'charges every cloud request; Pro at $20 a month includes $60 of usage',
  sources: [
    { url: 'https://docs.ollama.com/api/openai-compatibility', read: '2026-12-04' },
    { url: 'https://docs.ollama.com/cloud/api', read: '2026-12-04' },
    { url: 'https://ollama.com/pricing', read: '2026-12-04' },
    { url: 'https://ollama.com/library/glm-5.4', read: '2026-12-04' },
    { url: 'https://ollama.com/library/kimi-k3.1-pro', read: '2026-12-04' },
  ],
}
