import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'xiaomi-token-plan-sgp',
  label: 'Xiaomi MiMo Token Plan (Singapore)',
  baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['XIAOMI_TOKEN_PLAN_SGP_API_KEY'],
  keyPage: 'https://platform.xiaomimimo.com/console/plan-manage',
  keyPrefix: 'tp-',
  models: [
    { id: 'mimo-v2.6-pro', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
    { id: 'mimo-v2.6-flash', contextWindow: 1000000, maxOutputTokens: 131072, images: true },
  ],
  replyCapField: 'max_completion_tokens',
  needsReasoningBack: ['.'],
  liveList: true,
  skip: ['-asr', '-tts'],
  note: 'takes only a tp- key from the cluster its Token Plan page names',
  sources: [
    { url: 'https://mimo.mi.com/docs/en-US/tokenplan/Token%20Plan/subscription', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/api/chat/openai-api-post', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/quick-start/summary/model', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/quick-start/usage-guide/text-generation/deep-thinking', read: '2026-12-04' },
    { url: 'https://mimo.mi.com/docs/en-US/quick-start/faq/api-integration', read: '2026-12-04' },
  ],
}
