import { compatRoadCatalogue, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getUserAgent } from '../requestHeaders.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { catalogueTrafficVerdict } from '../catalogueGate.js'
import { catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { metaApiBase, resolveMetaApiKey } from './metaAccounts.js'
import { isMetaChatModelId, isMetaContributorModel, metaDisplayName, metaDisplayPin } from '../../facts/pins/metaPins.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export interface MetaLiveModel {
  id: string
  created: number
  ownedBy?: string
}

export function decodeMetaModel(raw: unknown): MetaLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || !isMetaChatModelId(row.id)) return undefined
  if (typeof row.created !== 'number' || !Number.isFinite(row.created) || row.created < 0) return undefined
  return { id: row.id.trim(), created: row.created, ...(typeof row.owned_by === 'string' ? { ownedBy: row.owned_by } : {}) }
}

export class MetaCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `Meta models endpoint refused the credential (HTTP ${status})` : `Meta models endpoint returned HTTP ${status}`)
  }
}

export async function fetchMetaLiveModels(opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<{ models: MetaLiveModel[]; fetchedAtMs: number }> {
  let response: Response
  try {
    response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), 'meta', 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${opts.key}`, 'user-agent': getUserAgent() },
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) throw new MetaCatalogueHttpError(response.status)
  const parsed = await catalogueBodyJson(response) as Record<string, unknown>
  if (!Array.isArray(parsed?.data)) throw new Error('Meta models endpoint returned no data array')
  const seen = new Set<string>()
  const models: MetaLiveModel[] = []
  for (const raw of parsed.data) {
    const model = decodeMetaModel(raw)
    if (!model || seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  models.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
  return { models, fetchedAtMs: Date.now() }
}

export type MetaCatalogueSnapshot = CompatRoadSnapshot<MetaLiveModel, never, 'env' | 'stored' | 'muse-code'>

const road = compatRoadCatalogue({
  lane: 'meta', apiBase: metaApiBase, resolveApiKey: resolveMetaApiKey, fetchLive: fetchMetaLiveModels, refusal: MetaCatalogueHttpError,
})

export const getCachedMetaCatalogue = road.getCached
export const refreshMetaCatalogue = road.refresh
export const cachedLiveIds = road.liveIds
export const __resetMetaCatalogueForTest = road.reset

export function kickMetaCatalogue(opts?: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): boolean {
  const env = opts?.env ?? hostEnv()
  if (!catalogueTrafficVerdict('meta', env).allowed) return false
  const snapshot = getCachedMetaCatalogue(env)
  if (snapshot && !snapshot.lastError) return false
  void refreshMetaCatalogue(opts).catch(passedOverAs(null))
  return true
}

export interface MetaCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
export type MetaCatalogueSource = { kind: 'live'; count: number; fetchedAtMs: number } | { kind: 'unread' }

export function metaCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: MetaCatalogueRow[]; source: MetaCatalogueSource } {
  const snapshot = getCachedMetaCatalogue(env)
  if (!snapshot?.fetchedAtMs) return { rows: [], source: { kind: 'unread' } }
  const rows = snapshot.models.map(model => {
    const pin = metaDisplayPin(model.id)
    return { id: model.id, displayName: metaDisplayName(model.id), observedAt: pin?.observedAt ?? new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...(pin ? { contextWindow: pin.contextWindow } : {}), listedLive: true }
  })
  rows.sort((a, b) => Number(isMetaContributorModel(a.id)) - Number(isMetaContributorModel(b.id)))
  return { rows, source: { kind: 'live', count: rows.length, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function newestMetaModel(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  return metaCatalogueRows(env).rows.find(row => !isMetaContributorModel(row.id))?.id
}
