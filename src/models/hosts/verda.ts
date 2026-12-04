import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'verda',
  label: 'Verda',
  baseUrl: 'https://inference.verda.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['VERDA_INFERENCE_API_KEY'],
  keyPage: 'https://console.verda.com/',
  models: [
    { id: 'kimi-k3-1-pro', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-4-1-flash-1017', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'glm-5-4', contextWindow: 1048576, maxOutputTokens: 131072, images: true, efforts: ['high'] },
  ],
  needsReasoningBack: ['.'],
  liveList: true,
  note: 'answers only models enabled for your project in the Verda Console',
  sources: [
    { url: 'https://docs.verda.com/inference/openai-compatibility/', read: '2026-12-04' },
    { url: 'https://docs.verda.com/inference/models/', read: '2026-12-04' },
    { url: 'https://docs.verda.com/inference/models/kimi-k3-1-pro/', read: '2026-12-04' },
    { url: 'https://docs.verda.com/inference/models/deepseek-4-1-flash-1017/', read: '2026-12-04' },
    { url: 'https://docs.verda.com/inference/models/glm-5-4/', read: '2026-12-04' },
  ],
}
