import { QWEN_TEMPLATE_EFFORTS, QWEN_TEMPLATE_EFFORT_STEPS } from './qwenTemplate.js'
import { deriveLiveModelName } from '../liveModelName.js'

export const QWEN_OBSERVED_AT = '2026-10-18'

export type QwenThinkingDial = 'hybrid' | 'none'

interface QwenDisplayPin {
  id: string
  wireId?: string
  displayName: string
  observedAt?: string
  source?: string
  longPrompt?: readonly { aboveInputTokens: number; costInPerMtok: number; costOutPerMtok: number; cachedInPerMtok: number; cacheWritePerMtok: number }[]
  contextWindow?: number
  outputMax?: number
  maxInputTokens?: number
  thinkingLimits?: { maxInputTokens: number; outputMax: number }
  costInPerMtok?: number
  costOutPerMtok?: number
  cachedInPerMtok?: number
  cacheWritePerMtok?: number
  thinking: QwenThinkingDial
  preservesThinking: boolean
  efforts: readonly string[]
  effortSteps?: Readonly<Record<string, string>>
  defaultEffort?: string
  images: boolean
  codingPlan?: boolean
  codingPlanOnly?: boolean
}

export type QwenPinScope = 'pay-as-you-go' | 'coding-plan' | 'token-plan'

const flagship = { contextWindow: 1_000_000, outputMax: 131_072, thinking: 'hybrid' as const, preservesThinking: true, efforts: [] as readonly string[], images: true }

const QWEN_CODING_PLAN_ROUTER_ID = 'qwen-auto'

