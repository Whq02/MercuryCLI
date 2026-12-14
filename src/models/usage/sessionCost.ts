import chalk from 'chalk'
import { mapValues } from 'lodash-es'
import {
  addToCredentialUsageState,
  addToTotalCostState,
  addToWorkloadUsageState,
  getCredentialUnpricedTurns,
  getCredentialUsage,
  getModelUsage,
  getSdkBetas,
  getSessionId,
  getTotalAPIDuration,
  getTotalAPIDurationWithoutRetries,
  getTotalCacheCreationInputTokens,
  getTotalCacheReadInputTokens,
  getTotalCostUSD,
  getTotalDuration,
  getTotalInputTokens,
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getTotalOutputTokens,
  getTotalToolDuration,
  getTotalUnpricedTurns,
  getTotalWebSearchRequests,
  getUnpricedTurns,
  getUsageForModel,
  getWorkloadUnpricedTurns,
  getWorkloadUsage,
  hasUnknownModelCost,
  recordCredentialUnpricedTurn,
  recordUnpricedTurn,
  recordWorkloadUnpricedTurn,
  setCostStateForRestore,
} from '../../boot/process-state/processState.js'
import type { CredentialUnpricedTurns, CredentialUsage, ModelUsage, WorkloadUnpricedTurns, WorkloadUsage } from '../../boot/process-state/processState.js'
import { costCredential } from './spendCredential.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { getWorkload } from '../roads/workloadContext.js'
import { getOwnerContext } from '../../engine/run-owner/ownerContext.js'
import type { NonNullableUsage } from '../../engine/requests/apiCallLogging.js'
import type { ApiUsage } from '../../engine/message-shapes/wire.js'
import { usageCount } from '../../engine/request-parts/emptyUsage.js'
import { formatSessionCost, formatLaneSpend } from '../roads/spendSpelling.js'
export { formatSessionCost, formatLaneSpend }
import { getCurrentProjectConfig, saveCurrentProjectConfig } from '../../platform/settings/config.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { formatDuration, formatNumber } from '../../platform/text/format.js'
import { getTranscriptPathForSession } from '../../sessions/transcripts/paths.js'
import type { TranscriptUsageRollup } from './usageRollup.js'
import type { FpsMetrics } from '../../screen/frame-rate/fpsTracker.js'
import { modelPricingBasis, type PricingBasis } from './modelCost.js'
import { parseFirstPartyGeneration } from '../facts/builtInModelTable.js'
import { getCanonicalName } from '../catalogue/engineModel.js'
import {
  getContextWindowForModel,
  getModelMaxOutputTokens,
} from '../facts/capabilities.js'
import { recordUsagePulse } from './usageActivity.js'

const VALUE_COLUMN = 23
const MODEL_NAME_COLUMN = 21

type StoredCostState = {
  totalCostUSD: number
  totalAPIDuration: number
  totalAPIDurationWithoutRetries: number
  totalToolDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
  lastDuration: number | undefined
  modelUsage: { [modelName: string]: ModelUsage } | undefined
  unpricedTurns?: { [modelName: string]: number } | undefined
  workloadUsage?: WorkloadUsage | undefined
  workloadUnpricedTurns?: WorkloadUnpricedTurns | undefined
  credentialUsage: CredentialUsage
  credentialUnpricedTurns: CredentialUnpricedTurns
}

export type LedgerCostBasis = {
  basis: 'wire-stated' | 'same-attempt' | PricingBasis
}

