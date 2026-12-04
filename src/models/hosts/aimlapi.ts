import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'aimlapi',
  label: 'AI/ML API',
  baseUrl: 'https://api.aimlapi.com/v1',
  dialect: 'chat-completions',
  keyEnv: ['AIMLAPI_API_KEY'],
  keyPage: 'https://aimlapi.com/app/keys',
  models: [
    { id: 'anthropic/claude-opus-5.5', contextWindow: 1000000, maxOutputTokens: 128000, efforts: ['low', 'medium', 'high'] },
    { id: 'anthropic/claude-sonnet-5.5', contextWindow: 1000000, maxOutputTokens: 128000 },
    { id: 'openai/gpt-6.2-astra', contextWindow: 1050000, maxOutputTokens: 128000 },
    { id: 'google/gemini-3.1-pro-preview', contextWindow: 1000000, maxOutputTokens: 65536 },
    { id: 'moonshot/kimi-k3-1-pro', contextWindow: 1048576, maxOutputTokens: 1048576 },
    { id: 'deepseek/deepseek-v4-pro', contextWindow: 1000000, maxOutputTokens: 384000 },
  ],
  needsReasoningBack: ['deepseek', 'kimi', 'glm', 'qwen'],
  liveList: true,
  skip: [
    'embed|rerank|voyage|ocr|document-ai|classify|decision|clef|jev(?!-router)|liquid/d1(?!-router)',
    'tts|whisper|transcri|speech|music|voice|eleven|deepgram|cartesia|cosyvoice|lyria|suno|mureka/|stable-audio|seed-audio|^aai/|realtime|-live',
    'video|sora|veo|seedance|dreamina|wan2|wan-2|wan3|(^|/)kling|happyhorse|omnihuman|hailuo|pixverse|luma|runway|pika|vidu|ltxv|veed/|minimax/h3|avatar|lipsync|sync|animate|vace|r2v|t2v|i2v',
    'imagen|flux|dall-e|seedream|seededit|recraft|ideogram|stable-diffusion|sdxl|^stability|bria|hidream|kolors|photon|reve/|krea|nano-banana|gemini-omni|grok-imagine|gpt-image|qwen-image|z-image|hunyuan-image|muse-image|image-gen|image-to-image|image-01|/image|/edit$|-edit$|^gemini-25-flash-image|gemini-3-1-flash-lite-image',
    'topaz|upscale|mask|3d|tripo|i2i|t2i|uso$',
    'gpt-5-[2-5]-pro|gpt-5\\.[2-5]-pro-20|gpt-5-3-codex',
  ],
  note: 'runs only on bought credit; its free tier is paused',
  sources: [
    { url: 'https://docs.aimlapi.com/quickstart/simple-model', read: '2026-12-04' },
    { url: 'https://docs.aimlapi.com/integrations/oh-my-pi.md', read: '2026-12-04' },
    { url: 'https://docs.aimlapi.com/faq/how-can-i-work-with-my-api-keys', read: '2026-12-04' },
    { url: 'https://api.aimlapi.com/docs-json?model=anthropic%2Fclaude-opus-5.5&endpoint=openai%2Fchat-completions', read: '2026-12-04' },
    { url: 'https://docs.aimlapi.com/faq/free-tier.md', read: '2026-12-04' },
  ],
}
