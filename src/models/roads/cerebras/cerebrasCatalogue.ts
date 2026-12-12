import { catalogueState, checkCatalogueRows } from '../catalogueBody.js'
import { compatRoadCatalogue, fetchRoadModelsBody, type CompatRoadSnapshot } from '../openaicompat/compatRoadCatalogue.js'
import { cerebrasApiBase, resolveCerebrasApiKey } from './cerebrasAccounts.js'
import { CEREBRAS_DISPLAY_PINS, CEREBRAS_OBSERVED_AT, isCerebrasTextModelId, cerebrasDisplayName, cerebrasDisplayPin, cerebrasWireId, cerebrasQualifiedId } from '../../facts/pins/cerebrasPins.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

interface CerebrasLiveModel {
  id: string
  created: number
  ownedBy?: string
  contextWindow?: number
  outputMax?: number
}

function decodeCerebrasModel(raw: unknown): CerebrasLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const row = raw as Record<string, unknown>
  if (typeof row.id !== 'string' || !isCerebrasTextModelId(row.id)) return undefined
  const created = typeof row.created === 'number' && Number.isFinite(row.created) && row.created >= 0 ? row.created : 0
  const limits = row.limits && typeof row.limits === 'object' ? row.limits as Record<string, unknown> : undefined
  const contextWindow = limits?.max_context_length
  const outputMax = limits?.max_completion_tokens
  return {
    id: row.id.trim(), created,
    ...(typeof row.owned_by === 'string' ? { ownedBy: row.owned_by } : {}),
    ...(typeof contextWindow === 'number' && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    ...(typeof outputMax === 'number' && Number.isSafeInteger(outputMax) && outputMax > 0 ? { outputMax } : {}),
  }
}

export class CerebrasCatalogueHttpError extends Error {
  constructor(readonly status: number) {
    super(status === 401 || status === 403 ? `Cerebras models endpoint refused the credential (HTTP ${status})` : `Cerebras models endpoint returned HTTP ${status}`)
  }
}

export async function fetchCerebrasLiveModels(opts: { baseUrl: string; key: string; fetchImpl?: typeof fetch }): Promise<{ models: CerebrasLiveModel[]; otherLines: number; fetchedAtMs: number }> {
  const parsed = await fetchRoadModelsBody('cerebras', CerebrasCatalogueHttpError, opts) as Record<string, unknown>
  if (!Array.isArray(parsed?.data)) throw new Error('Cerebras models endpoint returned no data array')
  const seen = new Set<string>()
  const models: CerebrasLiveModel[] = []
  let otherLines = 0
  for (const raw of parsed.data) {
    const model = decodeCerebrasModel(raw)
    if (!model) { otherLines++; continue }
    if (seen.has(model.id.toLowerCase())) continue
    seen.add(model.id.toLowerCase())
    models.push(model)
  }
  const pinRank = (id: string): number => {
    const index = CEREBRAS_DISPLAY_PINS.findIndex(pin => pin.id === id.toLowerCase())
    return index === -1 ? CEREBRAS_DISPLAY_PINS.length : index
  }
  models.sort((a, b) => pinRank(a.id) - pinRank(b.id) || b.created - a.created || a.id.localeCompare(b.id))
  checkCatalogueRows('cerebras', parsed?.data, models)
  return { models, otherLines, fetchedAtMs: Date.now() }
}

export type CerebrasCatalogueSnapshot = CompatRoadSnapshot<CerebrasLiveModel, 'otherLines'>

const road = compatRoadCatalogue({
  lane: 'cerebras', apiBase: cerebrasApiBase, resolveApiKey: resolveCerebrasApiKey, fetchLive: fetchCerebrasLiveModels, refusal: CerebrasCatalogueHttpError, tally: 'otherLines',
})

export const getCachedCerebrasCatalogue = road.getCached
export const refreshCerebrasCatalogue = road.refresh

export function cerebrasListedModel(snapshot: CerebrasCatalogueSnapshot | null, id: string): CerebrasLiveModel | undefined {
  const wanted = cerebrasWireId(id).toLowerCase()
  return snapshot?.models.find(row => row.id.toLowerCase() === wanted)
}

interface CerebrasCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
type CerebrasCatalogueSource = { kind: 'live'; count: number; otherLines: number; fetchedAtMs: number } | { kind: 'pins' } | { kind: 'unread' }

function cerebrasPinRows(): CerebrasCatalogueRow[] {
  return CEREBRAS_DISPLAY_PINS.map(pin => ({ id: cerebrasQualifiedId(pin.id), displayName: pin.displayName, observedAt: CEREBRAS_OBSERVED_AT, contextWindow: pin.contextWindow, listedLive: false }))
}

export function cerebrasCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: CerebrasCatalogueRow[]; source: CerebrasCatalogueSource } {
  const snapshot = getCachedCerebrasCatalogue(env)
  const state = catalogueState(snapshot)
  if (!snapshot || state === 'unread') return { rows: [], source: { kind: 'unread' } }
  if (state === 'pins') return { rows: cerebrasPinRows(), source: { kind: 'pins' } }
  const rows = snapshot.models.map(model => {
    const pin = cerebrasDisplayPin(model.id)
    return { id: cerebrasQualifiedId(model.id), displayName: cerebrasDisplayName(model.id), observedAt: (pin ? CEREBRAS_OBSERVED_AT : undefined) ?? new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10),
      ...((model.contextWindow ?? pin?.contextWindow) !== undefined ? { contextWindow: model.contextWindow ?? pin?.contextWindow } : {}), listedLive: true }
  })
  return { rows, source: { kind: 'live', count: rows.length, otherLines: snapshot.otherLines, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function cerebrasCatalogueSourceWords(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  const snapshot = getCachedCerebrasCatalogue(env)
  const { source } = cerebrasCatalogueRows(env)
  if (source.kind === 'pins') return `pinned list — ${snapshot?.lastError ? `the live list could not be read: ${snapshot.lastError}` : 'the live list returned no text models'}`
  if (snapshot?.lastError) return snapshot.lastError
  return source.kind === 'live' ? `${source.count} text ${source.count === 1 ? 'model' : 'models'} live${source.otherLines > 0 ? ` · ${source.otherLines} of other lines not listed` : ''}` : undefined
}

export function cerebrasContextWindowFor(model: string): number | undefined {
  return cerebrasListedModel(getCachedCerebrasCatalogue(), model)?.contextWindow ?? cerebrasDisplayPin(model)?.contextWindow
}

export function cerebrasOutputMaxFor(model: string): number | undefined {
  return cerebrasListedModel(getCachedCerebrasCatalogue(), model)?.outputMax ?? cerebrasDisplayPin(model)?.outputMax
}