export function addToTotalSessionCost(
  cost: number,
  usage: NonNullableUsage | ApiUsage,
  model: string,
  pricing?: LedgerCostBasis,
): number {
  const costInvalid =
    !Number.isFinite(cost) || cost < 0 || !Number.isFinite(getTotalCostUSD() + cost)
  const recordedCost = costInvalid ? 0 : cost

  const inputTokens = usageCount(usage.input_tokens)
  const outputTokens = usageCount(usage.output_tokens)
  const cacheReadInputTokens = usageCount(usage.cache_read_input_tokens)
  const cacheCreationInputTokens = usageCount(usage.cache_creation_input_tokens)
  const webSearchRequests = usageCount(usage.server_tool_use?.web_search_requests)
  void usageCount(usage.server_tool_use?.web_fetch_requests)

  const existing = getUsageForModel(model) ?? {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    costUSD: 0,
  }
  const now = Date.now()
  const updated: ModelUsage = {
    ...existing,
    inputTokens: existing.inputTokens + inputTokens,
    outputTokens: existing.outputTokens + outputTokens,
    cacheReadInputTokens: existing.cacheReadInputTokens + cacheReadInputTokens,
    cacheCreationInputTokens: existing.cacheCreationInputTokens + cacheCreationInputTokens,
    webSearchRequests: existing.webSearchRequests + webSearchRequests,
    costUSD: existing.costUSD + recordedCost,
    contextWindow: getContextWindowForModel(model, getSdkBetas()),
    maxOutputTokens: getModelMaxOutputTokens(model).default,
    lastUsedAtMs: now,
  }
  addToTotalCostState(recordedCost, updated, model)

  const credential = costCredential(model)
  const unpriced = costInvalid || (pricing?.basis ?? modelPricingBasis(model)) === 'unpriced'
  getOwnerContext()?.spendSink?.({
    model,
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
    webSearchRequests,
    costUSD: recordedCost,
    ...(pricing?.basis === 'wire-stated' || pricing?.basis === 'same-attempt' ? { basis: pricing.basis } : {}),
    ...((usage as { usage_source?: unknown }).usage_source === 'estimated' ? { estimated: true as const } : {}),
  }, { usage, sentOn: credential, unpriced })

  const workload = getWorkload()
  if (unpriced) {
    recordUnpricedTurn(model)
    if (workload !== undefined) {
      recordWorkloadUnpricedTurn(workload, model)
    }
    if (credential !== undefined) recordCredentialUnpricedTurn(credential, workload, model)
  }

  const spent = { inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, webSearchRequests, costUSD: recordedCost }
  if (workload !== undefined) addToWorkloadUsageState(workload, spent, model)
  if (credential !== undefined) {
    const started = 'request_started_at_ms' in usage ? usageCount(usage.request_started_at_ms) : 0
    addToCredentialUsageState(credential, workload, { ...spent, lastUsedAtMs: started || now }, model)
  }

  recordUsagePulse(recordedCost)
  return recordedCost
}

export function sessionSawUsage(): boolean {
  return (
    getTotalCostUSD() > 0 ||
    getTotalAPIDuration() > 0 ||
    getTotalInputTokens() > 0 ||
    getTotalOutputTokens() > 0 ||
    Object.keys(getModelUsage()).length > 0
  )
}

function stripUsageFields(usage: ModelUsage): {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  webSearchRequests: number
  costUSD: number
} {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadInputTokens: usage.cacheReadInputTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens,
    webSearchRequests: usage.webSearchRequests,
    costUSD: usage.costUSD,
  }
}

export function saveCurrentSessionCosts(fpsMetrics?: FpsMetrics): void {
  if (!sessionSawUsage()) return
  let sessionId: string | undefined
  try {
    sessionId = getSessionId()
  } catch (error) {
    passedOver(error)
  }
  saveCurrentProjectConfig(current => ({
    ...current,
    lastCostWindow: {
      kind: 'session-cumulative',
      ...(sessionId ? { sessionId } : {}),
      savedAtMs: Date.now(),
    },
    lastCost: getTotalCostUSD(),
    lastAPIDuration: getTotalAPIDuration(),
    lastAPIDurationWithoutRetries: getTotalAPIDurationWithoutRetries(),
    lastToolDuration: getTotalToolDuration(),
    lastDuration: getTotalDuration(),
    lastLinesAdded: getTotalLinesAdded(),
    lastLinesRemoved: getTotalLinesRemoved(),
    lastTotalInputTokens: getTotalInputTokens(),
    lastTotalOutputTokens: getTotalOutputTokens(),
    lastTotalCacheCreationInputTokens: getTotalCacheCreationInputTokens(),
    lastTotalCacheReadInputTokens: getTotalCacheReadInputTokens(),
    lastTotalWebSearchRequests: getTotalWebSearchRequests(),
    ...(fpsMetrics !== undefined
      ? {
          lastFpsAverage: fpsMetrics.averageFps,
          lastFpsLow1Pct: fpsMetrics.low1PctFps,
        }
      : {}),
    lastSessionId: sessionId,
    lastModelUsage: mapValues(getModelUsage(), stripUsageFields),
    lastUnpricedTurns: { ...getUnpricedTurns() },
    lastWorkloadUsage: mapValues(
      getWorkloadUsage(),
      bucket => mapValues(bucket, stripUsageFields),
    ),
    lastWorkloadUnpricedTurns: mapValues(
      getWorkloadUnpricedTurns(),
      bucket => ({ ...bucket }),
    ),
    lastCredentialUsage: mapValues(getCredentialUsage(), byWorkload => mapValues(byWorkload, bucket => mapValues(bucket, stripUsageFields))),
    lastCredentialUnpricedTurns: mapValues(getCredentialUnpricedTurns(), byWorkload => mapValues(byWorkload, bucket => ({ ...bucket }))),
  }))
}

