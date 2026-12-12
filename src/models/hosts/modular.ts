import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'modular',
  label: 'Modular',
  baseUrl: 'https://api.modular.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['MODULAR_API_KEY'],
  keyPage: 'https://console.modular.com/api_keys',
  keyPrefix: 'sk-mod-',
  models: [
    { id: 'zai-org/glm-5.3', contextWindow: 1000000, images: false },
    { id: 'deepseek/deepseek-v4.1-flash-1017', contextWindow: 1000000, images: true },
    { id: 'MiniMaxAI/MiniMax-M3.1-Flash', contextWindow: 1000000, images: true },
    { id: 'qwen/qwen3.8-27b', contextWindow: 256000, images: true },
    { id: 'google/gemma-4-31b-it', contextWindow: 256000, images: true },
    { id: 'meta-models/Muse-Glimmer-30B', images: true },
    { id: 'nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B', contextWindow: 1000000, images: false },
  ],
  liveList: false,
  sources: [
    { url: 'https://docs.modular.com/models.md', read: '2026-12-12' },
    { url: 'https://www.modular.com/models/muse-glimmer', read: '2026-12-12' },
    { url: 'https://docs.modular.com/api/inference/create-chat-completion.md', read: '2026-12-04' },
    { url: 'https://docs.modular.com/inference/reasoning.md', read: '2026-12-04' },
    { url: 'https://docs.modular.com/administration/api-keys.md', read: '2026-12-04' },
    { url: 'https://www.modular.com/', read: '2026-12-04' },
  ],
}
