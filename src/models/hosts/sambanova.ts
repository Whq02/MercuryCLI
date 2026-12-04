import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'sambanova',
  label: 'SambaNova',
  baseUrl: 'https://api.sambanova.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['SAMBANOVA_API_KEY'],
  keyPage: 'https://cloud.sambanova.ai/apis',
  models: [
    { id: 'gpt-oss-120b', contextWindow: 131072, maxOutputTokens: 131072, efforts: ['low', 'medium', 'high'] },
    { id: 'GLM-5.3', contextWindow: 1048576, maxOutputTokens: 1048576 },
    { id: 'MiniMax-M3.1-Flash', contextWindow: 1048576, maxOutputTokens: 1048576, efforts: ['low', 'medium', 'high'] },
    { id: 'gemma-4-31B-it', contextWindow: 131072, maxOutputTokens: 131072 },
  ],
  neverSend: ['prompt_cache_key'],
  liveList: true,
  skip: ['embed', 'whisper', 'clip'],
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.sambanova.ai/docs/api-reference/chat-completions/create-chat-based-completion', read: '2026-12-04' },
    { url: 'https://api.sambanova.ai/v1/models', read: '2026-12-04' },
    { url: 'https://cloud.sambanova.ai/plans', read: '2026-12-04' },
  ],
}
