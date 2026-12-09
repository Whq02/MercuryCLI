import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'siliconflow-cn',
  label: 'SiliconFlow (China)',
  baseUrl: 'https://api.siliconflow.cn/v1',
  dialect: 'chat-completions',
  keyEnv: ['SILICONFLOW_CN_API_KEY'],
  keyPage: 'https://cloud.siliconflow.cn/account/ak',
  models: [
    { id: 'zai-org/GLM-5.3', contextWindow: 1048576, images: false },
    { id: 'deepseek-ai/DeepSeek-V4-Pro', contextWindow: 1048576, images: false },
    { id: 'deepseek-ai/DeepSeek-V4-Flash', contextWindow: 1024000, maxOutputTokens: 384000, images: false, efforts: ['low', 'high', 'max'] },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', contextWindow: 1048576, images: true },
    { id: 'Qwen/Qwen3.8-27B', contextWindow: 256000, images: true },
  ],
  liveList: true,
  skip: ['embedding', 'reranker', 'bge-', 'bce-', 'stable-diffusion', 'image', 'flux', 'kolors', 'sensevoice', 'cosyvoice', 'fish-speech', 'indextts', 'sovits', 'whisper', 'hunyuanvideo', 'wan2', 'ltx-video', 'speech', 'moderator', 'tts', 'kev-', 'asr', 'ocr'],
  note: 'takes keys from cloud.siliconflow.cn, exported as SILICONFLOW_CN_API_KEY',
  sources: [
    { url: 'https://docs.siliconflow.cn/docs/api/chat-completions-post', read: '2026-12-04' },
    { url: 'https://docs.siliconflow.cn/docs/api/models-get', read: '2026-12-04' },
    { url: 'https://www.siliconflow.cn/models', read: '2026-12-09' },
    { url: 'https://www.siliconflow.cn/models/zai-org%2FGLM-5.3', read: '2026-12-04' },
    { url: 'https://www.siliconflow.cn/models/deepseek-ai%2FDeepSeek-V4.1-Flash', read: '2026-12-04' },
  ],
}
