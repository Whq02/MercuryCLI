import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'litellm',
  label: 'LiteLLM',
  baseUrl: 'http://localhost:4000/v1',
  dialect: 'chat-completions',
  keyEnv: ['LITELLM_API_KEY'],
  keyPage: 'https://docs.litellm.ai/docs/proxy/docker_quick_start',
  models: [],
  liveList: true,
  skip: ['embed', 'rerank', 'tts', 'whisper', 'transcri', 'moderation'],
  note: 'is a gateway you run yourself, at http://localhost:4000 unless you move it',
  addressIsYours: true,
  sources: [
    { url: 'https://docs.litellm.ai/docs/proxy/docker_quick_start', read: '2026-12-04' },
    { url: 'https://docs.litellm.ai/docs/proxy/virtual_keys', read: '2026-12-04' },
    { url: 'https://docs.litellm.ai/docs/proxy/model_discovery', read: '2026-12-04' },
    { url: 'https://docs.litellm.ai/docs/reasoning_content', read: '2026-12-04' },
  ],
}
