import { deriveLiveModelName } from '../liveModelName.js'

export function isXaiModelId(model: string): boolean {
  const id = model.trim().toLowerCase()
  return id === 'grok' || id.startsWith('grok-')
}
export const XAI_RETIRED_ALIASES: ReadonlyMap<string, string> = new Map()
export function xaiRetiredAliasTarget(id: string): string | undefined {
  return XAI_RETIRED_ALIASES.get(id.trim().toLowerCase())
}
export function xaiCurrentModelId(id: string): string {
  return xaiRetiredAliasTarget(id) ?? id
}

export interface XaiDisplayPin {
  id: string
  displayName: string
  observedAt: string
  source?: string
  contextWindow?: number
  outputMax?: number
  knowledgeCutoff?: string
  costInPerMtok?: number
  costOutPerMtok?: number
  cachedInPerMtok?: number
  longContextThreshold?: number
  longContext?: { costInPerMtok: number; costOutPerMtok: number; cachedInPerMtok: number }
  tools?: boolean
  structuredOutputs?: boolean
  temperature?: boolean
  reasoning?: boolean
  images?: boolean
  efforts?: readonly string[]
  defaultEffort?: string
}

const XAI_PRICING_PAGE = 'https://docs.grok.com/developers/pricing'
const facts = {
  tools: true, structuredOutputs: true,
  temperature: true, images: true, longContextThreshold: 200_000,
} as const
const read = { observedAt: '2026-12-09', source: XAI_PRICING_PAGE } as const

export const XAI_DISPLAY_PINS: readonly XaiDisplayPin[] = [
  { ...facts, ...read, id: 'grok-4.7', displayName: 'Grok 4.7', observedAt: '2026-12-12', source: 'https://docs.grok.com/developers/models', knowledgeCutoff: 'May 2026', contextWindow: 500_000,
    reasoning: true, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high',
    costInPerMtok: 2, cachedInPerMtok: 0.5, costOutPerMtok: 6,
    longContext: { costInPerMtok: 4, cachedInPerMtok: 1, costOutPerMtok: 12 } },
  { ...facts, ...read, id: 'grok-4.7-build-fast', displayName: 'Grok 4.7 Fast', contextWindow: 500_000,
    reasoning: true, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high',
    costInPerMtok: 4, cachedInPerMtok: 1, costOutPerMtok: 12,
    longContext: { costInPerMtok: 6, cachedInPerMtok: 1.5, costOutPerMtok: 18 } },
  { ...facts, ...read, id: 'grok-4.6', displayName: 'Grok 4.6', contextWindow: 500_000,
    reasoning: true, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high',
    costInPerMtok: 2, cachedInPerMtok: 0.5, costOutPerMtok: 6,
    longContext: { costInPerMtok: 4, cachedInPerMtok: 1, costOutPerMtok: 12 } },
  { ...facts, ...read, id: 'grok-4.5', displayName: 'Grok 4.5', contextWindow: 500_000,
    reasoning: true, efforts: ['low', 'medium', 'high'], defaultEffort: 'high',
    costInPerMtok: 2, cachedInPerMtok: 0.3, costOutPerMtok: 6,
    longContext: { costInPerMtok: 4, cachedInPerMtok: 0.6, costOutPerMtok: 12 } },
  { ...facts, ...read, id: 'grok-4.3', displayName: 'Grok 4.3', contextWindow: 1_000_000,
    reasoning: true, efforts: ['none', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'low',
    costInPerMtok: 1.25, cachedInPerMtok: 0.2, costOutPerMtok: 2.5,
    longContext: { costInPerMtok: 2.5, cachedInPerMtok: 0.4, costOutPerMtok: 5 } },
  { ...facts, ...read, id: 'grok-4.20-0309-reasoning', displayName: 'Grok 4.20', contextWindow: 1_000_000,
    reasoning: true, costInPerMtok: 1.25, cachedInPerMtok: 0.2, costOutPerMtok: 2.5,
    longContext: { costInPerMtok: 2.5, cachedInPerMtok: 0.4, costOutPerMtok: 5 } },
  { ...facts, ...read, id: 'grok-4.20-0309-non-reasoning', displayName: 'Grok 4.20 (Non-Reasoning)', contextWindow: 1_000_000,
    reasoning: false, efforts: [], costInPerMtok: 1.25, cachedInPerMtok: 0.2, costOutPerMtok: 2.5,
    longContext: { costInPerMtok: 2.5, cachedInPerMtok: 0.4, costOutPerMtok: 5 } },
]

export function xaiDisplayPin(id: string): XaiDisplayPin | undefined {
  return XAI_DISPLAY_PINS.find(pin => pin.id === xaiCurrentModelId(id.trim().toLowerCase()))
}
export function xaiDisplayName(id: string): string {
  return xaiDisplayPin(id)?.displayName ?? deriveLiveModelName(id)
}

export function isXaiChatModelId(id: string): boolean {
  return /^grok-/i.test(id) && !/(?:imagine|image|video|voice|audio|multi-agent)/i.test(id)
}
