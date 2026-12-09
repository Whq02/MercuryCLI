import type { ModelUsage } from '../../../boot/process-state/processState.js'
import { getFocusedSessionConnector } from '../../../engine/connector/focusedConnector.js'
import { sessionModelSpendRows } from '../../../engine/connector/modelSpendFacts.js'
import type { ModelSpendRowV1, UsageFactsV1 } from '../../../engine/connector/types.js'
import { formatLaneSpend } from '../spendSpelling.js'
import { formatTokens } from '../../../platform/text/format.js'
import { WORKLOAD_ADVISOR, WORKLOAD_CRON } from '../workloadContext.js'
import { modelPricingBasis } from '../../usage/modelCost.js'
import { declaredRouteOf } from '../routeLaw.js'
import type { ProviderFamilyId } from '../providerAdapter.js'
import type { ModelSessionSpend, ProviderSessionSpend } from '../providerUsage.js'
import type { SpendCredential } from '../../usage/spendCredential.js'

export function providerSessionSpend(route: ProviderFamilyId): ProviderSessionSpend {
  return spendForRoute(route)
}

export function focusedSessionRows(): readonly ModelSpendRowV1[] | undefined {
  return getFocusedSessionConnector().usage().modelSpend
}

function sessionRows(): readonly ModelSpendRowV1[] {
  return focusedSessionRows() ?? sessionModelSpendRows()
}

function routeCredential(route: ProviderFamilyId | 'unrecognised'): SpendCredential | undefined {
  if (route === 'unrecognised') return undefined
  const { familySpendCredential } = require('../providerIdentityLine.js') as typeof import('../providerIdentityLine.js')
  return familySpendCredential(route)
}

function laneSpend(rows: readonly ModelSpendRowV1[], admit: (model: string) => boolean): ProviderSessionSpend {
  const spend = spendOfRows(rows.filter(row => row.workload === undefined), admit)
  const scheduled = spendOfRows(rows.filter(row => row.workload === WORKLOAD_CRON), admit)
  if (scheduled.models > 0) spend.scheduled = scheduled
  const advisor = spendOfRows(rows.filter(row => row.workload === WORKLOAD_ADVISOR), admit)
  if (advisor.models > 0) spend.advisor = advisor
  return spend
}

const SPENT = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'costUSD', 'unpricedTurns'] as const
const COST_EPSILON_USD = 1e-9

function withoutRecorded(rows: readonly ModelSpendRowV1[]): ModelSpendRowV1[] {
  const left = new Map<string, ModelSpendRowV1>()
  for (const row of rows) {
    if (row.workload !== undefined) continue
    const entry = left.get(row.model) ?? { model: row.model, inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0, unpricedTurns: 0 }
    for (const field of SPENT) entry[field] += row.sentOn === undefined ? row[field] : -row[field]
    left.set(row.model, entry)
  }
  return [...left.values()].filter(row => row.inputTokens + row.outputTokens + row.cacheReadInputTokens + row.cacheCreationInputTokens + row.unpricedTurns > 0 || row.costUSD > COST_EPSILON_USD)
}

export function spendForRoute(route: ProviderFamilyId | 'unrecognised'): ProviderSessionSpend {
  const rows = sessionRows()
  const admit = (model: string): boolean => (declaredRouteOf(model) ?? 'unrecognised') === route
  const credential = routeCredential(route)
  const spend = laneSpend(rows.filter(row => row.sentOn === credential), admit)
  if (credential === undefined) return spend
  const onSignIn = credential === 'sign-in'
  const signIn = onSignIn ? undefined : spendOfRows(rows.filter(row => row.workload === undefined && row.sentOn === 'sign-in'), admit)
  const keys = spendOfRows(rows.filter(row => row.workload === undefined && row.sentOn !== undefined && row.sentOn !== 'sign-in' && row.sentOn !== credential), admit)
  const unrecorded = spendOfRows(withoutRecorded(rows), admit)
  const apart = { ...(signIn !== undefined && signIn.models > 0 ? { signIn } : {}), ...(keys.models > 0 ? (onSignIn ? { keys } : { otherKeys: keys }) : {}), ...(unrecorded.models > 0 ? { unrecorded } : {}) }
  if (Object.keys(apart).length > 0) spend.apart = apart
  return spend
}

