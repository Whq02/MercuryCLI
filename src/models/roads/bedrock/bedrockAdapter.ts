import { bedrockCatalogueRows } from './bedrockCatalogue.js'
import { resolveBedrockAccount } from './bedrockAccounts.js'
import { bedrockEffortVocabulary } from '../../facts/pins/bedrockPins.js'
import type { ProviderCatalogueEntry, ProviderDescription, ProviderModelRef, ProviderModelClass, ProviderAdapter, ProviderModel, ProviderStatus } from '../providerAdapter.js'
import { SPECIALIST_ROLES } from '../providerAdapter.js'

export function bedrockCatalogueEntries(): readonly ProviderCatalogueEntry[] {
  return bedrockCatalogueRows().rows.map(row => ({ id: row.id, displayLabel: row.displayName, modelClass: 'bedrock', contextWindow: row.contextWindow, efforts: [...bedrockEffortVocabulary(row.id)], roles: SPECIALIST_ROLES }))
}

export function bedrockCatalogueEntry(id: string): ProviderCatalogueEntry | undefined {
  return bedrockCatalogueEntries().find(row => row.id.toLowerCase() === id.trim().toLowerCase())
}

function describeBedrockProvider(): ProviderDescription {
  const account = resolveBedrockAccount()
  return {
    transport: 'openai-compat-chat-completions',
    capabilities: ['streaming', 'tool-calls', 'reasoning-deltas', 'usage-accounting', 'cancellation', 'worktree-authoring'],
    roles: SPECIALIST_ROLES,
    account: account ? { kind: 'api-key', label: account.label } : { kind: 'none', label: 'no Amazon Bedrock API key detected' },
    catalogue: bedrockCatalogueEntries(),
    catalogueSource: 'static-pin',
  }
}

function bedrockStatus(): ProviderStatus {
  return resolveBedrockAccount() ? { available: true } : { available: false, reason: 'no-api-key:bedrock' }
}

function listBedrockModels(): ProviderModel[] {
  if (!bedrockStatus().available) return []
  return bedrockCatalogueEntries().map(entry => ({ ref: { provider: 'bedrock', model: entry.id, modelClass: 'bedrock', effort: 'high', contextWindow: entry.contextWindow ?? 0 }, displayLabel: entry.displayLabel }))
}

function resolveBedrockModel(_modelClass: ProviderModelClass): ProviderModelRef | null {
  return null
}

function buildBedrockLaunchPatch(_ref: ProviderModelRef): { model: string; effort: string } {
  throw new Error('seat: provider bedrock has no SEAT runtime — Amazon Bedrock specialists dispatch through the AgentTool engine path')
}

export const bedrockProviderAdapter: ProviderAdapter = {
  id: 'bedrock', transport: 'openai-compat-chat-completions', status: bedrockStatus,
  describe: describeBedrockProvider, listModels: listBedrockModels, resolveModel: resolveBedrockModel, buildLaunchPatch: buildBedrockLaunchPatch,
}
