import { catalogueState, checkCatalogueRows } from '../catalogueBody.js'
import { compatRoadCatalogue, fetchRoadModelsBody, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { cohereApiBase, resolveCohereApiKey } from './cohereAccounts.js'
import { COHERE_DISPLAY_PINS, isCohereChatModelId, cohereDisplayName, cohereDisplayPin } from '../../facts/pins/coherePins.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export interface CohereLiveModel {
  id: string
  created: number
  ownedBy?: string
}

export function decodeCohereModel(raw: unknown): CohereLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || !isCohereChatModelId(row.id)) return undefined
  const created = typeof row.created === 'number' && Number.isFinite(row.created) && row.created >= 0 ? row.created : 0
  return { id: row.id.trim(), created, ...(typeof row.owned_by === 'string' ? { ownedBy: row.owned_by } : {}) }
}

export class CohereCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `Cohere models endpoint refused the credential (HTTP ${status})` : `Cohere models endpoint returned HTTP ${status}`)
  }
}

export async function fetchCohereLiveModels(opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<{ models: CohereLiveModel[]; fetchedAtMs: number }> {
  const parsed = await fetchRoadModelsBody('cohere', CohereCatalogueHttpError, opts) as Record<string, unknown>
  if (!Array.isArray(parsed?.data)) throw new Error('Cohere models endpoint returned no data array')
  const seen = new Set<string>()
  const models: CohereLiveModel[] = []
  for (const raw of parsed.data) {
    const model = decodeCohereModel(raw)
    if (!model || seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  const pinRank = (id: string): number => {
    const index = COHERE_DISPLAY_PINS.findIndex(pin => pin.id === id.toLowerCase())
    return index === -1 ? COHERE_DISPLAY_PINS.length : index
  }
  models.sort((a, b) => pinRank(a.id) - pinRank(b.id) || b.created - a.created || a.id.localeCompare(b.id))
  checkCatalogueRows('cohere', parsed?.data, models)
  return { models, fetchedAtMs: Date.now() }
}

export type CohereCatalogueSnapshot = CompatRoadSnapshot<CohereLiveModel>

const road = compatRoadCatalogue({
  lane: 'cohere', apiBase: cohereApiBase, resolveApiKey: resolveCohereApiKey, fetchLive: fetchCohereLiveModels, refusal: CohereCatalogueHttpError,
})

export const getCachedCohereCatalogue = road.getCached
export const refreshCohereCatalogue = road.refresh
export const cachedLiveIds = road.liveIds
export const __resetCohereCatalogueForTest = road.reset

export function cohereListedModel(snapshot: CohereCatalogueSnapshot | null, id: string): CohereLiveModel | undefined {
  const wanted = id.trim().toLowerCase()
  return snapshot?.models.find(row => row.id.toLowerCase() === wanted)
}

export interface CohereCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
export type CohereCatalogueSource = { kind: 'live'; count: number; fetchedAtMs: number } | { kind: 'pins' } | { kind: 'unread' }

export function coherePinRows(): CohereCatalogueRow[] {
  return COHERE_DISPLAY_PINS.map(pin => ({ id: pin.id, displayName: pin.displayName, observedAt: pin.observedAt, contextWindow: pin.contextWindow, listedLive: false }))
}

export function cohereCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: CohereCatalogueRow[]; source: CohereCatalogueSource } {
  const snapshot = getCachedCohereCatalogue(env)
  const state = catalogueState(snapshot)
  if (!snapshot || state === 'unread') return { rows: [], source: { kind: 'unread' } }
  if (state === 'pins') return { rows: coherePinRows(), source: { kind: 'pins' } }
  const rows = snapshot.models.map(model => {
    const pin = cohereDisplayPin(model.id)
    return { id: model.id, displayName: cohereDisplayName(model.id), observedAt: pin?.observedAt ?? new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...(pin ? { contextWindow: pin.contextWindow } : {}), listedLive: true }
  })
  return { rows, source: { kind: 'live', count: rows.length, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function newestCohereModel(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  return cohereCatalogueRows(env).rows[0]?.id
}

export function cohereModelFacts(id: string): { contextWindow?: number; outputMax?: number; reasoning?: boolean; images?: boolean; tools?: boolean; efforts: readonly string[] } {
  const pin = cohereDisplayPin(id)
  return {
    ...(pin ? { contextWindow: pin.contextWindow, outputMax: pin.outputMax, reasoning: pin.reasoning, images: pin.images, tools: pin.tools } : {}),
    efforts: pin?.reasoning === true ? pin.efforts : [],
  }
}
