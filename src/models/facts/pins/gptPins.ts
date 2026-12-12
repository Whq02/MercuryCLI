

export const GPT_SERVED_WINDOW_SUFFIX = '[served]'
const TRAILING_SERVED_RE = /\[served\]$/i
const ANY_SERVED_RE = /\[served\]/gi

export function hasGptServedWindowSuffix(id: string): boolean {
  return TRAILING_SERVED_RE.test(id.trim())
}

export function withGptServedWindowSuffix(id: string): string {
  if (TRAILING_SERVED_RE.test(id.trim())) return id
  return `${id}${GPT_SERVED_WINDOW_SUFFIX}`
}

export function stripGptServedWindowSuffix(id: string): string {
  return id.replace(ANY_SERVED_RE, '')
}


export interface GptModelIdentity {
  family: 'gpt'
  major: number
  minor: number
  variant: string
  canonicalId: string
  unparsed?: false
}

const OTHER_ENDPOINT_FAMILIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^gpt-image-/, 'image generation'],
  [/^text-embedding-/, 'embeddings'],
  [/^gpt-(?:realtime|live)-/, 'realtime voice'],
  [/^gpt-audio-/, 'audio'],
  [/^gpt-transcribe(?:-|$)/, 'transcription'],
  [/^omni-moderation(?:-|$)/, 'moderation'],
]

export function gptOtherEndpointOf(id: string): string | undefined {
  const lowered = id.trim().toLowerCase()
  return OTHER_ENDPOINT_FAMILIES.find(([family]) => family.test(lowered))?.[1]
}

export function parseGptModelId(id: string): GptModelIdentity | undefined {
  const trimmed = stripGptServedWindowSuffix(id).trim().toLowerCase()
  const match = /^gpt-(\d+)(?:\.(\d+))?(?:-([a-z0-9][a-z0-9-]*))?$/.exec(trimmed)
  if (!match) return undefined
  const major = Number(match[1])
  const minor = match[2] !== undefined ? Number(match[2]) : 0
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return undefined
  return {
    family: 'gpt',
    major,
    minor,
    variant: match[3] ?? '',
    canonicalId: trimmed,
  }
}



export const WIRE_EFFORT_RANK: Record<string, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
}

export function isRankedWireEffort(word: string): boolean {
  return WIRE_EFFORT_RANK[word] !== undefined
}

export function nearestSupportedWireEffort(
  requested: string,
  supported: readonly string[],
): string | undefined {
  const want = WIRE_EFFORT_RANK[requested]
  if (want === undefined) return undefined
  const ranked = supported
    .filter(level => WIRE_EFFORT_RANK[level] !== undefined)
    .sort((a, b) => WIRE_EFFORT_RANK[a]! - WIRE_EFFORT_RANK[b]!)
  if (ranked.length === 0) return undefined
  let best: string | undefined
  for (const level of ranked) {
    if (WIRE_EFFORT_RANK[level]! <= want) best = level
  }
  return best ?? ranked[0]
}

const CONVENTION_WIRE_EFFORT = 'high'

export function wireEffortForListDefault(
  listDefault: string | undefined,
  supported: readonly string[],
  wordsFromRow = false,
): string | undefined {
  if (listDefault !== undefined && isRankedWireEffort(listDefault)) return listDefault
  if (wordsFromRow) return undefined
  return nearestSupportedWireEffort(CONVENTION_WIRE_EFFORT, supported)
}


export interface GptDisplayPin {
  id: string
  displayName: string
  released?: string
  observedAt: string
  source?: string
  priceSource?: string
  fastMultiplier?: number
  promptCache?: { instructions: 'after-input'; key: 'accounting'; source: string }
  defaultEffortSource?: string
  variantKind?: 'specialised' | 'premium'
  status?: 'deprecated'
  statusSource?: string
  contextWindow?: number
  maxInputTokens?: number
  outputMax?: number
  supportedReasoningEfforts?: readonly string[]
  defaultReasoningEffort?: string
  inputModalities?: readonly string[]
  costInPerMtok?: number
  costOutPerMtok?: number
  cachedInPerMtok?: number
  cacheWritePerMtok?: number
  knowledgeCutoff?: string
  availabilityNote?: string
  longContext?: { aboveInputTokens: number; inputMultiplier: number; outputMultiplier: number }
  announced?: { effectiveOn: string } & Pick<GptDisplayPin, 'costInPerMtok' | 'costOutPerMtok' | 'cachedInPerMtok' | 'cacheWritePerMtok'>
}

