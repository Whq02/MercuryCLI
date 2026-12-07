import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { bumpCatalogueEpoch } from '../catalogueEpoch.js'
import { catalogueTrafficVerdict, type CatalogueFamily } from '../catalogueGate.js'
import { catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { getUserAgent } from '../requestHeaders.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'

export type CompatRoadSnapshot<Model, Tally extends string = never, Source extends string = 'env' | 'stored'> = {
  keySource: Source
  models: Model[]
  fetchedAtMs: number
  lastAttemptAtMs?: number
  lastError?: string
} & Record<Tally, number>

type RefreshOptions = { force?: boolean; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number }

const NO_IDS: ReadonlySet<string> = new Set()

export async function fetchRoadModelsBody(lane: CatalogueFamily, refusal: new (status: number) => Error, opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<unknown> {
  let response: Response
  try {
    response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), lane, 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${opts.key}`, 'user-agent': getUserAgent() },
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) throw new refusal(response.status)
  return catalogueBodyJson(response)
}

export function compatRoadCatalogue<Model extends { id: string }, Tally extends string = never, Source extends string = 'env' | 'stored'>(road: {
  lane: CatalogueFamily
  apiBase: (env: NodeJS.ProcessEnv) => string
  resolveApiKey: (env: NodeJS.ProcessEnv) => { key: string; source: Source } | undefined
  fetchLive: (opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }) => Promise<{ models: Model[] } & Record<NoInfer<Tally>, number>>
  refusal: abstract new (...args: never[]) => { readonly status: number }
  tally?: Tally
  liveIds?: (snapshot: CompatRoadSnapshot<Model, Tally, Source>) => readonly string[]
}): {
  getCached: (env?: NodeJS.ProcessEnv) => CompatRoadSnapshot<Model, Tally, Source> | null
  refresh: (opts?: RefreshOptions) => Promise<CompatRoadSnapshot<Model, Tally, Source> | null>
  liveIds: (env?: NodeJS.ProcessEnv) => ReadonlySet<string>
  reset: () => void
} {
  type Snapshot = CompatRoadSnapshot<Model, Tally, Source>
  const cache = new Map<string, Snapshot>()
  const inFlight = new Map<string, Promise<Snapshot | null>>()
  const liveIdSets = new WeakMap<Snapshot, ReadonlySet<string>>()
  const identityOf = (env: NodeJS.ProcessEnv): string => {
    const key = road.resolveApiKey(env)
    return key ? `${key.source}:${credentialFingerprint(key.key)}:${road.apiBase(env)}` : 'none'
  }
  const tallied = (from: Partial<Record<Tally, number>> | undefined): Record<Tally, number> =>
    (road.tally === undefined ? {} : { [road.tally]: from?.[road.tally] ?? 0 }) as Record<Tally, number>
  const getCached = (env: NodeJS.ProcessEnv = hostEnv()): Snapshot | null => road.resolveApiKey(env) ? cache.get(identityOf(env)) ?? null : null
  return {
    getCached,
    refresh: opts => {
      const env = opts?.env ?? hostEnv()
      const now = opts?.now ?? Date.now
      const key = road.resolveApiKey(env)
      const identity = identityOf(env)
      const cached = key ? cache.get(identity) ?? null : null
      if (!key || !catalogueTrafficVerdict(road.lane, env).allowed) return Promise.resolve(cached)
      const anchor = cached?.lastAttemptAtMs ?? cached?.fetchedAtMs ?? 0
      if (!opts?.force && cached && now() - anchor < 300_000) return Promise.resolve(cached)
      const running = inFlight.get(identity)
      if (running) return running
      const work = (async (): Promise<Snapshot | null> => {
        try {
          const result = await road.fetchLive({ baseUrl: road.apiBase(env), key: key.key, ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) })
          const snapshot: Snapshot = { keySource: key.source, models: result.models, ...tallied(result), fetchedAtMs: now() }
          cache.set(identity, snapshot)
          return snapshot
        } catch (error) {
          const refused = error instanceof road.refusal && (error.status === 401 || error.status === 403)
          const snapshot: Snapshot = {
            keySource: key.source, models: refused ? [] : cached?.models ?? [], ...tallied(cached ?? undefined), fetchedAtMs: refused ? 0 : cached?.fetchedAtMs ?? 0,
            lastAttemptAtMs: now(), lastError: (error instanceof Error ? error.message : String(error)).split(key.key).join('[redacted]'),
          }
          cache.set(identity, snapshot)
          return snapshot
        } finally {
          inFlight.delete(identity)
          bumpCatalogueEpoch()
        }
      })()
      inFlight.set(identity, work)
      return work
    },
    liveIds: (env = hostEnv()) => {
      if (cache.size === 0) return NO_IDS
      const snapshot = getCached(env)
      if (!snapshot?.fetchedAtMs) return NO_IDS
      let ids = liveIdSets.get(snapshot)
      if (!ids) {
        ids = new Set(road.liveIds?.(snapshot) ?? snapshot.models.map(row => row.id.toLowerCase()))
        liveIdSets.set(snapshot, ids)
      }
      return ids
    },
    reset: () => {
      cache.clear()
      inFlight.clear()
    },
  }
}
