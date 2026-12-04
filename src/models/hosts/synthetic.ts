import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'synthetic',
  label: 'Synthetic',
  baseUrl: 'https://api.synthetic.new/openai/v1',
  otherAddresses: ['https://api.synthetic.new/v1'],
  dialect: 'chat-completions',
  keyEnv: ['SYNTHETIC_API_KEY'],
  keyPage: 'https://dev.synthetic.new/docs/api/overview',
  models: [
    { id: 'hf:moonshotai/Kimi-K3.1-Pro', contextWindow: 524288, maxOutputTokens: 65536, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'hf:zai-org/GLM-5.3', contextWindow: 524288, maxOutputTokens: 65536, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'hf:zai-org/GLM-5.3-Flash', contextWindow: 524288, maxOutputTokens: 65536, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'hf:deepseek-ai/DeepSeek-V4.1-Flash-1017', contextWindow: 524288, maxOutputTokens: 65536, images: true, efforts: ['low', 'high', 'xhigh', 'max'] },
    { id: 'hf:Qwen/Qwen3.8-27B', contextWindow: 262144, maxOutputTokens: 65536, images: true, efforts: ['low', 'medium', 'xhigh'] },
    { id: 'hf:openai/gpt-oss-120b', contextWindow: 131072, maxOutputTokens: 65536, images: false, efforts: ['low', 'medium', 'high'] },
  ],
  liveList: true,
  sources: [
    { url: 'https://dev.synthetic.new/docs/api/overview', read: '2026-12-04' },
    { url: 'https://dev.synthetic.new/docs/openai/chat-completions', read: '2026-12-04' },
    { url: 'https://dev.synthetic.new/docs/openai/models', read: '2026-12-04' },
    { url: 'https://synthetic.new/pricing', read: '2026-12-04' },
    { url: 'https://api.synthetic.new/openai/v1/models', read: '2026-12-04' },
  ],
}
