import { compatRoadCatalogue, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getUserAgent } from '../requestHeaders.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { mistralApiBase, resolveMistralApiKey } from './mistralAccounts.js'
import { MISTRAL_DISPLAY_PINS, isMistralChatModelId, mistralDisplayName, mistralDisplayPin } from '../../facts/pins/mistralPins.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export interface MistralLiveModel {
  id: string
  created: number
  aliases: string[]
  contextWindow?: number
  reasoning?: boolean
  vision?: boolean
  tools?: boolean
  deprecation?: string
}

export function decodeMistralModel(raw: unknown): MistralLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || !isMistralChatModelId(row.id)) return undefined
  const capabilities = typeof row.capabilities === 'object' && row.capabilities !== null ? row.capabilities as Record<string, unknown> : {}
  if (capabilities.completion_chat === false) return undefined
  const created = typeof row.created === 'number' && Number.isFinite(row.created) && row.created >= 0 ? row.created : 0
  const aliases = Array.isArray(row.aliases) ? row.aliases.filter((alias): alias is string => typeof alias === 'string' && alias.trim() !== '').map(alias => alias.trim()) : []
  const context = row.max_context_length
  return {
    id: row.id.trim(), created, aliases,
    ...(typeof context === 'number' && Number.isFinite(context) && context > 0 ? { contextWindow: Math.floor(context) } : {}),
    ...(typeof capabilities.reasoning === 'boolean' ? { reasoning: capabilities.reasoning } : {}),
    ...(typeof capabilities.vision === 'boolean' ? { vision: capabilities.vision } : {}),
    ...(typeof capabilities.function_calling === 'boolean' ? { tools: capabilities.function_calling } : {}),
    ...(typeof row.deprecation === 'string' && row.deprecation.trim() !== '' ? { deprecation: row.deprecation.trim() } : {}),
  }
}

export class MistralCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `Mistral models endpoint refused the credential (HTTP ${status})` : `Mistral models endpoint returned HTTP ${status}`)
  }
}

export async function fetchMistralLiveModels(opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<{ models: MistralLiveModel[]; fetchedAtMs: number }> {
  let response: Response
  try {
    response = await fetchWithProviderDeadline(opts.fetchImpl ?? getApiFetch(), 'mistral', 15_000, `${opts.baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${opts.key}`, 'user-agent': getUserAgent() },
      ...(opts.fetchImpl ? {} : getProxyFetchOptions()),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) throw new MistralCatalogueHttpError(response.status)
  const parsed = await catalogueBodyJson(response) as Record<string, unknown>
  if (!Array.isArray(parsed?.data)) throw new Error('Mistral models endpoint returned no data array')
  const seen = new Set<string>()
  const models: MistralLiveModel[] = []
  for (const raw of parsed.data) {
    const model = decodeMistralModel(raw)
    if (!model || seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  const pinRank = (id: string): number => {
    const index = MISTRAL_DISPLAY_PINS.findIndex(pin => pin.id === id.toLowerCase() || pin.aliases.includes(id.toLowerCase()))
    return index === -1 ? MISTRAL_DISPLAY_PINS.length : index
  }
  models.sort((a, b) => pinRank(a.id) - pinRank(b.id) || b.created - a.created || a.id.localeCompare(b.id))
  return { models, fetchedAtMs: Date.now() }
}

export type MistralCatalogueSnapshot = CompatRoadSnapshot<MistralLiveModel>

const road = compatRoadCatalogue({
  lane: 'mistral', apiBase: mistralApiBase, resolveApiKey: resolveMistralApiKey, fetchLive: fetchMistralLiveModels, refusal: MistralCatalogueHttpError,
  liveIds: snapshot => snapshot.models.flatMap(row => [row.id.toLowerCase(), ...row.aliases.map(alias => alias.toLowerCase())]),
})

export const getCachedMistralCatalogue = road.getCached
export const refreshMistralCatalogue = road.refresh
export const cachedLiveIds = road.liveIds
export const __resetMistralCatalogueForTest = road.reset

export function mistralListedModel(snapshot: MistralCatalogueSnapshot | null, id: string): MistralLiveModel | undefined {
  const wanted = id.trim().toLowerCase()
  return snapshot?.models.find(row => row.id.toLowerCase() === wanted || row.aliases.some(alias => alias.toLowerCase() === wanted))
}

export interface MistralCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
export type MistralCatalogueSource = { kind: 'live'; count: number; fetchedAtMs: number } | { kind: 'unread' }

export function mistralCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: MistralCatalogueRow[]; source: MistralCatalogueSource } {
  const snapshot = getCachedMistralCatalogue(env)
  if (!snapshot?.fetchedAtMs) return { rows: [], source: { kind: 'unread' } }
  const rows = snapshot.models.filter(model => model.deprecation === undefined).map(model => {
    const pin = mistralDisplayPin(model.id)
    const contextWindow = model.contextWindow ?? pin?.contextWindow
    return { id: model.id, displayName: mistralDisplayName(model.id), observedAt: pin?.observedAt ?? new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...(contextWindow !== undefined ? { contextWindow } : {}), listedLive: true }
  })
  return { rows, source: { kind: 'live', count: rows.length, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function newestMistralModel(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  return mistralCatalogueRows(env).rows[0]?.id
}

export function mistralModelFacts(id: string, env: NodeJS.ProcessEnv = hostEnv()): { contextWindow?: number; reasoning?: boolean; images?: boolean; tools?: boolean; efforts: readonly string[] } {
  const pin = mistralDisplayPin(id)
  const live = mistralListedModel(getCachedMistralCatalogue(env), id)
  const reasoning = live?.reasoning ?? pin?.reasoning
  const contextWindow = live?.contextWindow ?? pin?.contextWindow
  return {
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...((live?.vision ?? pin?.images) !== undefined ? { images: live?.vision ?? pin?.images } : {}),
    ...((live?.tools ?? pin?.tools) !== undefined ? { tools: live?.tools ?? pin?.tools } : {}),
    efforts: reasoning === true ? pin?.efforts ?? ['none', 'high'] : [],
  }
}
