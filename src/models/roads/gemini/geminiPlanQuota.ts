import { getModelUsage } from '../../../boot/process-state/processState.js'
import { getFocusedSessionConnector, subscribeThroughFocused } from '../../../engine/connector/focusedConnector.js'
import { hasSeatLive } from '../../../engine/connector/seatLive.js'
import { noteUsageRecordChanged } from '../anthropic/anthropicLimits.js'
import { declaredRouteOf } from '../routeLaw.js'
import type { UsageFigureView, UsageRefreshIo, UsageWindowView } from '../providerUsage.js'
import { usagePollTtlMs } from '../usageFreshness.js'
import { resolveGeminiAccount } from './geminiAccounts.js'
import { geminiPlanEffortOrder, geminiPlanEffortSuffix, getCachedGeminiCatalogue, refreshGeminiCatalogue, type GeminiCatalogueSnapshot } from './geminiCatalogue.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

export interface GeminiPlanQuotaView {
  active?: UsageFigureView
  activeRow?: string
  used: UsageFigureView[]
  others: UsageFigureView[]
  unreported: Array<{ model: string; active: boolean }>
}

export const GEMINI_PLAN_QUOTA_UNREPORTED = 'no quota reported'

export function geminiPlanQuotaUnreportedWords(model: string): string {
  return `${model}: ${GEMINI_PLAN_QUOTA_UNREPORTED} for this model`
}

export function geminiPlanQuotaView(
  figures: readonly UsageFigureView[],
  session: { model?: string; effort?: string; usedModels: readonly string[] },
): GeminiPlanQuotaView {
  const quotas = figures.filter(figure => figure.key.startsWith('plan-quota:'))
  const rows = new Set(quotas.map(figure => figure.key.slice('plan-quota:'.length).toLowerCase()))
  const rowOf = (model: string | undefined): string | undefined => {
    if (model === undefined || model.trim() === '') return undefined
    const bare = model.trim().replace(/\[[^\]]*\]/g, '').toLowerCase()
    if (rows.has(bare)) return bare
    for (const suffix of geminiPlanEffortOrder(geminiPlanEffortSuffix(session.effort))) if (rows.has(`${bare}-${suffix}`)) return `${bare}-${suffix}`
    return undefined
  }
  const figureOf = (row: string | undefined): UsageFigureView | undefined => (row === undefined ? undefined : quotas.find(figure => figure.key.slice('plan-quota:'.length).toLowerCase() === row))
  const bareOf = (model: string): string => model.trim().replace(/\[[^\]]*\]/g, '')
  const activeRow = rowOf(session.model)
  const active = figureOf(activeRow)
  const taken = new Set<string>(active ? [active.key] : [])
  const used: UsageFigureView[] = []
  const unreported: Array<{ model: string; active: boolean }> = []
  if (session.model !== undefined && session.model.trim() !== '' && active === undefined && quotas.length > 0 && declaredRouteOf(session.model) === 'gemini') unreported.push({ model: bareOf(session.model), active: true })
  for (const model of session.usedModels) {
    const figure = figureOf(rowOf(model))
    if (figure === undefined) {
      if (quotas.length > 0 && !unreported.some(entry => entry.model === bareOf(model))) unreported.push({ model: bareOf(model), active: false })
      continue
    }
    if (taken.has(figure.key)) continue
    taken.add(figure.key)
    used.push(figure)
  }
  const others = quotas.filter(figure => !taken.has(figure.key))
  return { ...(active ? { active } : {}), ...(activeRow !== undefined && active ? { activeRow } : {}), used, others, unreported }
}

export function geminiPlanSessionWindows(
  figures: readonly UsageFigureView[],
  session: { model?: string; effort?: string; usedModels: readonly string[] },
): UsageWindowView[] {
  const view = geminiPlanQuotaView(figures, session)
  const unreported = view.unreported.filter(entry => entry.active).map((entry): UsageWindowView => ({ key: `plan-quota-unreported:${entry.model}`, label: entry.model, state: 'unavailable' }))
  return [...unreported, ...[...(view.active !== undefined ? [view.active] : []), ...view.used].flatMap(figure => geminiPlanQuotaMeter(figure)?.window ?? [])]
}

