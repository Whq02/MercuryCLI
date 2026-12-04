import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'chutes',
  label: 'Chutes',
  baseUrl: 'https://llm.chutes.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['CHUTES_API_KEY'],
  keyPage: 'https://chutes.ai/app/settings/api-keys',
  keyPrefix: 'cpk_',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048576, maxOutputTokens: 131072, images: false },
    { id: 'moonshotai/Kimi-K3-TEE', contextWindow: 1048576, maxOutputTokens: 65535, images: true },
    { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', contextWindow: 1000000, maxOutputTokens: 393216, images: false },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-TEE', contextWindow: 1048576, maxOutputTokens: 393216, images: true },
    { id: 'Qwen/Qwen4-Max', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
    { id: 'moonshotai/Kimi-K2.7-Code', contextWindow: 262144, maxOutputTokens: 16384, images: true },
  ],
  liveList: true,
  sources: [
    { url: 'https://chutes.ai/llms.txt', read: '2026-12-04' },
    { url: 'https://chutes.ai/agents/connect', read: '2026-12-04' },
    { url: 'https://chutes.ai/app/chute/chutes-zai-org-glm-5-3/llms.txt', read: '2026-12-04' },
    { url: 'https://chutes.ai/pricing', read: '2026-12-04' },
    { url: 'https://llm.chutes.ai/v1/models', read: '2026-12-04' },
  ],
}
