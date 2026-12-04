import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'arkanecloud',
  label: 'Arkane Cloud',
  baseUrl: 'https://console.arkanecloud.com/api/v2',
  dialect: 'chat-completions',
  keyEnv: ['ARKANE_CLOUD_API_KEY', 'ARKANECLOUD_API_KEY'],
  keyPage: 'https://console.arkanecloud.com/management',
  models: [
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', contextWindow: 1000000 },
    { id: 'deepseek-ai/DeepSeek-V4-Flash', contextWindow: 1000000 },
    { id: 'moonshotai/Kimi-K3.1-Pro', contextWindow: 1000000 },
    { id: 'zai-org/GLM-5.3' },
    { id: 'deepseek-ai/DeepSeek-V4-Pro' },
    { id: 'qwen38-27b', contextWindow: 1000000 },
  ],
  needsReplyCap: true,
  liveList: true,
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.arkanecloud.com/arkane-cloud/inference/api.md', read: '2026-12-04' },
    { url: 'https://docs.arkanecloud.com/arkane-cloud/inference/authorization.md', read: '2026-12-04' },
    { url: 'https://docs.arkanecloud.com/arkane-cloud/api-reference/api-reference/chat-completions.md', read: '2026-12-04' },
    { url: 'https://docs.arkanecloud.com/arkane-cloud/api-reference/api-reference/models.md', read: '2026-12-04' },
    { url: 'https://console.arkanecloud.com/models', read: '2026-12-04' },
  ],
}
