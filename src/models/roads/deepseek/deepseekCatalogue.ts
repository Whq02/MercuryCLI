import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { isRankedWireEffort } from '../../facts/pins/gptPins.js'
import { getUserAgent } from '../requestHeaders.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { bumpCatalogueEpoch } from '../catalogueEpoch.js'
import { catalogueTrafficVerdict } from '../catalogueGate.js'
import { catalogueState, checkCatalogueRows, catalogueBodyJson, modelsEndpointUnreachable } from '../catalogueBody.js'
import { deepseekApiBase, resolveDeepseekApiKey } from './deepseekAccounts.js'
import {
  DEEPSEEK_DISPLAY_PINS,
  deepseekCurrentModelId,
  deepseekDisplayName,
  deepseekDisplayPin,
  type DeepseekDisplayPin,
} from '../../facts/pins/deepseekPins.js'
import { passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

const CATALOGUE_FETCH_TIMEOUT_MS = 15_000
const DEEPSEEK_CATALOGUE_TTL_MS = 5 * 60_000

export interface DeepseekLiveModel {
  id: string
  ownedBy?: string
  displayName?: string
  contextWindow?: number
  outputMax?: number
  images?: boolean
  efforts?: readonly string[]
  defaultEffort?: string
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined
}

function capacity(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}
export function decodeDeepseekModel(raw: unknown): DeepseekLiveModel | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const id = str(r.id)
  if (!id) return undefined
  const ownedBy = str(r.owned_by)
  const displayName = str(r.name) ?? str(r.display_name)
  const effort = r.effort && typeof r.effort === 'object' ? r.effort as Record<string, unknown> : undefined
  const levels = effort?.supported_levels
  const efforts = Array.isArray(levels) && levels.every(level => typeof level === 'string')
    ? [...new Set(levels.filter(level => level !== 'none' && isRankedWireEffort(level)))]
    : undefined
  const defaultEffort = str(effort?.default_level)
  const contextWindow = capacity(r.context_window)
  const outputMax = capacity(r.max_output_tokens)
  const images = Array.isArray(r.input_modalities) && r.input_modalities.every(value => typeof value === 'string')
    ? r.input_modalities.includes('image')
    : undefined
  return {
    id: id.trim(),
    ...(ownedBy !== undefined ? { ownedBy } : {}),
    ...(displayName !== undefined ? { displayName: displayName.trim() } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(outputMax !== undefined ? { outputMax } : {}),
    ...(images !== undefined ? { images } : {}),
    ...(efforts !== undefined ? { efforts } : {}),
    ...(defaultEffort && efforts?.includes(defaultEffort) ? { defaultEffort } : {}),
  }
}

export async function fetchDeepseekLiveModels(opts: {
  baseUrl: string
  key: string
  fetchImpl?: typeof fetch
}): Promise<{ models: DeepseekLiveModel[]; fetchedAtMs: number }> {
  const fetchImpl = opts.fetchImpl ?? getApiFetch()
  const proxyOptions = opts.fetchImpl ? {} : getProxyFetchOptions()
  let response: Response
  try {
    response = await fetchWithProviderDeadline(fetchImpl, 'deepseek', CATALOGUE_FETCH_TIMEOUT_MS, `${opts.baseUrl}/models`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${opts.key}`,
        'user-agent': getUserAgent(),
      },
      ...(proxyOptions as Record<string, unknown>),
    } as RequestInit)
  } catch (error) {
    throw modelsEndpointUnreachable(error) ?? error
  }
  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403
        ? `deepseek models endpoint refused the credential (HTTP ${response.status})`
        : `deepseek models endpoint returned HTTP ${response.status}`,
    )
  }
  const parsed = (await catalogueBodyJson(response)) as Record<string, unknown>
  const data = Array.isArray(parsed?.data) ? parsed.data : []
  const models: DeepseekLiveModel[] = []
  for (const raw of data) {
    const model = decodeDeepseekModel(raw)
    if (model) models.push(model)
  }
  checkCatalogueRows('deepseek', parsed?.data, models)
  return { models, fetchedAtMs: Date.now() }
}

export interface DeepseekCatalogueSnapshot {
  keySource: 'env' | 'stored'
  models: DeepseekLiveModel[]
  fetchedAtMs: number
  lastAttemptAtMs?: number
  lastError?: string
}

const catalogueCache = new Map<string, DeepseekCatalogueSnapshot>()
const catalogueInFlight = new Map<string, Promise<DeepseekCatalogueSnapshot | null>>()

function catalogueIdentity(env: NodeJS.ProcessEnv): string {
  const key = resolveDeepseekApiKey(env)
  if (!key) return 'none'
  return `${key.source}:${credentialFingerprint(key.key)}:${deepseekApiBase(env)}`
}

export function getCachedDeepseekCatalogue(env: NodeJS.ProcessEnv = hostEnv()): DeepseekCatalogueSnapshot | null {
  if (!resolveDeepseekApiKey(env)) return null
  return catalogueCache.get(catalogueIdentity(env)) ?? null
}

export function deepseekLiveModel(id: string, env: NodeJS.ProcessEnv = hostEnv()): DeepseekLiveModel | undefined {
  const current = deepseekCurrentModelId(id.trim().toLowerCase())
  return getCachedDeepseekCatalogue(env)?.models.find(model => deepseekCurrentModelId(model.id.trim().toLowerCase()) === current)
}

export function deepseekModelFacts(id: string): DeepseekLiveModel | undefined {
  const live = deepseekLiveModel(id)
  const pin = deepseekDisplayPin(id)
  return live ? { ...pin, ...live } : pin
}
const EMPTY_LIVE_IDS: ReadonlySet<string> = new Set<string>()
const liveIdSets = new WeakMap<DeepseekCatalogueSnapshot, ReadonlySet<string>>()

export function cachedLiveIds(env: NodeJS.ProcessEnv = hostEnv()): ReadonlySet<string> {
  if (catalogueCache.size === 0) return EMPTY_LIVE_IDS
  const snapshot = getCachedDeepseekCatalogue(env)
  if (!snapshot || snapshot.fetchedAtMs === 0 || snapshot.models.length === 0) return EMPTY_LIVE_IDS
  let ids = liveIdSets.get(snapshot)
  if (ids === undefined) {
    ids = new Set(snapshot.models.map(m => deepseekCurrentModelId(m.id.trim().toLowerCase())))
    liveIdSets.set(snapshot, ids)
  }
  return ids
}

function nothingUsable(snapshot: DeepseekCatalogueSnapshot | null): boolean {
  return snapshot === null || (snapshot.models.length === 0 && snapshot.lastError !== undefined)
}

export function refreshDeepseekCatalogue(opts?: {
  force?: boolean
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  now?: () => number
}): Promise<DeepseekCatalogueSnapshot | null> {
  const env = opts?.env ?? hostEnv()
  const now = opts?.now ?? Date.now
  const key = resolveDeepseekApiKey(env)
  const identity = catalogueIdentity(env)
  const cached = key ? (catalogueCache.get(identity) ?? null) : null
  if (!key || !catalogueTrafficVerdict('deepseek', env).allowed) {
    return Promise.resolve(cached)
  }
  const anchor = cached?.lastAttemptAtMs ?? cached?.fetchedAtMs ?? 0
  if (!opts?.force && cached && now() - anchor < DEEPSEEK_CATALOGUE_TTL_MS) return Promise.resolve(cached)
  const existing = catalogueInFlight.get(identity)
  if (existing) return existing
  const work = (async (): Promise<DeepseekCatalogueSnapshot | null> => {
    try {
      const result = await fetchDeepseekLiveModels({
        baseUrl: deepseekApiBase(env),
        key: key.key,
        ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      })
      const snapshot: DeepseekCatalogueSnapshot = { keySource: key.source, models: result.models, fetchedAtMs: now() }
      catalogueCache.set(identity, snapshot)
      return snapshot
    } catch (error) {
      const snapshot: DeepseekCatalogueSnapshot = {
        keySource: key.source,
        models: cached?.models ?? [],
        fetchedAtMs: cached?.fetchedAtMs ?? 0,
        lastAttemptAtMs: now(),
        lastError: error instanceof Error ? error.message : String(error),
      }
      catalogueCache.set(identity, snapshot)
      return snapshot
    } finally {
      catalogueInFlight.delete(identity)
      bumpCatalogueEpoch()
    }
  })()
  catalogueInFlight.set(identity, work)
  return work
}

export function kickDeepseekCatalogue(opts?: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }): boolean {
  const env = opts?.env ?? hostEnv()
  if (!catalogueTrafficVerdict('deepseek', env).allowed) return false
  if (!nothingUsable(getCachedDeepseekCatalogue(env))) return false
  void refreshDeepseekCatalogue({ env, ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) }).catch(passedOverAs(null))
  return true
}

export interface DeepseekCatalogueRow extends DeepseekLiveModel {
  displayName: string
  observedAt: string
  listedLive: boolean
}

export type DeepseekCatalogueSource =
  | { kind: 'live'; count: number; fetchedAtMs: number }
  | { kind: 'pin'; observedAt: string }

function pinRow(pin: DeepseekDisplayPin, listedLive: boolean): DeepseekCatalogueRow {
  return {
    id: pin.id,
    displayName: pin.displayName,
    observedAt: pin.observedAt,
    ...(pin.contextWindow !== undefined ? { contextWindow: pin.contextWindow } : {}),
    ...(pin.outputMax !== undefined ? { outputMax: pin.outputMax } : {}),
    ...(pin.images !== undefined ? { images: pin.images } : {}),
    listedLive,
  }
}

function dateOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function deepseekCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): {
  rows: DeepseekCatalogueRow[]
  source: DeepseekCatalogueSource
} {
  const snapshot = getCachedDeepseekCatalogue(env)
  const state = catalogueState(snapshot)
  if (!snapshot || state === 'pins' || state === 'unread') {
    return {
      rows: DEEPSEEK_DISPLAY_PINS.map(pin => pinRow(pin, false)),
      source: { kind: 'pin', observedAt: DEEPSEEK_DISPLAY_PINS[0]?.observedAt ?? '' },
    }
  }
  const listed = new Set(snapshot.models.map(m => deepseekCurrentModelId(m.id.trim().toLowerCase())))
  const rows: DeepseekCatalogueRow[] = DEEPSEEK_DISPLAY_PINS.filter(pin => listed.has(pin.id)).map(pin => {
    const live = deepseekLiveModel(pin.id, env)!
    const hasFacts = live.displayName !== undefined || live.contextWindow !== undefined || live.outputMax !== undefined || live.images !== undefined
    return { ...pinRow(pin, true), ...live, id: pin.id, observedAt: hasFacts ? dateOf(snapshot.fetchedAtMs) : pin.observedAt }
  })
  const taken = new Set(rows.map(row => row.id))
  for (const model of snapshot.models) {
    const id = deepseekCurrentModelId(model.id.trim().toLowerCase())
    if (taken.has(id)) continue
    taken.add(id)
    rows.push({ ...model, id, displayName: model.displayName ?? deepseekDisplayName(id), observedAt: dateOf(snapshot.fetchedAtMs), listedLive: true })
  }
  return { rows, source: { kind: 'live', count: rows.length, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function deepseekCatalogueSourceWords(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  const { source } = deepseekCatalogueRows(env)
  if (source.kind !== 'live') return undefined
  return `${source.count} ${source.count === 1 ? 'model' : 'models'} live`
}

export function __resetDeepseekCatalogueForTest(): void {
  catalogueCache.clear()
  catalogueInFlight.clear()
}
