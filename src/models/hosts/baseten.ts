import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'baseten',
  label: 'Baseten',
  baseUrl: 'https://inference.baseten.co/v1',
  dialect: 'chat-completions',
  keyEnv: ['BASETEN_API_KEY'],
  keyPage: 'https://app.baseten.co/settings/api_keys',
  sessionAffinityHeader: 'x-session-affinity',
  models: [
    { id: 'zai-org/GLM-5.4', contextWindow: 1048000, maxOutputTokens: 131000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'zai-org/GLM-5.3', contextWindow: 1048000, maxOutputTokens: 131000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'moonshotai/Kimi-K3.1-Pro', contextWindow: 1000000, maxOutputTokens: 131000, images: true, efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'moonshotai/Kimi-K3', contextWindow: 1048000, maxOutputTokens: 131000, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', contextWindow: 1048000, maxOutputTokens: 384000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', contextWindow: 1048000, maxOutputTokens: 262000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  ],
  needsReplyCap: true,
  needsReasoningBack: ['^reflection/beam'],
  liveList: true,
  skip: ['(bison|groundhog|mammoth|elephant|joey)-1'],
  note: 'allows 15 requests a minute until the account is verified',
  sources: [
    { url: 'https://docs.baseten.co/inference/model-apis/overview', read: '2026-12-09' },
    { url: 'https://docs.baseten.co/inference/model-apis/reasoning', read: '2026-12-04' },
    { url: 'https://docs.baseten.co/reference/inference-api/chat-completions', read: '2026-12-06' },
    { url: 'https://docs.baseten.co/inference/model-apis/pricing-and-limits', read: '2026-12-04' },
    { url: 'https://docs.baseten.co/organization/api-keys', read: '2026-12-04' },
  ],
}
