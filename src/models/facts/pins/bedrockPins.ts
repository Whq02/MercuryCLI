export const BEDROCK_OBSERVED_AT = '2026-12-02'
const BEDROCK_MODEL_PREFIX = 'bedrock/'
const ANNOTATIONS = /\[(?:[0-9]+m|served)\]/gi

interface BedrockDisplayPin {
  id: string
  displayName: string
  contextWindow: number
  outputMax: number
  outputFloor: number
  outputDefault: number
  costInPerMtok: number
  costOutPerMtok: number
  cachedInPerMtok: number
  cacheWritePerMtok: number
  efforts: readonly string[]
  defaultEffort: string
  images: boolean
}

const ergo = { contextWindow: 1_048_568, outputMax: 131_072, outputFloor: 8_192, outputDefault: 32_000, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium', images: false } as const
export const BEDROCK_DISPLAY_PINS: readonly BedrockDisplayPin[] = [
  { ...ergo, id: 'global.amazon.ergo-1.0', displayName: 'Amazon Ergo-1.0 (global)', costInPerMtok: 1, costOutPerMtok: 3, cachedInPerMtok: 0.03, cacheWritePerMtok: 1.25 },
  { ...ergo, id: 'us.amazon.ergo-1.0', displayName: 'Amazon Ergo-1.0 (US)', costInPerMtok: 1.1, costOutPerMtok: 3.3, cachedInPerMtok: 0.033, cacheWritePerMtok: 1.375 },
]

export const BEDROCK_QUALIFIED_IDS: readonly string[] = BEDROCK_DISPLAY_PINS.map(pin => `${BEDROCK_MODEL_PREFIX}${pin.id}`)

export function isBedrockModelId(model: string): boolean {
  return BEDROCK_QUALIFIED_IDS.includes(model.trim().replace(ANNOTATIONS, '').toLowerCase())
}

function bedrockWireId(model: string): string {
  const trimmed = model.trim().replace(ANNOTATIONS, '')
  return trimmed.toLowerCase().startsWith(BEDROCK_MODEL_PREFIX) ? trimmed.slice(BEDROCK_MODEL_PREFIX.length) : trimmed
}

export function bedrockQualifiedId(id: string): string {
  return `${BEDROCK_MODEL_PREFIX}${bedrockWireId(id)}`
}

export function bedrockDisplayPin(id: string): BedrockDisplayPin | undefined {
  const wire = bedrockWireId(id).toLowerCase()
  return BEDROCK_DISPLAY_PINS.find(pin => pin.id === wire)
}

export function bedrockEffortVocabulary(id: string): readonly string[] {
  return bedrockDisplayPin(id)?.efforts ?? []
}
