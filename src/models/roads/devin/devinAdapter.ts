import { devinCatalogueRows } from './devinCatalogue.js'
import { resolveDevinAccount } from './devinAccounts.js'
import type { ProviderCatalogueEntry, ProviderDescription, ProviderModelRef, ProviderModelClass, ProviderAdapter, ProviderModel, ProviderStatus } from '../providerAdapter.js'
import { SPECIALIST_ROLES } from '../providerAdapter.js'

export function devinCatalogueEntries(): readonly ProviderCatalogueEntry[] {
  return devinCatalogueRows().rows.map(row => ({ id: row.id, displayLabel: row.displayName, modelClass: 'devin', ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}), efforts: [], roles: SPECIALIST_ROLES }))
}

export function devinCatalogueEntry(id: string): ProviderCatalogueEntry | undefined {
  return devinCatalogueEntries().find(row => row.id.toLowerCase() === id.trim().toLowerCase())
}

function describeDevinProvider(): ProviderDescription {
  const account = resolveDevinAccount()
  const { source } = devinCatalogueRows()
  return {
    transport: 'devin-connect',
    capabilities: ['streaming', 'tool-calls', 'reasoning-deltas', 'usage-accounting', 'cancellation', 'worktree-authoring'],
    roles: SPECIALIST_ROLES,
    account: account ? { kind: account.kind === 'sign-in' ? 'provider-oauth' : 'api-key', label: account.label } : { kind: 'none', label: 'no Devin sign-in or API key detected' },
    catalogue: devinCatalogueEntries(),
    ...(source.kind === 'live' ? { catalogueSource: 'live-discovery' as const, discoveredAtMs: source.fetchedAtMs } : { catalogueSource: 'static-pin' as const }),
  }
}

function devinStatus(): ProviderStatus {
  return resolveDevinAccount() ? { available: true } : { available: false, reason: 'no-account:devin' }
}

function listDevinModels(): ProviderModel[] {
  if (!devinStatus().available) return []
  return devinCatalogueEntries().map(entry => ({ ref: { provider: 'devin', model: entry.id, modelClass: 'devin', effort: 'high', contextWindow: entry.contextWindow ?? 0 }, displayLabel: entry.displayLabel }))
}

function resolveDevinModel(_modelClass: ProviderModelClass): ProviderModelRef | null {
  return null
}

function buildDevinLaunchPatch(_ref: ProviderModelRef): { model: string; effort: string } {
  throw new Error('seat: provider devin has no SEAT runtime — Devin specialists dispatch through the AgentTool engine path')
}

export const devinProviderAdapter: ProviderAdapter = {
  id: 'devin', transport: 'devin-connect', status: devinStatus,
  describe: describeDevinProvider, listModels: listDevinModels, resolveModel: resolveDevinModel, buildLaunchPatch: buildDevinLaunchPatch,
}