export function gptPriceTierFor(
  pin: GptDisplayPin,
  promptTokens: number | undefined,
  today: string = new Date().toISOString().slice(0, 10),
): Pick<GptDisplayPin, 'costInPerMtok' | 'costOutPerMtok' | 'cachedInPerMtok' | 'cacheWritePerMtok'> {
  const price = pin.announced !== undefined && today >= pin.announced.effectiveOn ? pin.announced : pin
  const base = {
    ...(price.costInPerMtok !== undefined ? { costInPerMtok: price.costInPerMtok } : {}),
    ...(price.costOutPerMtok !== undefined ? { costOutPerMtok: price.costOutPerMtok } : {}),
    ...(price.cachedInPerMtok !== undefined ? { cachedInPerMtok: price.cachedInPerMtok } : {}),
    ...(price.cacheWritePerMtok !== undefined ? { cacheWritePerMtok: price.cacheWritePerMtok } : {}),
  }
  const rule = pin.longContext
  if (rule === undefined || promptTokens === undefined || !(promptTokens > rule.aboveInputTokens)) return base
  return {
    ...(base.costInPerMtok !== undefined ? { costInPerMtok: base.costInPerMtok * rule.inputMultiplier } : {}),
    ...(base.costOutPerMtok !== undefined ? { costOutPerMtok: base.costOutPerMtok * rule.outputMultiplier } : {}),
    ...(base.cachedInPerMtok !== undefined ? { cachedInPerMtok: base.cachedInPerMtok * rule.inputMultiplier } : {}),
    ...(base.cacheWritePerMtok !== undefined ? { cacheWritePerMtok: base.cacheWritePerMtok * rule.inputMultiplier } : {}),
  }
}

