import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'helmcode',
  label: 'Helmcode',
  baseUrl: 'https://api.helmcode.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['HELMCODE_API_KEY'],
  keyPage: 'https://cloud.helmcode.com',
  models: [
    { id: 'glm5.3-flash', contextWindow: 1000000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'deepseek-v4-flash', contextWindow: 1000000, images: false, efforts: ['minimal', 'low', 'medium', 'high', 'max'] },
    { id: 'glm5.3', contextWindow: 1000000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'qwen4-35b-a3b', contextWindow: 262000, maxOutputTokens: 65536, images: true },
    { id: 'qwen3.6', contextWindow: 256000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'gemma4', contextWindow: 256000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
  ],
  liveList: true,
  skip: ['embedding', '^rerank$', '^kokoro$', '^whisper$'],
  note: 'needs a team plan from €399 a month; its frontier models also need credit',
  sources: [
    { url: 'https://helmcode.com/docs/models', read: '2026-12-04' },
    { url: 'https://helmcode.com/docs/authentication', read: '2026-12-04' },
    { url: 'https://helmcode.com/docs/quickstart', read: '2026-12-04' },
    { url: 'https://helmcode.com/docs/images', read: '2026-12-04' },
    { url: 'https://helmcode.com/pricing', read: '2026-12-04' },
  ],
}
