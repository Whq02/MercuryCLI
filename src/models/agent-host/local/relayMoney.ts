import { EMPTY_USAGE, type NonNullableUsage } from '../../../engine/request-parts/emptyUsage.js'
import { MAX_SEARCH_USES } from '../../../tools/engines/web-search/nativeSearchRequest.js'
import { getModelMaxOutputTokens, resolveContextWindow } from '../../facts/capabilities.js'
import { declaredRouteOf, type CallModelRoute } from '../../roads/routeLaw.js'
import { calculateUSDCost, modelPricingBasis } from '../../usage/modelCost.js'

const ALLOWANCE_FLOOR_TOKENS = 4_096
const OPEN_GRACE_MS = 5_000
const OUTPUT_TOKENS_PER_SECOND_CEILING: Partial<Record<CallModelRoute, number>> = { cerebras: 6_000 }

export type DocumentHold = { readonly tokens: number; readonly bytes: number; readonly wholeWindow?: string }

export type CallQuote = {
  readonly inputTokens: number
  readonly document: DocumentHold | undefined
  readonly inputUsd: number
  readonly unreportedInputUsd: number
  readonly searchUsd: number
  readonly searches: number
  readonly outputUsdPerToken: number
  readonly askedTokens: number
  readonly floorTokens: number
  readonly tokensPerSecond: number | undefined
}

export type Hold = { readonly usd: number; readonly allowance: number; openedAt: number }

const usage = (fields: Partial<NonNullableUsage>): NonNullableUsage => ({ ...EMPTY_USAGE, ...fields })

function dearestInputUsd(model: string, tokens: number): number {
  return Math.max(
    calculateUSDCost(model, usage({ input_tokens: tokens })),
    calculateUSDCost(model, usage({ cache_creation_input_tokens: tokens })),
    calculateUSDCost(model, usage({ cache_creation_input_tokens: tokens, cache_creation: { ephemeral_1h_input_tokens: tokens, ephemeral_5m_input_tokens: 0 } })),
  )
}

export function mostInputTokens(model: string): number | undefined {
  const window = resolveContextWindow(model)
  if (window.source === 'fallback' && modelPricingBasis(model) !== 'unpriced') return undefined
  return Math.max(window.effectiveWindow, window.staticDefault ?? 0, window.catalogueMaximum ?? 0)
}

export function quoteCall(model: string, bodyBytes: number, document: DocumentHold | undefined, askedOutput: unknown, searching: boolean): CallQuote {
  const textBytes = Math.max(0, bodyBytes - (document?.bytes ?? 0))
  const weighed = document?.tokens ?? 0
  const whole = document?.wholeWindow !== undefined
  const estimated = whole ? Math.max(Math.ceil(textBytes / 3), weighed) : Math.ceil(textBytes / 3) + weighed
  const most = getModelMaxOutputTokens(model).upperLimit
  const asked = typeof askedOutput === 'number' && Number.isFinite(askedOutput) && askedOutput >= 1 ? Math.min(Math.floor(askedOutput), most) : most
  const prompt = calculateUSDCost(model, usage({ input_tokens: estimated }))
  const searches = searching ? MAX_SEARCH_USES : 0
  const route = declaredRouteOf(model)
  return {
    inputTokens: estimated,
    document,
    inputUsd: dearestInputUsd(model, estimated),
    unreportedInputUsd: dearestInputUsd(model, whole ? Math.max(textBytes, weighed) : textBytes + weighed),
    searchUsd: calculateUSDCost(model, usage({ server_tool_use: { ...EMPTY_USAGE.server_tool_use, web_search_requests: searches } })),
    searches,
    outputUsdPerToken: (calculateUSDCost(model, usage({ input_tokens: estimated, output_tokens: 1_000_000 })) - prompt) / 1_000_000,
    askedTokens: asked,
    floorTokens: Math.min(ALLOWANCE_FLOOR_TOKENS, asked),
    tokensPerSecond: route === null ? undefined : OUTPUT_TOKENS_PER_SECOND_CEILING[route],
  }
}

export function leastUsd(quote: CallQuote): number {
  return quote.inputUsd + quote.searchUsd + quote.floorTokens * quote.outputUsdPerToken
}

export function holdWithin(quote: CallQuote, roomUsd: number): Hold | undefined {
  const fixed = quote.inputUsd + quote.searchUsd
  if (fixed > roomUsd) return undefined
  const allowance = quote.outputUsdPerToken > 0 ? Math.min(quote.askedTokens, Math.floor((roomUsd - fixed) / quote.outputUsdPerToken)) : quote.askedTokens
  return allowance < quote.floorTokens ? undefined : { usd: fixed + allowance * quote.outputUsdPerToken, allowance, openedAt: performance.now() }
}

export function promptReadUsd(quote: CallQuote, hold: Hold): number {
  return Math.min(hold.usd, quote.unreportedInputUsd)
}

export function unreportedUsd(quote: CallQuote, hold: Hold): number {
  if (quote.tokensPerSecond === undefined) return hold.usd
  const tokens = Math.min(hold.allowance, quote.tokensPerSecond * (performance.now() - hold.openedAt + OPEN_GRACE_MS) / 1000)
  return Math.min(hold.usd, quote.unreportedInputUsd + quote.searchUsd + tokens * quote.outputUsdPerToken)
}