export const QWEN_DISPLAY_PINS: readonly QwenDisplayPin[] = [
  { ...flagship, id: 'qwen3.8-max', displayName: 'Qwen3.8 Max', efforts: QWEN_TEMPLATE_EFFORTS, costInPerMtok: 2, costOutPerMtok: 6, cachedInPerMtok: 0.25, cacheWritePerMtok: 2.5, codingPlan: true },
  { ...flagship, id: 'qwen4-max', displayName: 'Qwen4 Max', observedAt: '2026-12-12', maxInputTokens: 991_808, thinkingLimits: { maxInputTokens: 983_616, outputMax: 262_144 }, source: 'https://www.alibabacloud.com/help/en/model-studio/qwen4-max', efforts: ['low', 'high', 'xhigh'], effortSteps: { none: 'low', minimal: 'low', medium: 'high', max: 'xhigh' }, defaultEffort: 'high', costInPerMtok: 1.5, costOutPerMtok: 4.5, cachedInPerMtok: 0.075, cacheWritePerMtok: 1.875 },
  { id: 'qwen4-35b-a3b', displayName: 'Qwen4 35B A3B', observedAt: '2026-12-12', source: 'https://www.alibabacloud.com/help/en/model-studio/qwen4-35b-a3b', contextWindow: 1_000_000, thinking: 'hybrid', preservesThinking: true, efforts: [], images: true, costInPerMtok: 0.06, costOutPerMtok: 0.36, cachedInPerMtok: 0.003, cacheWritePerMtok: 0.075 },
  { ...flagship, id: 'qwen3.7-max', displayName: 'Qwen3.7 Max', images: false, costInPerMtok: 2.5, costOutPerMtok: 7.5, cachedInPerMtok: 0.25, cacheWritePerMtok: 3.125, codingPlan: true },
  { ...flagship, id: 'qwen3.7-plus', displayName: 'Qwen3.7 Plus', observedAt: '2026-10-25', source: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing', costInPerMtok: 0.4, costOutPerMtok: 1.6, cachedInPerMtok: 0.08, cacheWritePerMtok: 0.5, codingPlan: true, longPrompt: [{ aboveInputTokens: 256_000, costInPerMtok: 1.2, costOutPerMtok: 4.8, cachedInPerMtok: 0.24, cacheWritePerMtok: 1.5 }] },
  { ...flagship, id: 'qwen3.8-flash', displayName: 'Qwen3.8 Flash', efforts: QWEN_TEMPLATE_EFFORTS, costInPerMtok: 0.15, costOutPerMtok: 0.47, cachedInPerMtok: 0.016, cacheWritePerMtok: 0.2, codingPlan: true },
  { ...flagship, id: 'qwen3.8-omni-flash', displayName: 'Qwen3.8 Omni Flash', observedAt: '2026-12-12', source: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing#ea2cc071fdn3e', efforts: QWEN_TEMPLATE_EFFORTS, costInPerMtok: 0.15, costOutPerMtok: 0.47, cachedInPerMtok: 0.016, cacheWritePerMtok: 0.15 },
  { ...flagship, id: 'qwen3.7-flash', displayName: 'Qwen3.7 Flash', observedAt: '2026-10-25', source: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing', costInPerMtok: 0.03, costOutPerMtok: 0.13, cachedInPerMtok: 0.006, cacheWritePerMtok: 0.0375, longPrompt: [{ aboveInputTokens: 256_000, costInPerMtok: 0.2, costOutPerMtok: 0.8, cachedInPerMtok: 0.04, cacheWritePerMtok: 0.25 }, { aboveInputTokens: 32_000, costInPerMtok: 0.1, costOutPerMtok: 0.4, cachedInPerMtok: 0.02, cacheWritePerMtok: 0.125 }] },
  { ...flagship, id: 'qwen3.6-flash', displayName: 'Qwen3.6 Flash', observedAt: '2026-10-25', source: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing', outputMax: 65_536, preservesThinking: false, costInPerMtok: 0.25, costOutPerMtok: 1.5, cachedInPerMtok: 0.025, cacheWritePerMtok: 0.3125, codingPlan: true, longPrompt: [{ aboveInputTokens: 256_000, costInPerMtok: 1, costOutPerMtok: 4, cachedInPerMtok: 0.1, cacheWritePerMtok: 1.25 }] },
  { id: 'qwen3-coder-flash', displayName: 'Qwen3 Coder Flash', observedAt: '2026-10-25', source: 'https://www.alibabacloud.com/help/en/model-studio/text-generation-model', contextWindow: 1_000_000, outputMax: 65_536, costInPerMtok: 0.3, costOutPerMtok: 1.5, cachedInPerMtok: 0.06, cacheWritePerMtok: 0.375, thinking: 'hybrid', preservesThinking: false, efforts: [], images: false },
  { id: QWEN_CODING_PLAN_ROUTER_ID, wireId: 'auto', displayName: 'Auto (the plan picks the model)', thinking: 'hybrid', preservesThinking: false, efforts: [], images: false, codingPlan: true, codingPlanOnly: true },
]

export function qwenPinsFor(scope: QwenPinScope): readonly QwenDisplayPin[] {
  if (scope !== 'pay-as-you-go') return QWEN_DISPLAY_PINS.filter(pin => pin.codingPlan === true)
  return QWEN_DISPLAY_PINS.filter(pin => pin.codingPlanOnly !== true)
}

export function qwenPinWireId(id: string): string {
  const pin = qwenDisplayPin(id)
  return pin?.wireId ?? pin?.id ?? bareId(id)
}

function bareId(id: string): string {
  return id.trim().toLowerCase().replace(/\[(?:[0-9]+m|served)\]/gi, '')
}

export function isQwenModelId(model: string): boolean {
  const id = bareId(model)
  return id === 'qwen' || /^(?:qwen|qwq|qvq)(?:[0-9.]|-)/.test(id)
}

export function isQwenTextModelId(model: string): boolean {
  const id = bareId(model)
  return /^(?:qwen|qwq|qvq)(?:[0-9.]|-)/.test(id)
    && !/(?:-tts|-asr|embedding|rerank|-image|-video|realtime|livetranslate|-ocr|-audio-|-mt-|wan[0-9])/i.test(id)
}

export function qwenDisplayPin(id: string): QwenDisplayPin | undefined {
  const bare = bareId(id)
  return QWEN_DISPLAY_PINS.find(pin => pin.id === bare)
}

export function qwenPriceTierFor(pin: QwenDisplayPin, promptTokens: number | undefined): Pick<QwenDisplayPin, 'costInPerMtok' | 'costOutPerMtok' | 'cachedInPerMtok' | 'cacheWritePerMtok'> {
  return pin.longPrompt?.find(tier => promptTokens !== undefined && promptTokens > tier.aboveInputTokens) ?? pin
}
export function qwenDisplayName(id: string): string {
  return qwenDisplayPin(id)?.displayName ?? deriveLiveModelName(bareId(id))
}

const HYBRID_THINKING_RE = /^(?:qwen3(?:\.[0-9]+)?-(?:max|plus|flash|omni-flash)|qwen3(?:\.[0-9]+)?-[0-9]+b|qwen-(?:plus|flash))(?:-|$)/
const PRESERVES_THINKING_RE = /^(?:qwen3\.8-(?:max|flash|omni-flash)|qwen3\.7-(?:max|plus|flash)|qwen3\.6-plus)(?:-|$)/
const EFFORT_DIAL_RE = /^qwen3\.8-(?:max|flash|omni-flash|2\.4t-a95b|27b)(?:-|$)/
const QWEN4_RE = /^qwen4(?:\.[0-9]+)?-(?:max|plus|flash|omni-flash|[0-9]+b)(?:-|$)/

export function qwenThinkingDial(id: string): QwenThinkingDial {
  const pin = qwenDisplayPin(id)
  if (pin) return pin.thinking
  const bare = bareId(id)
  return HYBRID_THINKING_RE.test(bare) || QWEN4_RE.test(bare) ? 'hybrid' : 'none'
}

export function qwenPreservesThinking(id: string): boolean {
  const pin = qwenDisplayPin(id)
  if (pin) return pin.preservesThinking
  const bare = bareId(id)
  return PRESERVES_THINKING_RE.test(bare) || QWEN4_RE.test(bare)
}

export function qwenEffortVocabulary(id: string): readonly string[] {
  const pin = qwenDisplayPin(id)
  if (pin) return pin.efforts
  const bare = bareId(id)
  return EFFORT_DIAL_RE.test(bare) || QWEN4_RE.test(bare) ? QWEN_TEMPLATE_EFFORTS : []
}

export function qwenEffortSteps(id: string): Readonly<Record<string, string>> {
  return qwenDisplayPin(id)?.effortSteps ?? QWEN_TEMPLATE_EFFORT_STEPS
}

export function qwenDefaultEffort(id: string): string {
  return qwenDisplayPin(id)?.defaultEffort ?? 'xhigh'
}

export function qwenWireEffort(id: string, effort: string): string | undefined {
  const word = qwenEffortSteps(id)[effort] ?? effort
  return qwenEffortVocabulary(id).includes(word) ? word : undefined
}
