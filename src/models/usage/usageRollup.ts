import type { Entry } from '../../sessions/transcripts/transcriptEntries.js'
import { servedModelOfAssistantRow } from '../catalogue/retainedModel.js'
import { priceRequest, statedChargeUSD } from './modelCost.js'
import { listCrewmateTranscriptPaths } from '../../sessions/transcripts/paths.js'
import { scanTranscriptEntriesForward } from '../../sessions/transcripts/transcriptReader.js'
import { EVERY_WORKLOAD } from '../../boot/process-state/processState.js'
import { recordedCredential, type SpendCredential } from './spendCredential.js'

type RolledModelUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  webSearchRequests: number
  costUSD: number
  lastUsedAtMs?: number
}

export type TranscriptUsageRollup = {
  modelUsage: { [modelName: string]: RolledModelUsage }
  unpricedTurns: { [modelName: string]: number }
  workloadUsage: { [workload: string]: { [modelName: string]: RolledModelUsage } }
  workloadUnpricedTurns: { [workload: string]: { [modelName: string]: number } }
  credentialUsage: { [credential: string]: { [workload: string]: { [modelName: string]: RolledModelUsage } } }
  credentialUnpricedTurns: { [credential: string]: { [workload: string]: { [modelName: string]: number } } }
  totalCostUSD: number
  responses: number
  files: number
}

type CountedUsage = {
  service_tier?: 'priority'
  input_tokens: number
  output_tokens: number
  request_started_at_ms?: number
  stated_cost_usd?: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  server_tool_use?: { web_search_requests: number }
  cache_creation?: { ephemeral_1h_input_tokens: number }
}

type CountedRow = { seq: number; key: string; model: string; usage: CountedUsage; workload?: string; credential?: SpendCredential }

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function countedUsageOf(raw: unknown, timestamp: string): CountedUsage | null {
  if (raw === null || typeof raw !== 'object') return null
  const u = raw as Record<string, unknown>
  const startedAtMs = count(u.request_started_at_ms) || count(Date.parse(timestamp))
  const stated = statedChargeUSD(u.stated_cost_usd)
  const searches = count((u.server_tool_use as Record<string, unknown> | null | undefined)?.web_search_requests)
  const oneHour = count((u.cache_creation as Record<string, unknown> | null | undefined)?.ephemeral_1h_input_tokens)
  const usage: CountedUsage = {
    ...(u.service_tier === 'priority' ? { service_tier: 'priority' } : {}),
    input_tokens: count(u.input_tokens),
    output_tokens: count(u.output_tokens),
    ...(startedAtMs > 0 ? { request_started_at_ms: startedAtMs } : {}),
    ...(stated !== undefined ? { stated_cost_usd: stated } : {}),
    cache_read_input_tokens: count(u.cache_read_input_tokens),
    cache_creation_input_tokens: count(u.cache_creation_input_tokens),
    ...(searches > 0 ? { server_tool_use: { web_search_requests: searches } } : {}),
    ...(oneHour > 0 ? { cache_creation: { ephemeral_1h_input_tokens: oneHour } } : {}),
  }
  const spent = usage.input_tokens + usage.output_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens + searches
  return spent > 0 || stated !== undefined ? usage : null
}

function countedRowOf(entry: Entry, seq: number): CountedRow | null {
  if (entry.type !== 'assistant') return null
  const model = servedModelOfAssistantRow(entry)
  if (model === undefined) return null
  const message = entry.message as { id?: unknown; usage?: unknown }
  const usage = countedUsageOf(message.usage, entry.timestamp)
  if (usage === null) return null
  const id = message.id
  const workload = (entry as { workload?: unknown }).workload
  const credential = recordedCredential(entry as { sentOn?: unknown })
  return { seq, key: typeof id === 'string' && id !== '' ? id : entry.uuid, model, usage, ...(typeof workload === 'string' && workload !== '' ? { workload } : {}), ...(credential !== undefined ? { credential } : {}) }
}

