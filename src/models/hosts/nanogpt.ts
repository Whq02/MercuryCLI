import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'nanogpt',
  label: 'NanoGPT',
  baseUrl: 'https://api.nano-gpt.com/api/v1',
  otherAddresses: ['https://nano-gpt.com/api/v1', 'https://api.nano-gpt.com/api/subscription/v1'],
  dialect: 'chat-completions',
  keyEnv: ['NANOGPT_API_KEY', 'NANO_GPT_API_KEY'],
  keyPage: 'https://nano-gpt.com/api',
  models: [
    { id: 'anthropic/claude-opus-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'anthropic/claude-sonnet-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'openai/gpt-6.2-astra', contextWindow: 922000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'google/gemini-3.1-pro-preview', contextWindow: 1048576, maxOutputTokens: 65536, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'z-ai/glm-5.4', contextWindow: 1048576, maxOutputTokens: 131072, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek/deepseek-v4.1-flash', contextWindow: 1048576, maxOutputTokens: 384000, images: true, efforts: ['low', 'high', 'max'] },
  ],
  liveList: true,
  skip: ['-image'],
  note: 'runs on a prepaid balance or a Pro subscription',
  sources: [
    { url: 'https://docs.nano-gpt.com/introduction', read: '2026-12-04' },
    { url: 'https://docs.nano-gpt.com/authentication', read: '2026-12-04' },
    { url: 'https://docs.nano-gpt.com/api-reference/endpoint/chat-completion', read: '2026-12-04' },
    { url: 'https://docs.nano-gpt.com/api-reference/miscellaneous/extended-thinking', read: '2026-12-04' },
    { url: 'https://api.nano-gpt.com/api/v1/models?detailed=true', read: '2026-12-04' },
  ],
}
