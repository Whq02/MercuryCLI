import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'gmi-cloud',
  label: 'GMI Cloud',
  baseUrl: 'https://api.gmi-serving.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['GMI_API_KEY'],
  keyPage: 'https://console.gmicloud.ai/user-setting/api-keys',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048576, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4-Flash-0731', contextWindow: 1048575, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'MiniMaxAI/MiniMax-M3', contextWindow: 1048576, images: true },
  ],
  needsReplyCap: true,
  alwaysSend: { context_length_exceeded_behavior: 'error' },
  liveList: true,
  skip: ['clip', 'tts', 'speech', 'music', 'voice', 'image', 'video', 'i2v', 't2v', 'seedance', 'seedream', 'kling', 'pixverse', '^veo-', 'wan2', 'hailuo', '^bria-', 'ocr'],
  sources: [
    { url: 'https://docs.gmicloud.ai/inference-engine/api-reference/llm-api-reference.md', read: '2026-12-04' },
    { url: 'https://docs.gmicloud.ai/coding-tools/codex.md', read: '2026-12-04' },
    { url: 'https://console.gmicloud.ai/model/llm/glm-5-3/f2b6325c-ea70-4c19-802b-5a5f839259e3', read: '2026-12-04' },
    { url: 'https://console.gmicloud.ai/model/llm/deepseek-v4-flash-0731/5709fa67-fe41-482b-8197-45282e7ea42a', read: '2026-12-04' },
    { url: 'https://console.gmicloud.ai/model/llm/minimax-m3/3c25d31e-d652-4d0b-bb0f-24476766da32', read: '2026-12-04' },
  ],
}