export const GPT_DISPLAY_PINS: readonly GptDisplayPin[] = [
  { id: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra', released: '2026-12-11', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-6.3-astra', priceSource: 'https://developers.openai.com/api/docs/pricing', fastMultiplier: 2, promptCache: { instructions: 'after-input', key: 'accounting', source: 'https://developers.openai.com/api/docs/guides/prompt-caching' }, contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 8, costOutPerMtok: 40, cachedInPerMtok: 0.4, cacheWritePerMtok: 10, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], inputModalities: ['text', 'image', 'audio'], knowledgeCutoff: '2026-05-18', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', observedAt: '2026-11-17', source: 'https://developers.openai.com/api/docs/models/gpt-6.2-sol', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 2, costOutPerMtok: 10, cachedInPerMtok: 0.1, cacheWritePerMtok: 2.5, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'], knowledgeCutoff: '2026-06-01', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', released: '2026-11-17', observedAt: '2026-11-17', source: 'https://developers.openai.com/api/docs/models/gpt-6.2-astra', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 8, costOutPerMtok: 40, cachedInPerMtok: 0.4, cacheWritePerMtok: 10, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'], knowledgeCutoff: '2026-05-18', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  {
    id: 'gpt-6-astra',
    displayName: 'GPT-6 Astra',
    released: '2026-09-03',
    observedAt: '2026-11-17',
    source: 'https://developers.openai.com/api/docs/models/gpt-6-astra',
    contextWindow: 1_050_000,
    maxInputTokens: 922_000,
    outputMax: 128_000,
    costInPerMtok: 10,
    costOutPerMtok: 50,
    cachedInPerMtok: 1,
    cacheWritePerMtok: 12.5,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
    defaultEffortSource: 'https://developers.openai.com/api/reference/resources/responses/methods/create',
    knowledgeCutoff: '2026-04-30',
    longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 },
  },
  { id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', observedAt: '2026-11-17', source: 'https://developers.openai.com/api/docs/models/gpt-6.1-sol', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 2, costOutPerMtok: 10, cachedInPerMtok: 0.1, cacheWritePerMtok: 2.5, supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'], knowledgeCutoff: '2026-04-30', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', observedAt: '2026-11-17', source: 'https://developers.openai.com/api/docs/models/gpt-6.1-terra', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 1, costOutPerMtok: 5, cachedInPerMtok: 0.05, cacheWritePerMtok: 1.25, supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'], knowledgeCutoff: '2026-06-01', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6-sol', displayName: 'GPT-6 Sol', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-6-sol.md', knowledgeCutoff: '2026-04-20', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 2, costOutPerMtok: 10, cachedInPerMtok: 0.2, cacheWritePerMtok: 2.5, supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6-luna', displayName: 'GPT-6 Luna', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-6-luna.md', knowledgeCutoff: '2026-05-18', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 0.1, costOutPerMtok: 0.5, cachedInPerMtok: 0.01, cacheWritePerMtok: 0.125, supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], defaultReasoningEffort: 'medium', longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-6-cyber', displayName: 'GPT-6 Cyber', observedAt: '2026-12-09', source: 'https://developers.openai.com/api/docs/models/gpt-6-cyber.md', variantKind: 'specialised', contextWindow: 1_050_000, maxInputTokens: 922_000, outputMax: 128_000, costInPerMtok: 20, costOutPerMtok: 100, cachedInPerMtok: 2, cacheWritePerMtok: 25, longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  {
    id: 'gpt-5.6-sol',
    displayName: 'GPT-5.6 Sol',
    observedAt: '2026-11-18',
    source: 'https://developers.openai.com/api/docs/models/gpt-5.6-sol',
    priceSource: 'https://developers.openai.com/api/docs/pricing',
    contextWindow: 1_050_000,
    maxInputTokens: 922_000,
    outputMax: 128_000,
    costInPerMtok: 4,
    costOutPerMtok: 20,
    cachedInPerMtok: 0.4,
    cacheWritePerMtok: 5,
    announced: { effectiveOn: '2026-12-01', costInPerMtok: 5, costOutPerMtok: 30, cacheWritePerMtok: 6.25 },
    supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
    knowledgeCutoff: '2026-02-16',
    longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 },
  },
  {
    id: 'gpt-5.6-terra',
    displayName: 'GPT-5.6 Terra',
    observedAt: '2026-12-12',
    source: 'https://developers.openai.com/api/docs/models/gpt-5.6-terra',
    priceSource: 'https://developers.openai.com/api/docs/pricing',
    knowledgeCutoff: '2026-02-16',
    contextWindow: 1_050_000,
    maxInputTokens: 922_000,
    outputMax: 128_000,
    costInPerMtok: 2,
    costOutPerMtok: 12,
    cachedInPerMtok: 0.2,
    cacheWritePerMtok: 2.5,
    supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
    longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 },
  },
  {
    id: 'gpt-5.6-luna',
    displayName: 'GPT-5.6 Luna',
    observedAt: '2026-11-18',
    source: 'https://developers.openai.com/api/docs/models/gpt-5.6-luna',
    priceSource: 'https://developers.openai.com/api/docs/pricing',
    contextWindow: 1_050_000,
    maxInputTokens: 922_000,
    outputMax: 128_000,
    costInPerMtok: 0.2,
    costOutPerMtok: 1.2,
    cachedInPerMtok: 0.02,
    cacheWritePerMtok: 0.25,
    supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
    knowledgeCutoff: '2026-02-16',
    longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 },
  },
  { id: 'gpt-5.6-cyber', displayName: 'GPT-5.6 Cyber', observedAt: '2026-11-18', source: 'https://developers.openai.com/api/docs/models/gpt-5.6-cyber.md', priceSource: 'https://developers.openai.com/api/docs/pricing', variantKind: 'specialised', contextWindow: 400_000, maxInputTokens: 272_000, outputMax: 128_000, costInPerMtok: 12.5, costOutPerMtok: 75, cachedInPerMtok: 1.25, cacheWritePerMtok: 15.625 },
  { id: 'gpt-5.5', displayName: 'GPT-5.5', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.5.md', knowledgeCutoff: '2025-12-01', contextWindow: 1_050_000, outputMax: 128_000, costInPerMtok: 5, costOutPerMtok: 30, cachedInPerMtok: 0.5, longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-5.5-pro', displayName: 'GPT-5.5 Pro', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.5-pro.md', priceSource: 'https://developers.openai.com/api/docs/pricing', variantKind: 'premium', knowledgeCutoff: '2025-12-01', contextWindow: 1_050_000, outputMax: 128_000, costInPerMtok: 30, costOutPerMtok: 180, longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-5.5-cyber-preview', displayName: 'GPT-5.5 Cyber', observedAt: '2026-11-18', source: 'https://developers.openai.com/api/docs/pricing', variantKind: 'specialised', status: 'deprecated', statusSource: 'https://developers.openai.com/api/docs/deprecations', costInPerMtok: 12.5, costOutPerMtok: 75, cachedInPerMtok: 1.25 },
  { id: 'gpt-5.4', displayName: 'GPT-5.4', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.4.md', knowledgeCutoff: '2025-08-31', contextWindow: 1_050_000, outputMax: 128_000, costInPerMtok: 2.5, costOutPerMtok: 15, cachedInPerMtok: 0.25, longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.4-pro.md', variantKind: 'premium', knowledgeCutoff: '2025-08-31', contextWindow: 1_050_000, outputMax: 128_000, costInPerMtok: 30, costOutPerMtok: 180, longContext: { aboveInputTokens: 272_000, inputMultiplier: 2, outputMultiplier: 1.5 } },
  { id: 'gpt-5.4-mini', displayName: 'GPT-5.4 Mini', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini.md', knowledgeCutoff: '2025-08-31', contextWindow: 400_000, maxInputTokens: 272_000, outputMax: 128_000, costInPerMtok: 0.75, costOutPerMtok: 4.5, cachedInPerMtok: 0.075 },
  { id: 'gpt-5.4-nano', displayName: 'GPT-5.4 nano', observedAt: '2026-12-12', source: 'https://developers.openai.com/api/docs/models/gpt-5.4-nano.md', status: 'deprecated', knowledgeCutoff: '2025-08-31', contextWindow: 400_000, maxInputTokens: 272_000, outputMax: 128_000, costInPerMtok: 0.2, costOutPerMtok: 1.25, cachedInPerMtok: 0.02 },
  { id: 'gpt-5.2', displayName: 'GPT-5.2', observedAt: '2026-12-09', source: 'https://developers.openai.com/api/docs/models/gpt-5.2.md', contextWindow: 400_000, outputMax: 128_000, costInPerMtok: 1.75, costOutPerMtok: 14, cachedInPerMtok: 0.175, supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh'], defaultReasoningEffort: 'none', inputModalities: ['text', 'image'], knowledgeCutoff: '2025-08-31' },
  { id: 'gpt-5.2-pro', displayName: 'GPT-5.2 Pro', observedAt: '2026-12-09', source: 'https://developers.openai.com/api/docs/models/gpt-5.2-pro.md', variantKind: 'premium', contextWindow: 400_000, outputMax: 128_000, costInPerMtok: 21, costOutPerMtok: 168, supportedReasoningEfforts: ['medium', 'high', 'xhigh'], inputModalities: ['text', 'image'], knowledgeCutoff: '2025-08-31' },
]

export function gptDisplayPin(id: string): GptDisplayPin | undefined {
  const lower = stripGptServedWindowSuffix(id).trim().toLowerCase()
  return GPT_DISPLAY_PINS.find(p => p.id === lower)
}

export function gptDisplayName(id: string): string | undefined {
  const pin = gptDisplayPin(id)
  if (pin) return pin.displayName
  const identity = parseGptModelId(id)
  if (!identity) return undefined
  const variant = identity.variant
    ? ` ${identity.variant.charAt(0).toUpperCase()}${identity.variant.slice(1)}`
    : ''
  return `GPT-${identity.major}${identity.minor ? `.${identity.minor}` : ''}${variant}`
}