function getStoredSessionCosts(
  sessionId: string,
): StoredCostState | undefined {
  const config = getCurrentProjectConfig()
  if (config.lastSessionId !== sessionId) {
    return undefined
  }
  return {
    totalCostUSD: config.lastCost ?? 0,
    totalAPIDuration: config.lastAPIDuration ?? 0,
    totalAPIDurationWithoutRetries: config.lastAPIDurationWithoutRetries ?? 0,
    totalToolDuration: config.lastToolDuration ?? 0,
    totalLinesAdded: config.lastLinesAdded ?? 0,
    totalLinesRemoved: config.lastLinesRemoved ?? 0,
    lastDuration: config.lastDuration,
    modelUsage: config.lastModelUsage ? withDerivedLimits(config.lastModelUsage) : undefined,
    unpricedTurns: config.lastUnpricedTurns ? { ...config.lastUnpricedTurns } : undefined,
    workloadUsage: config.lastWorkloadUsage
      ? mapValues(config.lastWorkloadUsage, bucket =>
          mapValues(bucket, usage => ({ ...usage })),
        )
      : undefined,
    workloadUnpricedTurns: config.lastWorkloadUnpricedTurns
      ? mapValues(config.lastWorkloadUnpricedTurns, bucket => ({ ...bucket }))
      : undefined,
    credentialUsage: mapValues(config.lastCredentialUsage ?? {}, byWorkload => mapValues(byWorkload, bucket => mapValues(bucket, usage => ({ ...usage })))),
    credentialUnpricedTurns: mapValues(config.lastCredentialUnpricedTurns ?? {}, byWorkload => mapValues(byWorkload, bucket => ({ ...bucket }))),
  }
}

function withDerivedLimits(usage: {
  [modelName: string]: Omit<ModelUsage, 'contextWindow' | 'maxOutputTokens'>
}): { [modelName: string]: ModelUsage } {
  const betas = getSdkBetas()
  return mapValues(usage, (record, modelName) => ({
    ...record,
    contextWindow: getContextWindowForModel(modelName, betas),
    maxOutputTokens: getModelMaxOutputTokens(modelName).default,
  }))
}

async function transcriptLedgerForSession(
  sessionId: string,
  transcriptPath: string | undefined,
): Promise<TranscriptUsageRollup | null> {
  try {
    const { rollupSessionUsage } = await import('./usageRollup.js')
    const rollup = await rollupSessionUsage(transcriptPath ?? getTranscriptPathForSession(sessionId), sessionId)
    return rollup.responses > 0 ? rollup : null
  } catch (error) {
    logForDebugging(`cost restore: the transcript rollup for ${sessionId} failed: ${String(error)}`)
    return null
  }
}

export async function restoreCostStateForSession(
  sessionId: string,
  transcriptPath?: string,
): Promise<boolean> {
  const stored = getStoredSessionCosts(sessionId)
  const rebuilt = await transcriptLedgerForSession(sessionId, transcriptPath)
  if (rebuilt === null && stored === undefined) {
    return false
  }
  setCostStateForRestore({
    totalCostUSD: rebuilt?.totalCostUSD ?? stored?.totalCostUSD ?? 0,
    totalAPIDuration: stored?.totalAPIDuration ?? 0,
    totalAPIDurationWithoutRetries: stored?.totalAPIDurationWithoutRetries ?? 0,
    totalToolDuration: stored?.totalToolDuration ?? 0,
    totalLinesAdded: stored?.totalLinesAdded ?? 0,
    totalLinesRemoved: stored?.totalLinesRemoved ?? 0,
    lastDuration: stored?.lastDuration,
    modelUsage: rebuilt ? withDerivedLimits(rebuilt.modelUsage) : stored?.modelUsage,
    unpricedTurns: rebuilt ? { ...rebuilt.unpricedTurns } : stored?.unpricedTurns,
    workloadUsage: rebuilt ? mapValues(rebuilt.workloadUsage, bucket => mapValues(bucket, usage => ({ ...usage }))) : stored?.workloadUsage,
    workloadUnpricedTurns: rebuilt ? mapValues(rebuilt.workloadUnpricedTurns, bucket => ({ ...bucket })) : stored?.workloadUnpricedTurns,
    credentialUsage: rebuilt?.credentialUsage ?? stored?.credentialUsage ?? {},
    credentialUnpricedTurns: rebuilt?.credentialUnpricedTurns ?? stored?.credentialUnpricedTurns ?? {},
  })
  return true
}