function spendOfRows(rows: readonly ModelSpendRowV1[], admit: (model: string) => boolean): ProviderSessionSpend {
  const usage: { [modelName: string]: ModelUsage } = {}
  const unpriced: { [modelName: string]: number } = {}
  for (const row of rows) {
    const record = usage[row.model] ?? { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0 }
    record.inputTokens += row.inputTokens
    record.outputTokens += row.outputTokens
    record.cacheReadInputTokens += row.cacheReadInputTokens
    record.cacheCreationInputTokens += row.cacheCreationInputTokens
    record.costUSD += row.costUSD
    usage[row.model] = record
    if (row.unpricedTurns > 0) unpriced[row.model] = (unpriced[row.model] ?? 0) + row.unpricedTurns
  }
  return spendOf(usage, unpriced, admit)
}

export function sessionSpendByModel(
  facts: Pick<UsageFactsV1, 'modelSpend'>,
  route: ProviderFamilyId | 'unrecognised',
): ModelSessionSpend[] {
  if (facts.modelSpend === undefined) return []
  const credential = routeCredential(route)
  const own = facts.modelSpend.filter(row => row.workload === undefined && row.sentOn === credential && (declaredRouteOf(row.model) ?? 'unrecognised') === route)
  const out: ModelSessionSpend[] = []
  for (const row of own) {
    if (out.some(entry => entry.model === row.model)) continue
    out.push({ model: row.model, spend: spendOfRows(own.filter(r => r.model === row.model), () => true) })
  }
  return out
}

export function scheduledSessionSpend(): ProviderSessionSpend {
  return spendOfRows(sessionRows().filter(row => row.workload === WORKLOAD_CRON && row.sentOn === undefined), () => true)
}

export function advisorSessionSpend(): ProviderSessionSpend {
  return spendOfRows(sessionRows().filter(row => row.workload === WORKLOAD_ADVISOR && row.sentOn === undefined), () => true)
}

export const ADVISOR_WORK_WORD = 'advisor'

export function advisorUsageLine(): string | null {
  const spend = advisorSessionSpend()
  if (spend.models === 0) return null
  return `${ADVISOR_WORK_WORD} ${formatTokens(spend.inputTokens + spend.outputTokens)} spent · ${formatLaneSpend(spend)}`
}

export const SCHEDULED_WORK_WORD = 'scheduled'

export function scheduledUsageLine(): string | null {
  const spend = scheduledSessionSpend()
  if (spend.models === 0) return null
  return `${SCHEDULED_WORK_WORD} ${formatTokens(spend.inputTokens + spend.outputTokens)} spent · ${formatLaneSpend(spend)}`
}

function spendOf(
  usage: { [modelName: string]: ModelUsage },
  unpriced: { [modelName: string]: number },
  admit: (model: string) => boolean,
): ProviderSessionSpend {
  const spend: ProviderSessionSpend = { inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }
  let estimatedModels = 0
  let unpricedModels = 0
  let unpricedTurns = 0
  for (const [model, record] of Object.entries(usage)) {
    if (!admit(model)) continue
    spend.models += 1
    spend.inputTokens += record.inputTokens + record.cacheReadInputTokens + record.cacheCreationInputTokens
    spend.outputTokens += record.outputTokens
    spend.costUSD += record.costUSD
    const turns = unpriced[model] ?? 0
    if (turns > 0) {
      unpricedModels += 1
      unpricedTurns += turns
    } else {
      const basis = modelPricingBasis(model)
      if (basis === 'floor' || basis === 'family-estimate') estimatedModels += 1
    }
  }
  if (estimatedModels > 0 || unpricedTurns > 0) spend.pricing = { estimatedModels, unpricedModels, unpricedTurns }
  return spend
}
