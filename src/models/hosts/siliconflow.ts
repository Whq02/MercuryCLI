import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'siliconflow',
  label: 'SiliconFlow',
  baseUrl: 'https://api.siliconflow.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['SILICONFLOW_API_KEY'],
  keyPage: 'https://cloud.siliconflow.com/account/ak',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048576, maxOutputTokens: 262000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4-Pro-0813', contextWindow: 1048576, maxOutputTokens: 393000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', contextWindow: 1048576, maxOutputTokens: 393000, images: true },
    { id: 'moonshotai/Kimi-K3.1-Pro', contextWindow: 1048576, maxOutputTokens: 262000, images: true },
    { id: 'Qwen/Qwen3.8-27B', contextWindow: 262144, maxOutputTokens: 262000, images: true, efforts: ['low', 'medium', 'xhigh'] },
  ],
  needsReasoningBack: ['deepseek-v3\\.2', 'glm-4\\.7'],
  liveList: true,
  skip: ['embedding', 'reranker', 'bge-', 'bce-', 'stable-diffusion', 'image', 'flux', 'kolors', 'sensevoice', 'cosyvoice', 'fish-speech', 'indextts', 'sovits', 'whisper', 'hunyuanvideo', 'wan2', 'ltx-video', 'speech', 'moderator', 'tts', 'kev-'],
  note: 'takes keys from cloud.siliconflow.com; a .cn key belongs to siliconflow-cn',
  sources: [
    { url: 'https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions', read: '2026-12-04' },
    { url: 'https://docs.siliconflow.com/en/api-reference/models/get-model-list', read: '2026-12-04' },
    { url: 'https://www.siliconflow.com/models', read: '2026-12-04' },
    { url: 'https://www.siliconflow.com/models/glm-5-3', read: '2026-12-04' },
    { url: 'https://www.siliconflow.com/models/qwen3-8-27b', read: '2026-12-04' },
  ],
}
