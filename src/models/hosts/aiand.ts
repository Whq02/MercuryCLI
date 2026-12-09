import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'aiand',
  label: 'ai&',
  baseUrl: 'https://api.aiand.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['AIAND_API_KEY'],
  keyPage: 'https://console.aiand.com/api-keys',
  keyPrefix: 'sk-',
  models: [
    { id: 'moonshotai/kimi-k3', contextWindow: 1048576, maxOutputTokens: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'moonshotai/kimi-k3.1-pro', contextWindow: 1048576, maxOutputTokens: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'zai-org/glm-5.3', contextWindow: 1048576, maxOutputTokens: 131072, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/deepseek-v4.1-flash-1017', contextWindow: 1048576, maxOutputTokens: 393216, images: true, efforts: ['low', 'high', 'xhigh', 'max'] },
    { id: 'deepseek-ai/deepseek-v4-pro-0813', contextWindow: 1048576, maxOutputTokens: 393216, images: false, efforts: ['high', 'max'] },
    { id: 'qwen/qwen3.8-27b', contextWindow: 262144, maxOutputTokens: 131072, images: true, efforts: ['low', 'medium', 'xhigh'] },
  ],
  liveList: true,
  skip: ['transcribe'],
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.aiand.com/getting-started/', read: '2026-12-04' },
    { url: 'https://docs.aiand.com/authentication/', read: '2026-12-04' },
    { url: 'https://docs.aiand.com/models/catalog/', read: '2026-12-04' },
    { url: 'https://docs.aiand.com/api/chat-completions/', read: '2026-12-04' },
    { url: 'https://api.aiand.com/v1/models', read: '2026-12-09' },
  ],
}