export function geminiSessionModelUsage(): Readonly<Record<string, { lastUsedAtMs?: number }>> {
  const rows = getFocusedSessionConnector().usage().modelSpend
  if (rows === undefined) return getModelUsage()
  const usage: Record<string, { lastUsedAtMs?: number }> = {}
  for (const row of rows) {
    if (row.workload !== undefined) continue
    const prior = usage[row.model]
    if (prior === undefined) usage[row.model] = row.lastUsedAtMs !== undefined ? { lastUsedAtMs: row.lastUsedAtMs } : {}
    else if (row.lastUsedAtMs !== undefined && (prior.lastUsedAtMs ?? 0) < row.lastUsedAtMs) prior.lastUsedAtMs = row.lastUsedAtMs
  }
  return usage
}

export function geminiLaneModelsByLastUse(usage: Readonly<Record<string, { lastUsedAtMs?: number }>> = geminiSessionModelUsage()): string[] {
  return Object.entries(usage)
    .filter(([model]) => declaredRouteOf(model) === 'gemini')
    .map(([model, record], index) => ({ model, at: record.lastUsedAtMs ?? 0, index }))
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .map(entry => entry.model)
}

export function geminiPlanQuotaFoldWords(count: number, expanded: boolean): string {
  return `${count} other roster model${count === 1 ? '' : 's'} — ↵ ${expanded ? 'folds them' : 'lists them'}`
}

export async function refreshGeminiPlanQuota(io?: UsageRefreshIo): Promise<void> {
  const env = io?.env ?? hostEnv()
  const now = io?.now ?? Date.now
  if (resolveGeminiAccount(env)?.kind !== 'plan') return
  const reason = io?.reason ?? 'open'
  if (reason === 'open' && io?.force !== true) {
    const cached = getCachedGeminiCatalogue('plan', env)
    const attemptedAtMs = cached?.lastAttemptAtMs ?? cached?.fetchedAtMs ?? 0
    if (cached !== null && now() - attemptedAtMs < usagePollTtlMs()) return
  }
  await refreshGeminiCatalogue('plan', { force: true, env, now, ...(io?.fetchImpl !== undefined ? { fetchImpl: io.fetchImpl } : {}) })
  noteUsageRecordChanged()
}

export function watchGeminiPlanQuotaThroughTurns(shown: () => boolean): () => void {
  let wasActive = false
  let askedAtMs = 0
  return subscribeThroughFocused((connector, listener) => (hasSeatLive(connector) ? connector.subscribeLive(listener) : () => {}))(() => {
    const active = getFocusedSessionConnector().turnActive()
    const turning = active || wasActive
    wasActive = active
    const now = Date.now()
    if (!turning || now - askedAtMs < usagePollTtlMs() || !shown()) return
    const held = getCachedGeminiCatalogue('plan')
    if (held !== null && now - (held.lastAttemptAtMs ?? held.fetchedAtMs) < usagePollTtlMs()) return
    askedAtMs = now
    void refreshGeminiPlanQuota().catch(passedOver)
  })
}

export function geminiPlanQuotaReadNote(snapshot: Pick<GeminiCatalogueSnapshot, 'lastError'> | null): string | undefined {
  if (snapshot === null || snapshot.lastError === undefined) return undefined
  const why = snapshot.lastError === 'account-source-unavailable' ? 'the Google sign-in could not be used' : snapshot.lastError
  return `no quota read (${why})`
}

export function geminiPlanQuotaMeter(figure: UsageFigureView): { title: string; window: UsageWindowView } | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*%/.exec(figure.value)
  if (match === null) return null
  const left = Number(match[1])
  if (!Number.isFinite(left) || left < 0 || left > 100) return null
  const usedPct = Math.max(0, Math.min(100, Math.round(100 - left)))
  const title = figure.label.replace(/\s+quota left$/i, '')
  return {
    title,
    window: {
      key: figure.key,
      label: title,
      usedPct,
      ...(figure.resetsAtMs !== undefined ? { resetsAtMs: figure.resetsAtMs } : {}),
      ...(figure.observedAtMs !== undefined ? { observedAtMs: figure.observedAtMs } : {}),
      source: figure.source,
      ...(figure.freshForMs !== undefined ? { freshForMs: figure.freshForMs } : {}),
      state: 'live',
    },
  }
}

