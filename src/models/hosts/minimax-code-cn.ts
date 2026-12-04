import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'minimax-code-cn',
  label: 'MiniMax M Plan (China)',
  baseUrl: 'https://api.minimax.cn/v1',
  dialect: 'chat-completions',
  keyEnv: ['MINIMAX_CODE_CN_API_KEY'],
  keyPage: 'https://platform.minimax.cn/console/plan',
  keyPrefix: 'sk-cp-',
  models: [
    { id: 'MiniMax-M4', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'MiniMax-M3.1-Flash', contextWindow: 1000000, maxOutputTokens: 524288, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  ],
  needsReasoningBack: ['.'],
  liveList: true,
  skip: ['speech', 'hailuo', '-h3', 'image-01', 'music'],
  note: 'takes an M Plan subscription key (sk-cp-), not a pay-as-you-go key',
  sources: [
    { url: 'https://platform.minimax.cn/docs/m-plan/other-tools.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/m-plan/intro.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/m-plan/faq.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/guides/text-generation.md', read: '2026-12-04' },
    { url: 'https://platform.minimax.cn/docs/api-reference/text-chat-openai.md', read: '2026-12-04' },
  ],
}
