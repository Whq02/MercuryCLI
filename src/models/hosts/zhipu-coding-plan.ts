import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'zhipu-coding-plan',
  label: 'Zhipu GLM Coding Plan',
  baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
  dialect: 'chat-completions',
  keyEnv: ['ZHIPU_API_KEY'],
  keyPage: 'https://bigmodel.cn/apikey/coding-plan-per',
  models: [
    { id: 'glm-5.4', contextWindow: 1000000, maxOutputTokens: 131072, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'glm-5.3', contextWindow: 1000000, maxOutputTokens: 131072, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'glm-5.3-flash', contextWindow: 1000000, maxOutputTokens: 131072, images: true, efforts: ['low', 'high', 'max'] },
  ],
  needsReasoningBack: ['.'],
  liveList: true,
  note: "Zhipu's terms list the tools this plan may be used in",
  sources: [
    { url: 'https://docs.bigmodel.cn/cn/coding-plan/tool/others.md', read: '2026-12-04' },
    { url: 'https://docs.bigmodel.cn/cn/coding-plan/overview', read: '2026-12-04' },
    { url: 'https://docs.bigmodel.cn/cn/coding-plan/latest-model.md', read: '2026-12-04' },
    { url: 'https://docs.bigmodel.cn/cn/guide/models/glm-5.4.md', read: '2026-12-04' },
    { url: 'https://docs.bigmodel.cn/api-reference/%E6%A8%A1%E5%9E%8B-api/%E5%AF%B9%E8%AF%9D%E8%A1%A5%E5%85%A8.md', read: '2026-12-04' },
  ],
}
