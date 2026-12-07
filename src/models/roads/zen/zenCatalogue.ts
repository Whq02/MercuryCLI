import { compatRoadCatalogue, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getProductUserAgent } from '../requestHeaders.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { catalogueTrafficVerdict } from '../catalogueGate.js'
import { catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { resolveZenApiKey, zenApiBase, zenFetch } from './zenAccounts.js'
import { zenDisplayName, zenDisplayPin, zenServedShapeOf, type ZenServedShape, type ZenWireShape } from '../../facts/pins/zenPins.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

interface ZenLiveModel {
  id: string
  created: number
  shape: ZenServedShape
  ownedBy?: string
}

function decodeZenModel(raw: unknown): ZenLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || row.id.trim() === '' || row.id.includes('/')) return undefined
  const created = typeof row.created === 'number' && Number.isFinite(row.created) && row.created >= 0 ? row.created : 0
  const id = row.id.trim()
  return { id, created, shape: zenServedShapeOf(id), ...(typeof row.owned_by === 'string' ? { ownedBy: row.owned_by } : {}) }
}

class ZenCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `OpenCode Zen models endpoint refused the credential (HTTP ${status})` : `OpenCode Zen models endpoint returned HTTP ${status}`)
  }
}

export async function fetchZenLiveModels(opts: { baseUrl: string; key?: string; fetchImpl?: typeof fetch }): Promise<{ models: ZenLiveModel[]; fetchedAtMs: number }> {
  let response: Response
  try {
    response = await fetchWithProviderDeadline(zenFetch(opts.fetchImpl ?? getApiFetch()), 'zen', 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': getProductUserAgent(), ...(opts.key ? { authorization: `Bearer ${opts.key}` } : {}) },
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) throw new ZenCatalogueHttpError(response.status)
  const parsed = await catalogueBodyJson(response) as Record<string, unknown>
  if (!Array.isArray(parsed?.data)) throw new Error('OpenCode Zen models endpoint returned no data array')
  const seen = new Set<string>()
  const models: ZenLiveModel[] = []
  for (const raw of parsed.data) {
    const model = decodeZenModel(raw)
    if (!model || seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  return { models, fetchedAtMs: Date.now() }
}

type ZenCatalogueSnapshot = CompatRoadSnapshot<ZenLiveModel>

const road = compatRoadCatalogue({
  lane: 'zen', apiBase: zenApiBase, resolveApiKey: resolveZenApiKey, fetchLive: fetchZenLiveModels, refusal: ZenCatalogueHttpError,
  liveIds: snapshot => dispatchableZenModels(snapshot).map(row => row.id.toLowerCase()),
})

export const getCachedZenCatalogue = road.getCached
export const refreshZenCatalogue = road.refresh
export const cachedLiveIds = road.liveIds
export const __resetZenCatalogueForTest = road.reset

function dispatchableZenModels(snapshot: ZenCatalogueSnapshot | null): ZenLiveModel[] {
  return (snapshot?.models ?? []).filter(model => model.shape === 'chat' || model.shape === 'responses')
}

export function kickZenCatalogue(opts?: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): boolean {
  const env = opts?.env ?? hostEnv()
  if (!catalogueTrafficVerdict('zen', env).allowed) return false
  const snapshot = getCachedZenCatalogue(env)
  if (snapshot && !snapshot.lastError) return false
  void refreshZenCatalogue(opts).catch(passedOverAs(null))
  return true
}

interface ZenCatalogueRow {
  id: string
  displayName: string
  shape: ZenWireShape
  observedAt: string
  contextWindow?: number
  free: boolean
  listedLive: boolean
}
type ZenCatalogueSource = { kind: 'live'; count: number; otherShapes: number; fetchedAtMs: number } | { kind: 'unread' }

const SHAPE_ORDER: Record<ZenWireShape, number> = { chat: 0, responses: 1 }

export function zenCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: ZenCatalogueRow[]; source: ZenCatalogueSource } {
  const snapshot = getCachedZenCatalogue(env)
  if (!snapshot?.fetchedAtMs) return { rows: [], source: { kind: 'unread' } }
  const dispatchable = dispatchableZenModels(snapshot)
  const rows = dispatchable.map(model => {
    const pin = zenDisplayPin(model.id)
    const shape = model.shape as ZenWireShape
    return {
      id: model.id,
      displayName: zenDisplayName(model.id),
      shape,
      observedAt: pin ? '' : new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...(pin ? { contextWindow: pin.contextWindow } : {}),
      free: pin?.free === true || /-free$/i.test(model.id) || model.id.toLowerCase() === 'big-pickle',
      listedLive: true,
    }
  })
  rows.sort((a, b) => Number(a.free) - Number(b.free) || SHAPE_ORDER[a.shape] - SHAPE_ORDER[b.shape])
  return { rows, source: { kind: 'live', count: rows.length, otherShapes: snapshot.models.length - dispatchable.length, fetchedAtMs: snapshot.fetchedAtMs } }
}
