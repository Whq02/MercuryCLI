import { resolveDevinAccount } from './devinAccounts.js'
import { getCachedDevinCatalogue } from './devinCatalogue.js'
import type { DevinQuotaWindow } from './devinCodec.js'
import type { ActiveSourceUsage, ProviderSessionSpend, UsageWindowView } from '../providerUsage.js'

function quotaWindow(key: string, label: string, quota: DevinQuotaWindow | undefined, observedAtMs: number): UsageWindowView[] {
  if (quota === undefined) return []
  return [{ key, label, state: 'live', usedPct: Math.min(100, Math.max(0, 100 - quota.remainingPercent)), resetsAtMs: quota.resetsAtMs, observedAtMs, source: 'endpoint', freshForMs: 300_000 }]
}

export function devinUsageView(spend: ProviderSessionSpend): ActiveSourceUsage {
  const credentialed = resolveDevinAccount() !== undefined
  if (!credentialed) return { provider: 'devin', sourceKind: 'none', label: 'Devin usage', shape: 'none', windows: [], pools: [], spend, whyNot: 'not connected — /logins devin signs in' }
  const account = resolveDevinAccount()
  const snapshot = getCachedDevinCatalogue()
  const status = snapshot?.status
  const observedAtMs = snapshot?.fetchedAtMs ?? 0
  const windows = [...quotaWindow('daily', 'Daily quota', status?.daily, observedAtMs), ...quotaWindow('weekly', 'Weekly quota', status?.weekly, observedAtMs)]
  return {
    provider: 'devin',
    sourceKind: account?.kind === 'sign-in' ? 'subscription-oauth' : 'api-key',
    label: 'Devin plan usage',
    shape: windows.length > 0 ? 'subscription-windows' : 'api-spend',
    windows,
    pools: [],
    spend,
    ...(status?.planName ? { tier: status.planName } : {}),
    absence: 'Devin states the plan and its daily and weekly quota when the model list is read; the session ledger counts tokens.',
  }
}
