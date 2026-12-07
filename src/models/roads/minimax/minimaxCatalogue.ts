import { compatRoadCatalogue, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getUserAgent } from '../requestHeaders.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { minimaxApiBase, resolveMinimaxApiKey } from './minimaxAccounts.js'
import { MINIMAX_DISPLAY_PINS, isMinimaxTextModelId, minimaxDisplayName, minimaxDisplayPin, type MinimaxThinkingDial } from '../../facts/pins/minimaxPins.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export interface MinimaxLiveModel {
  id: string
  created: number
  ownedBy?: string
}

export function decodeMinimaxModel(raw: unknown): MinimaxLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || !isMinimaxTextModelId(row.id)) return undefined
  const created = typeof row.created === 'number' && Number.isFinite(row.created) && row.created >= 0 ? row.created : 0
  return { id: row.id.trim(), created, ...(typeof row.owned_by === 'string' ? { ownedBy: row.owned_by } : {}) }
}

export class MinimaxCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `MiniMax models endpoint refused the credential (HTTP ${status})` : `MiniMax models endpoint returned HTTP ${status}`)
  }
}

export function minimaxBaseRespFailure(body: unknown): { code: number; message: string } | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const base = (body as Record<string, unknown>).base_resp
  if (typeof base !== 'object' || base === null) return undefined
  const code = (base as Record<string, unknown>).status_code
  if (typeof code !== 'number' || !Number.isFinite(code) || code === 0) return undefined
  const message = (base as Record<string, unknown>).status_msg
  return { code, message: typeof message === 'string' && message !== '' ? message : `MiniMax status ${code}` }
}

const MINIMAX_AUTH_CODES: ReadonlySet<number> = new Set([1004, 2049])
const MINIMAX_OTHER_GROUP = /not match group/i

export function minimaxPlanAnswerVerdict(vendor: { code: number; message: string } | undefined): 'refused' | 'other-group' | undefined {
  if (!vendor || !MINIMAX_AUTH_CODES.has(vendor.code)) return undefined
  return vendor.code === 1004 && MINIMAX_OTHER_GROUP.test(vendor.message) ? 'other-group' : 'refused'
}

export async function fetchMinimaxLiveModels(opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<{ models: MinimaxLiveModel[]; otherLines: number; fetchedAtMs: number }> {
  let response: Response
  try {
    response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), 'minimax', 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${opts.key}`, 'user-agent': getUserAgent() },
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) throw new MinimaxCatalogueHttpError(response.status)
  const parsed = await catalogueBodyJson(response) as Record<string, unknown>
  const refused = minimaxBaseRespFailure(parsed)
  if (refused) throw new MinimaxCatalogueHttpError(MINIMAX_AUTH_CODES.has(refused.code) ? 401 : 502)
  if (!Array.isArray(parsed?.data)) throw new Error('MiniMax models endpoint returned no data array')
  const seen = new Set<string>()
  const models: MinimaxLiveModel[] = []
  let otherLines = 0
  for (const raw of parsed.data) {
    const model = decodeMinimaxModel(raw)
    if (!model) { otherLines++; continue }
    if (seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  const pinRank = (id: string): number => {
    const index = MINIMAX_DISPLAY_PINS.findIndex(pin => pin.id === id.toLowerCase())
    return index === -1 ? MINIMAX_DISPLAY_PINS.length : index
  }
  models.sort((a, b) => pinRank(a.id) - pinRank(b.id) || b.created - a.created || a.id.localeCompare(b.id))
  return { models, otherLines, fetchedAtMs: Date.now() }
}

export type MinimaxCatalogueSnapshot = CompatRoadSnapshot<MinimaxLiveModel, 'otherLines'>

const road = compatRoadCatalogue({
  lane: 'minimax', apiBase: minimaxApiBase, resolveApiKey: resolveMinimaxApiKey, fetchLive: fetchMinimaxLiveModels, refusal: MinimaxCatalogueHttpError, tally: 'otherLines',
})

export const getCachedMinimaxCatalogue = road.getCached
export const refreshMinimaxCatalogue = road.refresh
export const cachedLiveIds = road.liveIds
export const __resetMinimaxCatalogueForTest = road.reset

export function minimaxListedModel(snapshot: MinimaxCatalogueSnapshot | null, id: string): MinimaxLiveModel | undefined {
  const wanted = id.trim().toLowerCase()
  return snapshot?.models.find(row => row.id.toLowerCase() === wanted)
}

export interface MinimaxCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
export type MinimaxCatalogueSource = { kind: 'live'; count: number; otherLines: number; fetchedAtMs: number } | { kind: 'pins' } | { kind: 'unread' }

export function minimaxPinRows(): MinimaxCatalogueRow[] {
  return MINIMAX_DISPLAY_PINS.map(pin => ({ id: pin.wireId, displayName: pin.displayName, observedAt: pin.observedAt, contextWindow: pin.contextWindow, listedLive: false }))
}

export function minimaxCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: MinimaxCatalogueRow[]; source: MinimaxCatalogueSource } {
  const snapshot = getCachedMinimaxCatalogue(env)
  if (!snapshot) return { rows: [], source: { kind: 'unread' } }
  if (snapshot.models.length === 0) return !snapshot.lastError?.includes('refused the credential') && (snapshot.fetchedAtMs > 0 || Boolean(snapshot.lastError)) ? { rows: minimaxPinRows(), source: { kind: 'pins' } } : { rows: [], source: { kind: 'unread' } }
  const rows = snapshot.models.map(model => {
    const pin = minimaxDisplayPin(model.id)
    return { id: model.id, displayName: minimaxDisplayName(model.id), observedAt: pin?.observedAt ?? new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...(pin ? { contextWindow: pin.contextWindow } : {}), listedLive: true }
  })
  return { rows, source: { kind: 'live', count: rows.length, otherLines: snapshot.otherLines, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function newestMinimaxModel(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  return minimaxCatalogueRows(env).rows[0]?.id
}

export function minimaxWireId(model: string, env: NodeJS.ProcessEnv = hostEnv()): string {
  const asked = model.trim().replace(/\[(?:[0-9]+m|served)\]/gi, '')
  return minimaxListedModel(getCachedMinimaxCatalogue(env), asked)?.id ?? minimaxDisplayPin(asked)?.wireId ?? asked
}

export function minimaxModelFacts(id: string): { contextWindow?: number; outputMax?: number; thinking: MinimaxThinkingDial | undefined; images?: boolean; tools?: boolean; efforts: readonly string[] } {
  const pin = minimaxDisplayPin(id)
  return {
    ...(pin ? { contextWindow: pin.contextWindow, outputMax: pin.outputMax, images: pin.images, tools: pin.tools } : {}),
    thinking: pin?.thinking,
    efforts: pin?.efforts ?? [],
  }
}
