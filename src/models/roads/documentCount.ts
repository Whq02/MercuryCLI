import { declaredRouteOf, providerDisplayName, type CallModelRoute } from './routeLaw.js'

export type DocumentCount = { readonly tokens: number } | { readonly uncounted: string }

export type DocumentCounter = (model: string, documents: readonly object[], signal: AbortSignal, asking: () => void) => Promise<number | { readonly uncounted: string }>

export const COUNT_TIMEOUT_MS = 30_000

export class CountAnswered extends Error {
  constructor(readonly status: number) {
    super(`the count call answered ${status}`)
  }
}

const MERCURYS_OWN_MARGIN_PERCENT_WHERE_NO_PROVIDER_FIGURE_EXISTS = 5

const COUNTERS: Partial<Record<CallModelRoute, { marginPercent: number; load(): Promise<DocumentCounter> }>> = {
  anthropic: { marginPercent: MERCURYS_OWN_MARGIN_PERCENT_WHERE_NO_PROVIDER_FIGURE_EXISTS, load: async () => (await import('./anthropic/documentCount.js')).countAnthropicDocuments },
  openai: { marginPercent: 0, load: async () => (await import('./openai/documentCount.js')).countOpenaiDocuments },
  gemini: { marginPercent: MERCURYS_OWN_MARGIN_PERCENT_WHERE_NO_PROVIDER_FIGURE_EXISTS, load: async () => (await import('./gemini/documentCount.js')).countGeminiDocuments },
}

export async function countDocuments(model: string, documents: readonly object[], signal: AbortSignal, asking: () => void): Promise<DocumentCount> {
  const route = declaredRouteOf(model)
  const counter = route === null ? undefined : COUNTERS[route]
  if (route === null || counter === undefined) return { uncounted: 'its provider has no call that counts one' }
  const provider = providerDisplayName(route)
  try {
    const tokens = await (await counter.load())(model, documents, signal, asking)
    if (typeof tokens !== 'number') return tokens
    if (!Number.isFinite(tokens) || tokens < 0) return { uncounted: `${provider}’s count call answered without a count` }
    return { tokens: Math.ceil(tokens + tokens * counter.marginPercent / 100) }
  } catch (error) {
    if (signal.aborted) throw error
    const status = (error as { status?: unknown } | null)?.status
    return { uncounted: typeof status === 'number' ? `${provider}’s count call answered ${status}` : `${provider}’s count call did not answer` }
  }
}
