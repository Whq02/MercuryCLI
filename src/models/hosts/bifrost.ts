import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'bifrost',
  label: 'Bifrost',
  baseUrl: 'http://localhost:8080/openai/v1',
  dialect: 'chat-completions',
  keyEnv: ['BIFROST_VIRTUAL_KEY', 'BIFROST_API_KEY'],
  keyPage: 'https://docs.getbifrost.ai/features/governance/virtual-keys',
  sessionAffinityHeader: 'x-bf-session-id',
  models: [],
  liveList: true,
  skip: ['embed', 'rerank', '-tts', 'transcribe', 'whisper', 'realtime', '/dall-e', '/gpt-image-', 'moderation'],
  note: 'is a gateway you run yourself, at http://localhost:8080 unless you move it',
  addressIsYours: true,
  sources: [
    { url: 'https://docs.getbifrost.ai/api-reference/openai-integration/list-models-openai-format.md', read: '2026-12-04' },
    { url: 'https://docs.getbifrost.ai/api-reference/openai-integration/create-chat-completion-openai-format.md', read: '2026-12-04' },
    { url: 'https://docs.getbifrost.ai/features/governance/virtual-keys', read: '2026-12-04' },
    { url: 'https://docs.getbifrost.ai/providers/session-affinity.md', read: '2026-12-04' },
    { url: 'https://docs.getbifrost.ai/quickstart/cli/contexts.md', read: '2026-12-04' },
  ],
}
