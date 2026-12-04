import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'nvidia',
  label: 'NVIDIA',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['NVIDIA_API_KEY'],
  keyPage: 'https://build.nvidia.com/models',
  models: [
    { id: 'moonshotai/kimi-k3.1-pro', contextWindow: 1048576, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'z-ai/glm-5.3-flash', contextWindow: 1000000, images: true },
    { id: 'minimaxai/minimax-m3.1-flash', contextWindow: 262000, images: true },
    { id: 'stepfun-ai/step-5-preview', contextWindow: 1000000, images: true },
    { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', contextWindow: 262000, images: true },
    { id: 'nvidia/nemotron-3-ultra-550b-a55b', contextWindow: 1000000, images: false },
  ],
  liveList: true,
  skip: ['embed', 'rerank', 'clip', 'gliner', 'detector', 'guard', 'safety', 'parse', 'translate', 'calibration', 'starcoder'],
  note: 'a trial for prototyping: calls spend the free credits given at sign-up',
  sources: [
    { url: 'https://docs.api.nvidia.com/nim/reference/llm-apis', read: '2026-12-04' },
    { url: 'https://docs.api.nvidia.com/nim/docs/api-quickstart', read: '2026-12-04' },
    { url: 'https://docs.api.nvidia.com/nim/docs/faq', read: '2026-12-04' },
    { url: 'https://build.nvidia.com/moonshotai/kimi-k3_1-pro/apireference', read: '2026-12-04' },
    { url: 'https://integrate.api.nvidia.com/v1/models', read: '2026-12-04' },
  ],
}
