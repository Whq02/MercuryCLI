import { SPECIALIST_ROLES, type ProviderAdapter, type ProviderCatalogueEntry, type ProviderDescription, type ProviderFamilyId, type ProviderModelClass } from '../providerAdapter.js'

type RoadRows = {
  rows: readonly { id: string; displayName: string; contextWindow?: number }[]
  source: { kind: 'live'; fetchedAtMs: number } | { kind: 'pins' | 'pin' | 'plan' | 'unread' }
}

interface CompatRoadAdapterDescriptor {
  provider: ProviderFamilyId
  modelClass: ProviderModelClass
  specialists: string
  noAccount: string
  rows: () => RoadRows
  efforts: (id: string) => readonly string[]
  account: () => ProviderDescription['account'] | undefined
  available?: () => unknown
  listsPins?: true
  entryId?: (id: string) => string
  lookupId?: (id: string) => string
  reasoningDeltas?: true
  unreadSource?: 'live-discovery'
}

export function compatRoadAdapter(road: CompatRoadAdapterDescriptor): {
  catalogueEntries: () => readonly ProviderCatalogueEntry[]
  catalogueEntry: (id: string) => ProviderCatalogueEntry | undefined
  providerAdapter: ProviderAdapter
} {
  const entriesOf = (rows: RoadRows['rows']): ProviderCatalogueEntry[] => rows.map(row => ({
    id: road.entryId?.(row.id) ?? row.id, displayLabel: row.displayName, modelClass: road.modelClass,
    ...(row.contextWindow !== undefined ? { contextWindow: row.contextWindow } : {}),
    efforts: [...road.efforts(row.id)], roles: SPECIALIST_ROLES,
  }))
  const live = (): { entries: ProviderCatalogueEntry[]; fetchedAtMs: number } | undefined => {
    const { rows, source } = road.rows()
    return source.kind === 'live' ? { entries: entriesOf(rows), fetchedAtMs: source.fetchedAtMs } : undefined
  }
  const catalogueEntries = (): readonly ProviderCatalogueEntry[] => road.listsPins ? entriesOf(road.rows().rows) : live()?.entries ?? []
  const available = road.available ?? road.account
  return {
    catalogueEntries,
    catalogueEntry: id => {
      const wanted = (road.lookupId?.(id) ?? id.trim()).toLowerCase()
      return catalogueEntries().find(row => row.id.toLowerCase() === wanted)
    },
    providerAdapter: {
      id: road.provider, transport: 'openai-compat-chat-completions',
      status: () => available() ? { available: true } : { available: false, reason: `no-api-key:${road.provider}` },
      describe: () => {
        const account = road.account()
        const discovered = live()
        return {
          transport: 'openai-compat-chat-completions',
          capabilities: ['streaming', 'tool-calls', ...(road.reasoningDeltas ? ['reasoning-deltas' as const] : []), 'usage-accounting', 'cancellation', 'worktree-authoring'],
          roles: SPECIALIST_ROLES,
          account: account ? { kind: account.kind, label: account.label } : { kind: 'none', label: road.noAccount },
          catalogue: catalogueEntries(),
          ...(discovered ? { catalogueSource: 'live-discovery', discoveredAtMs: discovered.fetchedAtMs } : { catalogueSource: road.unreadSource ?? 'static-pin' }),
        }
      },
      listModels: () => available()
        ? catalogueEntries().map(entry => ({ ref: { provider: road.provider, model: entry.id, modelClass: road.modelClass, effort: 'high', contextWindow: entry.contextWindow ?? 0 }, displayLabel: entry.displayLabel }))
        : [],
      resolveModel: () => null,
      buildLaunchPatch: () => { throw new Error(`seat: provider ${road.provider} has no SEAT runtime — ${road.specialists} specialists dispatch through the AgentTool engine path`) },
    },
  }
}
