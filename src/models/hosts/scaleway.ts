import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'scaleway',
  label: 'Scaleway',
  baseUrl: 'https://api.scaleway.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['SCW_API_KEY'],
  keyPage: 'https://console.scaleway.com/iam/api-keys',
  models: [
    { id: 'glm-5.3', contextWindow: 256000, maxOutputTokens: 24000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4.1-flash-1017', contextWindow: 256000, maxOutputTokens: 32000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-v4-flash-0731', contextWindow: 256000, maxOutputTokens: 32000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'qwen3.8-27b', contextWindow: 256000, maxOutputTokens: 32000, images: true, efforts: ['low', 'medium', 'xhigh'] },
    { id: 'qwen3.6-35b-a3b', contextWindow: 256000, maxOutputTokens: 32000, images: true, efforts: ['low', 'medium', 'high'] },
  ],
  liveList: true,
  skip: ['^whisper-', '^qwen3-embedding-', '^bge-', '^lightonocr-', '^voxtral-', '^gpt-oss-120b$'],
  note: 'reads its key from SCW_API_KEY, not SCW_SECRET_KEY',
  sources: [
    { url: 'https://www.scaleway.com/en/docs/generative-apis/model-capabilities/supported-models/', read: '2026-12-04' },
    { url: 'https://www.scaleway.com/en/docs/generative-apis/api-cli/using-generative-apis/', read: '2026-12-04' },
    { url: 'https://www.scaleway.com/en/docs/generative-apis/api-cli/using-chat-api/', read: '2026-12-04' },
    { url: 'https://www.scaleway.com/en/docs/generative-apis/model-capabilities/query-reasoning-models/', read: '2026-12-04' },
    { url: 'https://www.scaleway.com/en/pricing/model-as-a-service/', read: '2026-12-04' },
  ],
}
