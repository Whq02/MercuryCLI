import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'novita',
  label: 'Novita AI',
  baseUrl: 'https://api.novita.ai/openai/v1',
  otherAddresses: ['https://api.novita.ai/openai'],
  dialect: 'chat-completions',
  keyEnv: ['NOVITA_API_KEY'],
  keyPage: 'https://novita.ai/settings/key-management',
  models: [
    { id: 'zai-org/glm-5.3', contextWindow: 1048576, maxOutputTokens: 131072, images: false },
    { id: 'moonshotai/kimi-k3.1-pro', contextWindow: 1048576, maxOutputTokens: 1048576, images: true },
    { id: 'moonshotai/kimi-k3', contextWindow: 1048576, maxOutputTokens: 1048576, images: true },
    { id: 'deepseek/deepseek-v4-pro-0813', contextWindow: 1048576, maxOutputTokens: 393216, images: false },
    { id: 'deepseek/deepseek-v4.1-flash-1017', contextWindow: 1048576, maxOutputTokens: 393216, images: true },
    { id: 'qwen/qwen4-max', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
  ],
  needsReplyCap: true,
  alwaysSend: { separate_reasoning: true },
  liveList: true,
  skip: ['ming-image', 'qwen-mt'],
  note: 'runs nothing until the account has credit',
  sources: [
    { url: 'https://docs.novita.ai/api-reference/model-apis-llm-create-chat-completion', read: '2026-12-04' },
    { url: 'https://docs.novita.ai/guides/quickstart', read: '2026-12-04' },
    { url: 'https://docs.novita.ai/guides/llm-function-calling', read: '2026-12-04' },
    { url: 'https://docs.novita.ai/guides/llm-rate-limits', read: '2026-12-04' },
    { url: 'https://api.novita.ai/openai/v1/models', read: '2026-12-04' },
  ],
}
