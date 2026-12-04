import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'zenmux',
  label: 'ZenMux',
  baseUrl: 'https://zenmux.ai/api/v1',
  dialect: 'chat-completions',
  keyEnv: ['ZENMUX_API_KEY'],
  keyPage: 'https://zenmux.ai/settings/keys',
  models: [
    { id: 'anthropic/claude-opus-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true },
    { id: 'anthropic/claude-sonnet-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true },
    { id: 'openai/gpt-6.2-astra', contextWindow: 1050000, maxOutputTokens: 128000, images: true },
    { id: 'google/gemini-3.1-pro-preview', contextWindow: 1048576, maxOutputTokens: 65535, images: true },
    { id: 'moonshotai/kimi-k3.1-pro', contextWindow: 1048576, maxOutputTokens: 1048576, images: true },
    { id: 'z-ai/glm-5.4', contextWindow: 1000000, maxOutputTokens: 128000, images: true },
  ],
  replyCapField: 'max_completion_tokens',
  neverSend: ['prompt_cache_key'],
  liveList: true,
  skip: [
    'tts', 'asr', 'transcri', 'stt', 'embedding', 'rerank', 'gpt-image', '-image', 'imagine', 'seedance', 'kling',
    'pixverse/', 'wan3', 'minimax-h3', 'flux', 'clef', 'muse-image', 'llada-image',
  ],
  note: 'has no API on its free plan; a key needs a paid plan or a prepaid balance',
  sources: [
    { url: 'https://zenmux.ai/docs/guide/quickstart.html', read: '2026-12-04' },
    { url: 'https://zenmux.ai/docs/api/openai/create-chat-completion.html', read: '2026-12-04' },
    { url: 'https://zenmux.ai/docs/guide/subscription.html', read: '2026-12-04' },
    { url: 'https://zenmux.ai/docs/guide/pay-as-you-go.html', read: '2026-12-04' },
    { url: 'https://zenmux.ai/api/v1/models', read: '2026-12-04' },
  ],
}
