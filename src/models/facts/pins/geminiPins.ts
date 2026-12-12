
interface GeminiPriceTier {
  costInPerMtok: number
  costOutPerMtok: number
  cachedInPerMtok?: number
}

const GEMINI_PRICING_PAGE = 'https://ai.google.dev/gemini-api/docs/pricing'

interface GeminiPricePin extends GeminiPriceTier {
  id: string
  observedAt: string
  source: string
  longPrompt?: GeminiPriceTier & { promptTokensAbove: number }
  announced?: GeminiPriceTier & { effectiveOn: string }
  routedTo?: { effectiveOn: string; id: string }
}

const LONG_PROMPT_THRESHOLD = 200_000
const GEMINI_DEPRECATIONS_PAGE = 'https://aistudio.google.com/docs/deprecations'

export const GEMINI_PRICE_PINS: readonly GeminiPricePin[] = [
  { id: 'gemini-4-neon', observedAt: '2026-11-20', source: GEMINI_PRICING_PAGE, costInPerMtok: 3, costOutPerMtok: 15, cachedInPerMtok: 0.15 },
  { id: 'gemini-4-hydrogen', observedAt: '2026-11-15', source: GEMINI_PRICING_PAGE, costInPerMtok: 1.5, costOutPerMtok: 7.5, cachedInPerMtok: 0.075 },
  {
    id: 'gemini-4-carbon',
    observedAt: '2026-11-11',
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 2,
    costOutPerMtok: 10,
    cachedInPerMtok: 0.1,
    announced: { effectiveOn: '2026-12-01', costInPerMtok: 4, costOutPerMtok: 20, cachedInPerMtok: 0.2 },
  },
  {
    id: 'gemini-4-argon',
    observedAt: '2026-12-12',
    routedTo: { effectiveOn: '2026-12-15', id: 'gemini-4-carbon' },
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 2,
    costOutPerMtok: 10,
    cachedInPerMtok: 0.1,
    announced: { effectiveOn: '2026-12-01', costInPerMtok: 4, costOutPerMtok: 20, cachedInPerMtok: 0.2 },
  },
  {
    id: 'gemini-3.8-flash',
    observedAt: '2026-10-31',
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 0.75,
    costOutPerMtok: 3.75,
    cachedInPerMtok: 0.075,
    announced: { effectiveOn: '2027-01-01', costInPerMtok: 1.5, costOutPerMtok: 7.5, cachedInPerMtok: 0.15 },
  },
  {
    id: 'gemini-3.7-flash',
    observedAt: '2026-12-12',
    routedTo: { effectiveOn: '2026-10-08', id: 'gemini-3.8-flash' },
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 0.75,
    costOutPerMtok: 3.75,
    cachedInPerMtok: 0.075,
    announced: { effectiveOn: '2027-01-01', costInPerMtok: 1.5, costOutPerMtok: 7.5, cachedInPerMtok: 0.15 },
  },
  {
    id: 'gemini-3.6-flash',
    observedAt: '2026-10-31',
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 0.75,
    costOutPerMtok: 3.75,
    cachedInPerMtok: 0.075,
    announced: { effectiveOn: '2027-01-01', costInPerMtok: 1.5, costOutPerMtok: 7.5, cachedInPerMtok: 0.15 },
  },
  { id: 'gemini-3.5-flash', observedAt: '2026-12-12', routedTo: { effectiveOn: '2026-10-08', id: 'gemini-3.6-flash' }, source: GEMINI_PRICING_PAGE, costInPerMtok: 1.5, costOutPerMtok: 9, cachedInPerMtok: 0.15 },
  { id: 'gemini-3.5-flash-lite', observedAt: '2026-10-31', source: GEMINI_PRICING_PAGE, costInPerMtok: 0.3, costOutPerMtok: 2.5, cachedInPerMtok: 0.03 },
  { id: 'gemini-3.1-flash-lite', observedAt: '2026-10-31', source: GEMINI_PRICING_PAGE, costInPerMtok: 0.25, costOutPerMtok: 1.5, cachedInPerMtok: 0.025 },
  {
    id: 'gemini-3.1-pro-preview',
    observedAt: '2026-10-31',
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 2,
    costOutPerMtok: 12,
    cachedInPerMtok: 0.2,
    longPrompt: { promptTokensAbove: LONG_PROMPT_THRESHOLD, costInPerMtok: 4, costOutPerMtok: 18, cachedInPerMtok: 0.4 },
  },
  { id: 'gemini-3-flash-preview', observedAt: '2026-10-31', source: GEMINI_PRICING_PAGE, costInPerMtok: 0.5, costOutPerMtok: 3, cachedInPerMtok: 0.05 },
  {
    id: 'gemini-2.5-pro',
    observedAt: '2026-10-31',
    source: GEMINI_PRICING_PAGE,
    costInPerMtok: 1.25,
    costOutPerMtok: 10,
    cachedInPerMtok: 0.125,
    longPrompt: { promptTokensAbove: LONG_PROMPT_THRESHOLD, costInPerMtok: 2.5, costOutPerMtok: 15, cachedInPerMtok: 0.25 },
    routedTo: { effectiveOn: '2026-12-01', id: 'gemini-3.8-flash' },
  },
  { id: 'gemini-2.5-flash', observedAt: '2026-10-31', source: GEMINI_PRICING_PAGE, costInPerMtok: 0.3, costOutPerMtok: 2.5, cachedInPerMtok: 0.03, routedTo: { effectiveOn: '2026-12-01', id: 'gemini-3.5-flash-lite' } },
  { id: 'gemini-2.5-flash-lite', observedAt: '2026-10-31', source: GEMINI_PRICING_PAGE, costInPerMtok: 0.1, costOutPerMtok: 0.4, cachedInPerMtok: 0.01 },
]