function emptyRolledUsage(): RolledModelUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0 }
}

function foldUsage(record: RolledModelUsage, usage: CountedUsage, cost: number): RolledModelUsage {
  record.inputTokens += usage.input_tokens
  record.outputTokens += usage.output_tokens
  record.cacheReadInputTokens += usage.cache_read_input_tokens
  record.cacheCreationInputTokens += usage.cache_creation_input_tokens
  record.webSearchRequests += usage.server_tool_use?.web_search_requests ?? 0
  record.costUSD += cost
  return record
}

function foldResponse(rollup: TranscriptUsageRollup, row: CountedRow): void {
  const { costUSD: cost, basis } = priceRequest(row.model, row.usage, row.usage.stated_cost_usd)
  rollup.modelUsage[row.model] = foldUsage(rollup.modelUsage[row.model] ?? emptyRolledUsage(), row.usage, cost)
  rollup.totalCostUSD += cost
  rollup.responses += 1
  const unpriced = basis === 'unpriced'
  if (unpriced) {
    rollup.unpricedTurns[row.model] = (rollup.unpricedTurns[row.model] ?? 0) + 1
  }
  if (row.credential !== undefined) {
    for (const workload of row.workload === undefined ? [EVERY_WORKLOAD] : [EVERY_WORKLOAD, row.workload]) {
      const bucket = ((rollup.credentialUsage[row.credential] ??= {})[workload] ??= {})
      const entry = (bucket[row.model] ??= emptyRolledUsage())
      foldUsage(entry, row.usage, cost)
      const started = row.usage.request_started_at_ms
      if (started !== undefined && started > (entry.lastUsedAtMs ?? 0)) entry.lastUsedAtMs = started
      if (!unpriced) continue
      const turns = ((rollup.credentialUnpricedTurns[row.credential] ??= {})[workload] ??= {})
      turns[row.model] = (turns[row.model] ?? 0) + 1
    }
  }
  if (row.workload === undefined) return
  const bucket = (rollup.workloadUsage[row.workload] ??= {})
  bucket[row.model] = foldUsage(bucket[row.model] ?? emptyRolledUsage(), row.usage, cost)
  if (unpriced) {
    const turns = (rollup.workloadUnpricedTurns[row.workload] ??= {})
    turns[row.model] = (turns[row.model] ?? 0) + 1
  }
}

function rollupTranscriptUsage(rollup: TranscriptUsageRollup, path: string): boolean {
  const byUuid = new Map<string, CountedRow>()
  let seq = 0
  const read = scanTranscriptEntriesForward(path, entry => {
    seq += 1
    if (entry.type !== 'assistant') return
    const row = countedRowOf(entry, seq)
    if (row === null) byUuid.delete(entry.uuid)
    else byUuid.set(entry.uuid, row)
  })
  if (read.kind === 'none') return false
  rollup.files += 1
  const byResponse = new Map<string, CountedRow>()
  for (const row of byUuid.values()) {
    const prior = byResponse.get(row.key)
    if (prior === undefined || prior.seq < row.seq) byResponse.set(row.key, row)
  }
  for (const row of [...byResponse.values()].sort((a, b) => a.seq - b.seq)) foldResponse(rollup, row)
  return true
}

function emptyUsageRollup(): TranscriptUsageRollup {
  return { modelUsage: {}, unpricedTurns: {}, workloadUsage: {}, workloadUnpricedTurns: {}, credentialUsage: {}, credentialUnpricedTurns: {}, totalCostUSD: 0, responses: 0, files: 0 }
}

export async function rollupSessionUsage(transcriptPath: string, sessionId: string): Promise<TranscriptUsageRollup> {
  const rollup = emptyUsageRollup()
  rollupTranscriptUsage(rollup, transcriptPath)
  for (const agentPath of await listCrewmateTranscriptPaths(transcriptPath, sessionId)) {
    rollupTranscriptUsage(rollup, agentPath)
  }
  return rollup
}
