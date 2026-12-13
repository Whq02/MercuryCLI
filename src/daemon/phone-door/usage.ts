import { API_BILLING_TIER } from '../../models/roads/provider-usage/shared.js'
import type { ProviderFamilyId } from '../../models/roads/providerAdapter.js'
import { type ActiveSourceUsage, type ProviderSessionSpend, usageForProvider } from '../../models/roads/providerUsage.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { Login } from './wire/directory.ts'

const NOTHING_SPENT: ProviderSessionSpend = { inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }
const PLAN_SEEN_BY_ITS_WINDOWS: readonly string[] = ['minimax', 'zen']

export function sourceOf(family: string): ActiveSourceUsage | null {
  try {
    return usageForProvider(family as ProviderFamilyId, { spend: () => NOTHING_SPENT })
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function billingOf(source: Pick<ActiveSourceUsage, 'provider' | 'shape' | 'tier' | 'windows'>): Login['billing'] {
  if (source.shape === 'subscription-windows') return 'plan'
  if (source.tier !== API_BILLING_TIER) return undefined
  if (!PLAN_SEEN_BY_ITS_WINDOWS.includes(source.provider)) return 'metered'
  return source.windows.length > 0 ? 'plan' : undefined
}
