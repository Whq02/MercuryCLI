import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'cline-pass',
  label: 'ClinePass',
  baseUrl: 'https://api.cline.bot/api/v1',
  dialect: 'chat-completions',
  keyEnv: ['CLINE_API_KEY'],
  keyPage: 'https://app.cline.bot/dashboard/account',
  headers: { 'X-Response-Format': 'openai' },
  models: [
    { id: 'cline-pass/kimi-k3', contextWindow: 1048576, maxOutputTokens: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'cline-pass/glm-5.3', contextWindow: 1048576, maxOutputTokens: 131072, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'cline-pass/qwen3.8-max', contextWindow: 1000000, maxOutputTokens: 131072, images: true, efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
    { id: 'cline-pass/deepseek-v4-pro', contextWindow: 1048576, maxOutputTokens: 384000, images: false, efforts: ['high', 'xhigh'] },
    { id: 'cline-pass/kimi-k3.1-pro' },
    { id: 'cline-pass/deepseek-v4.1-flash-1017' },
    { id: 'cline-pass/glm-5.3-flash' },
    { id: 'cline-pass/minimax-m3.1-flash' },
  ],
  liveList: false,
  note: 'needs a ClinePass subscription at $9.99 a month',
  sources: [
    { url: 'https://docs.cline.bot/getting-started/clinepass', read: '2026-12-09' },
    { url: 'https://docs.cline.bot/api/chat-completions', read: '2026-12-04' },
    { url: 'https://docs.cline.bot/api/authentication', read: '2026-12-04' },
    { url: 'https://cline.bot/cline-pass', read: '2026-12-04' },
    { url: 'https://api.cline.bot/api/v1/ai/cline/recommended-models', read: '2026-12-09' },
  ],
}
