import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'deepinfra',
  label: 'DeepInfra',
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  dialect: 'chat-completions',
  keyEnv: ['DEEPINFRA_API_KEY'],
  keyPage: 'https://deepinfra.com/dash/api_keys',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048576, maxOutputTokens: 16384, images: false },
    { id: 'moonshotai/Kimi-K3.1-Pro', contextWindow: 1048576, maxOutputTokens: 16384, images: true },
    { id: 'moonshotai/Kimi-K3', contextWindow: 1048576, maxOutputTokens: 16384, images: true },
    { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', contextWindow: 1048576, maxOutputTokens: 16384, images: false },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', contextWindow: 1048576, maxOutputTokens: 16384, images: true },
    { id: 'openai/gpt-oss-120b', contextWindow: 131072, maxOutputTokens: 16384, images: false, efforts: ['low', 'medium', 'high'] },
  ],
  liveList: true,
  skip: ['embed', 'bge-', 'minilm', 'e5-', 'gte-', 'text2vec', 'mpnet', 'clip', 'tts', 'asr', 'whisper', 'voxtral', 'kokoro', 'chatterbox', 'csm-1b', 'higgsaudio', 'flux', 'bria', 'seedream', 'seedance', 'nano-banana', 'p-image', 'p-video', 'wan2', 'ltx-', 'pixverse', 'veo-', 'image', 'guard'],
  sources: [
    { url: 'https://docs.deepinfra.com/chat/overview', read: '2026-12-04' },
    { url: 'https://docs.deepinfra.com/chat/reasoning', read: '2026-12-04' },
    { url: 'https://docs.deepinfra.com/account/authentication', read: '2026-12-04' },
    { url: 'https://docs.deepinfra.com/quickstart', read: '2026-12-04' },
    { url: 'https://api.deepinfra.com/v1/openai/models', read: '2026-12-04' },
  ],
}