export function geminiPricePin(model: string): GeminiPricePin | undefined {
  const lower = model.trim().toLowerCase()
  return GEMINI_PRICE_PINS.find(p => p.id === lower)
}

function activeRoute(pin: GeminiPricePin | undefined, today: string) {
  const routed = pin?.routedTo
  return routed !== undefined && today >= routed.effectiveOn ? routed : undefined
}

export function geminiKeyRoute(model: string, at = Date.now()): { id: string; notice: string } | undefined {
  const routed = activeRoute(geminiPricePin(model), new Date(at).toISOString().slice(0, 10))
  if (!routed) return undefined
  return { id: routed.id, notice: `Google routes ${model.trim().toLowerCase()} to ${routed.id} since ${routed.effectiveOn} and bills that model's rates (${GEMINI_DEPRECATIONS_PAGE}); /model ${routed.id} names it directly.` }
}

const GEMINI_MODEL_GUIDES = 'https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides'

interface GeminiRequestPin {
  id: string
  released?: string
  observedAt: string
  source: string
  thinkingLevels?: readonly string[]
  segmentOutputTokens?: number
  responseMedia?: readonly string[]
}

const GEMINI_REQUEST_PINS: readonly GeminiRequestPin[] = [
  { id: 'gemini-4-neon', observedAt: '2026-11-20', source: `${GEMINI_MODEL_GUIDES}/gemini-4-neon`, thinkingLevels: ['low', 'medium', 'high', 'xhigh'], segmentOutputTokens: 65_536, responseMedia: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] },
  { id: 'gemini-4-hydrogen', observedAt: '2026-11-15', source: `${GEMINI_MODEL_GUIDES}/gemini-4-hydrogen`, thinkingLevels: ['low', 'medium', 'high', 'xhigh'], segmentOutputTokens: 65_536, responseMedia: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'] },
  { id: 'gemini-4-hydrogen-sonar', observedAt: '2026-12-02', source: 'https://github.com/router-for-me/CLIProxyAPI/issues/7669', thinkingLevels: ['low'], segmentOutputTokens: 65_536 },
  { id: 'gemini-4-carbon', released: '2026-11-10', observedAt: '2026-11-15', source: `${GEMINI_MODEL_GUIDES}/gemini-4-carbon`, thinkingLevels: ['low', 'medium', 'high'], segmentOutputTokens: 65_536 },
  { id: 'gemini-4-argon', observedAt: '2026-11-15', source: `${GEMINI_MODEL_GUIDES}/gemini-4-argon`, thinkingLevels: ['low', 'medium', 'high'], segmentOutputTokens: 65_536 },
  { id: 'tab_flash_lite_preview', observedAt: '2026-12-02', source: 'https://github.com/nimbalyst/nimbalyst', thinkingLevels: [] },
  { id: 'tab_jump_flash_lite_preview', observedAt: '2026-12-02', source: 'https://github.com/nimbalyst/nimbalyst', thinkingLevels: [] },
]

export const GEMINI_TIER_ROW = /-(low|medium|high|xhigh)$/
const GEMINI_VARIANT_TIER_ROW = /(?:-tiered)?-(low|medium|high|xhigh)$/

function bareGeminiRequestId(model: string): string {
  return model.trim().toLowerCase().replace(/^google\//, '').replace(/\[[^\]]*\]/g, '')
}

export function geminiRequestPin(model: string): GeminiRequestPin | undefined {
  const bare = bareGeminiRequestId(model)
  const exact = GEMINI_REQUEST_PINS.find(p => p.id === bare)
  if (exact) return exact
  const base = bare.replace(GEMINI_VARIANT_TIER_ROW, '')
  return GEMINI_REQUEST_PINS.find(p => p.id === base)
}

export function refineGeminiEffortVocabulary(model: string, raw: readonly string[]): readonly string[] {
  const bare = bareGeminiRequestId(model)
  const exact = GEMINI_REQUEST_PINS.find(p => p.id === bare)
  if (exact?.thinkingLevels === undefined) return raw
  if (exact.thinkingLevels.length === 0) return []
  return raw.filter(level => exact.thinkingLevels!.includes(level))
}

export function geminiPriceTierFor(
  pin: GeminiPricePin,
  promptTokens: number | undefined,
  today: string = new Date(Date.now()).toISOString().slice(0, 10),
): GeminiPriceTier {
  const route = activeRoute(pin, today)
  const routed = route && geminiPricePin(route.id)
  if (routed !== undefined) return geminiPriceTierFor(routed, promptTokens, today)
  const tierOf = (t: GeminiPriceTier): GeminiPriceTier => ({
    costInPerMtok: t.costInPerMtok,
    costOutPerMtok: t.costOutPerMtok,
    ...(t.cachedInPerMtok !== undefined ? { cachedInPerMtok: t.cachedInPerMtok } : {}),
  })
  if (pin.longPrompt !== undefined && promptTokens !== undefined && promptTokens > pin.longPrompt.promptTokensAbove) {
    return tierOf(pin.longPrompt)
  }
  if (pin.announced !== undefined && today >= pin.announced.effectiveOn) {
    return tierOf(pin.announced)
  }
  return tierOf(pin)
}
