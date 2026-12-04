import type { KeyHost } from './keyHost.js'

export const host: KeyHost = {
  id: 'vercel-ai-gateway',
  label: 'Vercel AI Gateway',
  baseUrl: 'https://ai-gateway.vercel.sh/v1',
  otherAddresses: ['https://eu.ai-gateway.vercel.sh/v1', 'https://us.ai-gateway.vercel.sh/v1'],
  dialect: 'chat-completions',
  keyEnv: ['AI_GATEWAY_API_KEY', 'VERCEL_AI_GATEWAY_API_KEY'],
  keyPage: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys',
  keyPrefix: 'vck_',
  models: [
    { id: 'anthropic/claude-opus-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'anthropic/claude-sonnet-5.5', contextWindow: 1000000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'openai/gpt-6.2-astra', contextWindow: 1050000, maxOutputTokens: 128000, images: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'google/gemini-3.1-pro-preview', contextWindow: 1000000, maxOutputTokens: 64000, images: true, efforts: ['low', 'medium', 'high'] },
    { id: 'moonshotai/kimi-k3.1-pro', contextWindow: 1000000, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
    { id: 'zai/glm-5.4', contextWindow: 1048576, maxOutputTokens: 262144, images: true, efforts: ['low', 'high', 'max'] },
  ],
  liveList: true,
  skip: [
    'embed', 'rerank', 'tts', 'transcri', 'whisper', 'stt', 'realtime', '-live', 'image', 'imagine', 'flux',
    'seedream', 'seedance', 'recraft', 'veo-', 'wan-v', 'klingai/', 'video', 'eleven', 'voxtral', 'voice',
    'fish-audio/', 'music', 'sound-effects', 'decision', 'decider', 'jev', 'topaz/', 'scribe', 'voyage',
    'assemblyai/', 'baseten/', 'liquid/d1', 'modaic/', 'drex', 'subq-snap', 'scaledown/extract', 'classify',
    'convaiinnovations/', 'heygen/', 'minimax-h3', 'proteus',
  ],
  note: 'gives $5 a month for Free Tier models only; the rest need bought credits',
  sources: [
    { url: 'https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions', read: '2026-12-04' },
    { url: 'https://vercel.com/docs/ai-gateway/security-and-compliance/regional-hosting', read: '2026-12-04' },
    { url: 'https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys', read: '2026-12-04' },
    { url: 'https://vercel.com/docs/ai-gateway/pricing', read: '2026-12-04' },
    { url: 'https://ai-gateway.vercel.sh/v1/models', read: '2026-12-04' },
  ],
}
