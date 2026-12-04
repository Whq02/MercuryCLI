import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'stepfun',
  label: 'StepFun',
  baseUrl: 'https://api.stepfun.ai/v1',
  dialect: 'chat-completions',
  keyEnv: ['STEPFUN_API_KEY'],
  keyPage: 'https://platform.stepfun.ai/interface-key',
  models: [
    { id: 'step-5', contextWindow: 1000000, maxOutputTokens: 64000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'step-5-preview', contextWindow: 1000000, maxOutputTokens: 64000, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'step-3.7-flash', contextWindow: 256000, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'step-3.5-flash-2603', contextWindow: 256000, images: false, efforts: ['low', 'high'] },
    { id: 'step-3.5-flash', contextWindow: 256000, images: false },
  ],
  liveList: true,
  skip: ['^stepaudio-', '^step-image-', '^step-tts-', '^step-2x-large', '^dr-search-api$'],
  note: 'takes a platform.stepfun.ai key; StepFun China and Step Plan keys fail here',
  sources: [
    { url: 'https://platform.stepfun.ai/docs/en/api-reference/chat/chat-completion-create.md', read: '2026-12-04' },
    { url: 'https://platform.stepfun.ai/docs/en/guides/models/overview.md', read: '2026-12-04' },
    { url: 'https://platform.stepfun.ai/docs/en/guides/models/step-5.md', read: '2026-12-04' },
    { url: 'https://platform.stepfun.ai/docs/en/guides/models/step-5-preview.md', read: '2026-12-04' },
    { url: 'https://platform.stepfun.ai/docs/en/guides/pricing/details', read: '2026-12-04' },
  ],
}
