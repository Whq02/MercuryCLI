export const TOGETHER_OBSERVED_AT = '2026-12-09'
const TOGETHER_MODEL_PREFIX = 'together/'

type TogetherThinkingDial = 'toggle' | 'none'

interface TogetherDisplayPin {
  id: string
  observedAt?: string
  source?: string
  displayName: string
  contextWindow?: number
  costInPerMtok: number
  costOutPerMtok: number
  cachedInPerMtok?: number
  thinking: TogetherThinkingDial
  images?: boolean
  free?: boolean
}

export const TOGETHER_DISPLAY_PINS: readonly TogetherDisplayPin[] = [
  { id: 'moonshotai/Kimi-K3', displayName: 'Kimi K3', contextWindow: 1_048_576, costInPerMtok: 3, cachedInPerMtok: 0.3, costOutPerMtok: 15, thinking: 'toggle', images: true },
  { id: 'moonshotai/Kimi-K3.1-Pro', displayName: 'Kimi K3.1 Pro', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_576, costInPerMtok: 2, cachedInPerMtok: 0.2, costOutPerMtok: 10, thinking: 'none', images: true },
  { id: 'zai-org/GLM-5.3', displayName: 'GLM 5.3', observedAt: '2026-12-11', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_575, costInPerMtok: 1.26, cachedInPerMtok: 0.234, costOutPerMtok: 3.96, thinking: 'toggle' },
  { id: 'zai-org/GLM-5.3-Flash', displayName: 'GLM 5.3 Flash', contextWindow: 1_048_575, costInPerMtok: 0.15, cachedInPerMtok: 0.03, costOutPerMtok: 0.5, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'zai-org/GLM-5.2', displayName: 'GLM 5.2', contextWindow: 1_048_575, costInPerMtok: 1.4, cachedInPerMtok: 0.26, costOutPerMtok: 4.4, thinking: 'toggle' },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash', displayName: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, costInPerMtok: 0.3, cachedInPerMtok: 0.006, costOutPerMtok: 1.2, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'Qwen/Qwen4-Max', displayName: 'Qwen4 Max', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_000_000, costInPerMtok: 1.5, cachedInPerMtok: 0.075, costOutPerMtok: 4.5, thinking: 'none', images: true },
  { id: 'Qwen/Qwen3.8-Flash', displayName: 'Qwen3.8 Flash', contextWindow: 1_000_000, costInPerMtok: 0.15, costOutPerMtok: 0.47, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'Qwen/Qwen3.7-Max', displayName: 'Qwen3.7 Max', costInPerMtok: 2.5, cachedInPerMtok: 0.5, costOutPerMtok: 7.5, thinking: 'none', observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'Qwen/Qwen3.7-Plus', displayName: 'Qwen3.7 Plus', contextWindow: 1_000_000, costInPerMtok: 0.32, costOutPerMtok: 1.28, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'Qwen/Qwen3.6-Plus', displayName: 'Qwen3.6 Plus', contextWindow: 1_000_000, costInPerMtok: 0.5, costOutPerMtok: 3, thinking: 'toggle', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'meta-models/Muse-Spark-Open-816B-A42B', displayName: 'Muse Spark Open 816B', contextWindow: 1_048_576, costInPerMtok: 1.25, cachedInPerMtok: 0.15, costOutPerMtok: 4.25, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'meta-models/Muse-Glimmer-30B', displayName: 'Muse Glimmer 30B', contextWindow: 131_072, costInPerMtok: 0.35, cachedInPerMtok: 0.04, costOutPerMtok: 1.5, thinking: 'none', images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'thinkingmachines/Inkling-2-Small', displayName: 'Inkling 2 Small', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_576, costInPerMtok: 0.3, cachedInPerMtok: 0.03, costOutPerMtok: 1, thinking: 'none', images: true },
  { id: 'stepfun-ai/Step-5', displayName: 'Step 5', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_576, costInPerMtok: 1, cachedInPerMtok: 0.1, costOutPerMtok: 2.7, thinking: 'none', images: true },
  { id: 'tencent/Hy4', displayName: 'Hy4', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_576, costInPerMtok: 0.834, cachedInPerMtok: 0.042, costOutPerMtok: 2.501, thinking: 'none', images: true },
  { id: 'elorian-labs/glimpse-1.0', displayName: 'Glimpse 1.0', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 262_144, costInPerMtok: 0.6, cachedInPerMtok: 0.06, costOutPerMtok: 3, thinking: 'none' },
  { id: 'nvidia/NVIDIA-Nemotron-3.5-Super-VL', displayName: 'Nemotron 3.5 Super VL', contextWindow: 262_144, costInPerMtok: 0.15, cachedInPerMtok: 0.02, costOutPerMtok: 0.5, thinking: 'none', images: true },
  { id: 'Prism-ML/Ternary-Bonsai-27B', displayName: 'Ternary Bonsai 27B (free)', contextWindow: 262_144, costInPerMtok: 0, costOutPerMtok: 0, thinking: 'none', free: true, images: true, observedAt: '2026-12-09', source: 'https://www.together.ai/pricing' },
  { id: 'MiniMaxAI/MiniMax-M3.1-Flash', displayName: 'MiniMax M3.1 Flash', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_048_576, costInPerMtok: 0.15, cachedInPerMtok: 0.015, costOutPerMtok: 0.6, thinking: 'toggle', images: true },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017', displayName: 'DeepSeek V4.1 Flash 1017', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_000_000, costInPerMtok: 0.3, cachedInPerMtok: 0.006, costOutPerMtok: 1.2, thinking: 'none', images: true },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-fast', displayName: 'DeepSeek V4.1 Flash 1017 Fast', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 1_000_000, costInPerMtok: 0.6, cachedInPerMtok: 0.012, costOutPerMtok: 2.4, thinking: 'none' },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash-1017-spot', displayName: 'DeepSeek V4.1 Flash 1017 Spot', observedAt: '2026-12-12', source: 'https://docs.together.ai/changelog', contextWindow: 1_000_000, costInPerMtok: 0.2, cachedInPerMtok: 0.004, costOutPerMtok: 0.8, thinking: 'none' },
  { id: 'ricursive-ai/Ripple-65B-Preview', displayName: 'Ripple 65B Preview', observedAt: '2026-12-12', source: 'https://docs.together.ai/changelog', contextWindow: 131_072, costInPerMtok: 0.2, cachedInPerMtok: 0.02, costOutPerMtok: 0.6, thinking: 'none' },
  { id: 'Qwen/Qwen3.5-9B', displayName: 'Qwen3.5 9B', observedAt: '2026-12-09', source: 'https://docs.together.ai/docs/serverless/models', contextWindow: 262_144, costInPerMtok: 0.17, costOutPerMtok: 0.25, thinking: 'toggle', images: true },
]

const ANNOTATION_RE = /\[(?:[0-9]+m|served)\]/gi

export function isTogetherModelId(model: string): boolean {
  return model.trim().toLowerCase().startsWith(TOGETHER_MODEL_PREFIX)
}

export function togetherWireId(model: string): string {
  const trimmed = model.trim().replace(ANNOTATION_RE, '')
  return trimmed.toLowerCase().startsWith(TOGETHER_MODEL_PREFIX) ? trimmed.slice(TOGETHER_MODEL_PREFIX.length) : trimmed
}

export function togetherQualifiedId(wireId: string): string {
  return `${TOGETHER_MODEL_PREFIX}${wireId.trim()}`
}

export function togetherDisplayPin(id: string): TogetherDisplayPin | undefined {
  const wire = togetherWireId(id).toLowerCase()
  return TOGETHER_DISPLAY_PINS.find(pin => pin.id.toLowerCase() === wire)
}

export function togetherThinkingDial(id: string): TogetherThinkingDial {
  return togetherDisplayPin(id)?.thinking ?? 'none'
}
