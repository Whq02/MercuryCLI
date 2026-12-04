import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'coreweave',
  label: 'CoreWeave Serverless Inference',
  baseUrl: 'https://api.inference.wandb.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['COREWEAVE_API_KEY'],
  keyPage: 'https://forge.coreweave.com/settings',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048000, images: false },
    { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', contextWindow: 1048000, images: false },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', contextWindow: 1048000, images: true },
    { id: 'moonshotai/Kimi-K2.7-Code', contextWindow: 262000, images: true },
    { id: 'MiniMaxAI/MiniMax-M3', contextWindow: 262000, images: true },
    { id: 'openai/gpt-oss-120b', contextWindow: 131000, images: false, efforts: ['low', 'medium', 'high'] },
  ],
  liveList: true,
  note: 'gives a free allowance, then runs nothing until pay-as-you-go is on',
  sources: [
    { url: 'https://docs.coreweave.com/products/inference/serverless/api-reference', read: '2026-12-04' },
    { url: 'https://docs.coreweave.com/products/inference/serverless/api-reference/chat-completions', read: '2026-12-04' },
    { url: 'https://docs.coreweave.com/products/inference/serverless/models', read: '2026-12-04' },
    { url: 'https://docs.coreweave.com/products/inference/serverless/usage-limits', read: '2026-12-04' },
    { url: 'https://docs.coreweave.com/products/inference/serverless', read: '2026-12-04' },
  ],
}
