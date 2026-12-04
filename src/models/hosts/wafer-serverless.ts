import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'wafer-serverless',
  label: 'Wafer Serverless',
  baseUrl: 'https://pass.wafer.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['WAFER_SERVERLESS_API_KEY'],
  keyPage: 'https://app.wafer.ai',
  models: [
    { id: 'GLM-5.3', contextWindow: 1048576, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'Kimi-K3.1-Pro', contextWindow: 1048576, maxOutputTokens: 131072, images: true, efforts: ['high', 'max'] },
    { id: 'DeepSeek-V4-Pro', contextWindow: 1048576, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'DeepSeek-V4.1-Flash-1017', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'Qwen3.8-27B', contextWindow: 262144, maxOutputTokens: 120000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'GLM-5.3-Flash', contextWindow: 1048576, maxOutputTokens: 196608, images: true, efforts: ['low', 'high', 'max'] },
  ],
  liveList: true,
  note: 'runs nothing until credits are bought',
  sources: [
    { url: 'https://docs.wafer.ai/serverless.md', read: '2026-12-04' },
    { url: 'https://docs.wafer.ai/serverless/models.md', read: '2026-12-04' },
    { url: 'https://docs.wafer.ai/serverless/chat-completions.md', read: '2026-12-04' },
    { url: 'https://docs.wafer.ai/serverless/errors.md', read: '2026-12-04' },
    { url: 'https://pass.wafer.ai/v1/models', read: '2026-12-04' },
  ],
}
