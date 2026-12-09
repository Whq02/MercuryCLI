
const GLM_MODEL_EFFORTS: Readonly<Record<string, ReadonlySet<string>>> = {
  'glm-5.4': new Set(['low', 'high', 'max']),
  'glm-5.2': new Set(['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none']),
  'glm-5.3': new Set(['low', 'high', 'max']),
  'glm-5.3-flash': new Set(['low', 'high', 'max']),
  'glm-5.3-flashx': new Set(['low', 'high', 'max']),
}

export const GLM_EFFORTS: ReadonlySet<string> = new Set(
  Object.values(GLM_MODEL_EFFORTS).flatMap(s => [...s]),
)

export function glmEffortsFor(model: string): ReadonlySet<string> | undefined {
  return GLM_MODEL_EFFORTS[model.trim().toLowerCase()]
}

export function isGlmModelId(model: string): boolean {
  const m = model.trim().toLowerCase()
  return m === 'glm' || m.startsWith('glm-')
}

const GLM_VISION_ID = /^glm-\d+(?:\.\d+)?v(?:-|\[|$)/

export function glmTakesImages(model: string): boolean {
  return glmDisplayPin(model)?.images === true || GLM_VISION_ID.test(model.trim().toLowerCase())
}

export function glmAcceptsEffort(model: string, effort: string): boolean {
  return glmEffortsFor(model)?.has(effort) === true
}

const GLM_THINKING_LOCKED: ReadonlySet<string> = new Set(['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx'])

export function glmThinkingLocked(model: string): boolean {
  return GLM_THINKING_LOCKED.has(model.trim().toLowerCase())
}

interface GlmDisplayPin {
  id: string
  displayName: string
  observedAt: string
  source?: string
  images?: boolean
  contextWindow?: number
  outputMax?: number
}

export const GLM_DISPLAY_PINS: readonly GlmDisplayPin[] = [
  { id: 'glm-5.4', displayName: 'GLM-5.4', observedAt: '2026-12-09', source: 'https://docs.z.ai/guides/llm/glm-5.4', contextWindow: 1_000_000, outputMax: 131_072, images: true },
  { id: 'glm-5.3', displayName: 'GLM-5.3', observedAt: '2026-10-05', contextWindow: 1_000_000, outputMax: 131_072 },
  { id: 'glm-5.3-flash', displayName: 'GLM-5.3-Flash', observedAt: '2026-10-25', source: 'https://docs.z.ai/api-reference/llm/chat-completion', contextWindow: 1_000_000, outputMax: 131_072, images: true },
  { id: 'glm-5.3-flashx', displayName: 'GLM-5.3-FlashX', observedAt: '2026-10-25', source: 'https://docs.z.ai/api-reference/llm/chat-completion', contextWindow: 1_000_000, outputMax: 131_072, images: true },
  { id: 'glm-5.3-flashx-legal', displayName: 'GLM-5.3-FlashX-Legal', observedAt: '2026-10-25', source: 'https://docs.z.ai/guides/overview/pricing' },
  { id: 'glm-4.6v', displayName: 'GLM-4.6V', observedAt: '2026-10-25', source: 'https://docs.z.ai/guides/overview/pricing', images: true },
  { id: 'glm-4.6v-flashx', displayName: 'GLM-4.6V-FlashX', observedAt: '2026-10-25', source: 'https://docs.z.ai/guides/overview/pricing', images: true },
  { id: 'glm-4.6v-flash', displayName: 'GLM-4.6V-Flash', observedAt: '2026-10-25', source: 'https://docs.z.ai/guides/overview/pricing', images: true },
  { id: 'glm-4.5v', displayName: 'GLM-4.5V', observedAt: '2026-10-25', source: 'https://docs.z.ai/guides/overview/pricing', images: true },
  { id: 'glm-5.2', displayName: 'GLM-5.2', observedAt: '2026-10-05', contextWindow: 1_000_000, outputMax: 131_072 },
  { id: 'glm-5.1', displayName: 'GLM-5.1', observedAt: '2026-10-05', contextWindow: 200_000, outputMax: 131_072 },
  { id: 'glm-5', displayName: 'GLM-5', observedAt: '2026-10-05', contextWindow: 200_000, outputMax: 131_072 },
  { id: 'glm-5-turbo', displayName: 'GLM-5-Turbo', observedAt: '2026-11-20', source: 'https://docs.z.ai/guides/llm/glm-5-turbo', contextWindow: 200_000, outputMax: 131_072 },
  { id: 'glm-4.7', displayName: 'GLM-4.7', observedAt: '2026-10-05', contextWindow: 200_000, outputMax: 131_072 },
  { id: 'glm-4.7-flashx', displayName: 'GLM-4.7-FlashX', observedAt: '2026-10-05', contextWindow: 200_000 },
  { id: 'glm-4.7-flash', displayName: 'GLM-4.7-Flash', observedAt: '2026-10-05', contextWindow: 200_000 },
  { id: 'glm-4.6', displayName: 'GLM-4.6', observedAt: '2026-10-05', contextWindow: 200_000, outputMax: 131_072 },
  { id: 'glm-4.5', displayName: 'GLM-4.5', observedAt: '2026-10-05', contextWindow: 128_000 },
  { id: 'glm-4.5-x', displayName: 'GLM-4.5-X', observedAt: '2026-10-05', contextWindow: 128_000 },
  { id: 'glm-4.5-air', displayName: 'GLM-4.5-Air', observedAt: '2026-10-05', contextWindow: 128_000 },
  { id: 'glm-4.5-airx', displayName: 'GLM-4.5-AirX', observedAt: '2026-10-05', contextWindow: 128_000 },
  { id: 'glm-4.5-flash', displayName: 'GLM-4.5-Flash', observedAt: '2026-10-05', contextWindow: 200_000 },
  { id: 'glm-4-32b-0414-128k', displayName: 'GLM-4-32B-0414-128K', observedAt: '2026-10-05', contextWindow: 128_000 },
]

export const GLM_STATIC_FLOOR_IDS: readonly string[] = ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-5.2']

export function glmDisplayPin(id: string): GlmDisplayPin | undefined {
  const lower = id.trim().toLowerCase()
  return GLM_DISPLAY_PINS.find(pin => pin.id === lower)
}

export function glmDisplayName(id: string): string {
  const pin = glmDisplayPin(id)
  if (pin) return pin.displayName
  return id
    .trim()
    .toLowerCase()
    .split('-')
    .map((part, index) => (index === 0 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('-')
}


export const GLM_PRICING_PAGE = 'https://docs.z.ai/guides/overview/pricing'

interface GlmPricePin {
  id: string
  observedAt: string
  source: string
  costInPerMtok: number
  costOutPerMtok: number
  cachedInPerMtok?: number
}

export const GLM_PRICE_PINS: readonly GlmPricePin[] = [
  { id: 'glm-5.4', observedAt: '2026-12-08', source: GLM_PRICING_PAGE, costInPerMtok: 1.4, costOutPerMtok: 4.4, cachedInPerMtok: 0.26 },
  { id: 'glm-5.3', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 1.4, costOutPerMtok: 4.4, cachedInPerMtok: 0.26 },
  { id: 'glm-5.3-flash', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.15, costOutPerMtok: 0.5, cachedInPerMtok: 0.03 },
  { id: 'glm-5.3-flashx', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.37, costOutPerMtok: 1.25, cachedInPerMtok: 0.075 },
  { id: 'glm-5.3-flashx-legal', observedAt: '2026-10-25', source: GLM_PRICING_PAGE, costInPerMtok: 0.37, costOutPerMtok: 1.25, cachedInPerMtok: 0.075 },
  { id: 'glm-4.6v', observedAt: '2026-10-25', source: GLM_PRICING_PAGE, costInPerMtok: 0.3, costOutPerMtok: 0.9, cachedInPerMtok: 0.05 },
  { id: 'glm-4.6v-flashx', observedAt: '2026-10-25', source: GLM_PRICING_PAGE, costInPerMtok: 0.04, costOutPerMtok: 0.4, cachedInPerMtok: 0.004 },
  { id: 'glm-4.6v-flash', observedAt: '2026-10-25', source: GLM_PRICING_PAGE, costInPerMtok: 0, costOutPerMtok: 0, cachedInPerMtok: 0 },
  { id: 'glm-4.5v', observedAt: '2026-10-25', source: GLM_PRICING_PAGE, costInPerMtok: 0.6, costOutPerMtok: 1.8, cachedInPerMtok: 0.11 },
  { id: 'glm-5.2', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 1.4, costOutPerMtok: 4.4, cachedInPerMtok: 0.26 },
  { id: 'glm-5.1', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 1.4, costOutPerMtok: 4.4, cachedInPerMtok: 0.26 },
  { id: 'glm-5', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 1, costOutPerMtok: 3.2, cachedInPerMtok: 0.2 },
  { id: 'glm-4.7', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.6, costOutPerMtok: 2.2, cachedInPerMtok: 0.11 },
  { id: 'glm-4.7-flashx', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.07, costOutPerMtok: 0.4, cachedInPerMtok: 0.01 },
  { id: 'glm-4.7-flash', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0, costOutPerMtok: 0, cachedInPerMtok: 0 },
  { id: 'glm-4.6', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.6, costOutPerMtok: 2.2, cachedInPerMtok: 0.11 },
  { id: 'glm-4.5', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.6, costOutPerMtok: 2.2, cachedInPerMtok: 0.11 },
  { id: 'glm-4.5-x', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 2.2, costOutPerMtok: 8.9, cachedInPerMtok: 0.45 },
  { id: 'glm-4.5-air', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.2, costOutPerMtok: 1.1, cachedInPerMtok: 0.03 },
  { id: 'glm-4.5-airx', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 1.1, costOutPerMtok: 4.5, cachedInPerMtok: 0.22 },
  { id: 'glm-4.5-flash', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0, costOutPerMtok: 0, cachedInPerMtok: 0 },
  { id: 'glm-4-32b-0414-128k', observedAt: '2026-10-05', source: GLM_PRICING_PAGE, costInPerMtok: 0.1, costOutPerMtok: 0.1 },
]

export function glmPricePin(model: string): GlmPricePin | undefined {
  const lower = model.trim().toLowerCase()
  return GLM_PRICE_PINS.find(p => p.id === lower)
}