function labelled(label: string, value: string): string {
  return `${label.padEnd(VALUE_COLUMN)}${value}`
}

function pluralizeLines(count: number): string {
  return `${count} ${count === 1 ? 'line' : 'lines'}`
}

function usageRowName(model: string): string {
  const canonical = getCanonicalName(model)
  const parsed = parseFirstPartyGeneration(model)
  return parsed !== null && parsed.stem === canonical ? parsed.spelled : canonical
}

export function formatTotalCost(): string {
  const unknownNote = hasUnknownModelCost()
    ? ' (costs may be inaccurate due to usage of unknown models)'
    : ''
  const lines: string[] = [
    labelled('Total cost:', `${formatSessionCost(getTotalCostUSD(), getTotalUnpricedTurns())}${unknownNote}`),
    labelled('Total duration (API):', formatDuration(getTotalAPIDuration())),
    labelled('Total duration (wall):', formatDuration(getTotalDuration())),
    labelled(
      'Total code changes:',
      `${pluralizeLines(getTotalLinesAdded())} added, ${pluralizeLines(getTotalLinesRemoved())} removed`,
    ),
  ]

  const modelUsage = getModelUsage()
  const modelEntries = Object.entries(modelUsage)
  if (modelEntries.length === 0) {
    lines.push(labelled('Tokens spent:', '0 input, 0 output, 0 cache read, 0 cache write'))
  } else {
    const unpricedTurns = getUnpricedTurns()
    const grouped = new Map<
      string,
      {
        inputTokens: number
        outputTokens: number
        cacheReadInputTokens: number
        cacheCreationInputTokens: number
        webSearchRequests: number
        costUSD: number
        unpricedTurns: number
      }
    >()
    for (const [model, usage] of modelEntries) {
      const name = usageRowName(model)
      const current = grouped.get(name) ?? {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0,
        unpricedTurns: 0,
      }
      current.inputTokens += usage.inputTokens
      current.outputTokens += usage.outputTokens
      current.cacheReadInputTokens += usage.cacheReadInputTokens
      current.cacheCreationInputTokens += usage.cacheCreationInputTokens
      current.webSearchRequests += usage.webSearchRequests
      current.costUSD += usage.costUSD
      current.unpricedTurns += unpricedTurns[model] ?? 0
      grouped.set(name, current)
    }

    lines.push('Tokens spent by model:')
    for (const [name, group] of grouped) {
      const nameColumn = `${name}:`.padStart(MODEL_NAME_COLUMN)
      const counts = [
        `${formatNumber(group.inputTokens)} input`,
        `${formatNumber(group.outputTokens)} output`,
        `${formatNumber(group.cacheReadInputTokens)} cache read`,
        `${formatNumber(group.cacheCreationInputTokens)} cache write`,
        ...(group.webSearchRequests > 0
          ? [`${formatNumber(group.webSearchRequests)} web search`]
          : []),
      ].join(', ')
      const costText = formatSessionCost(group.costUSD, group.unpricedTurns)
      lines.push(`${nameColumn}  ${counts} (${costText})`)
    }
  }

  return chalk.dim(lines.join('\n'))
}

export {
  getTotalLinesAdded,
  getTotalLinesRemoved,
  getWorkloadUnpricedTurns,
  getWorkloadUsage,
} from '../../boot/process-state/processState.js'
export { readUsageHistory, type UsageHistoryReport, type UsageTotals } from './usageHistory.js'
