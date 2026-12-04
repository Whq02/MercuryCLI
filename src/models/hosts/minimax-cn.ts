import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'minimax-cn',
  label: 'MiniMax (China)',
  baseUrl: 'https://api.minimax.cn/v1',
  dialect: 'chat-completions',
  keyEnv: ['MINIMAX_CN_API_KEY'],
  keyPage: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
  models: [
    { id: 'MiniMax-M4', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'MiniMax-M3.1-Flash', contextWindow: 1000000, maxOutputTokens: 524288, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'MiniMax-M3', contextWindow: 1000000, maxOutputTokens: 524288, images: true },
  ],
  needsReasoningBack: ['.'],
  liveList: true,
  skip: ['speech', 'hailuo', '-h3', 'image-01', 'music'],
  note: 'takes a pay-as-you-go key from platform.minimax.cn, not an M Plan key',
  sources: [
    { url: 'https://platform.minimax.cn/docs/guides/text-generation.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/api-reference/text-chat-openai.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/api-reference/models/openai/list-models.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/guides/quickstart-preparation.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/faq/models.md', read: '2026-12-04' },
  ],
}
