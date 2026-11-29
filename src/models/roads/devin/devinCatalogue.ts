import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { bumpCatalogueEpoch } from '../catalogueEpoch.js'
import { catalogueTrafficVerdict } from '../catalogueGate.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { devinServerBase, markDevinSignInExpired, resolveDevinCredential, type DevinCredentialSource } from './devinAccounts.js'
import { DevinUnaryError, devinUnaryCall } from './devinClient.js'
import { decodeDevinModelConfigs, decodeDevinUserStatus, type DevinModelConfig, type DevinUserStatus } from './devinCodec.js'
import { devinQualifiedId, devinWireId } from '../../facts/pins/devinPins.js'

const MODEL_CONFIGS_PATH = '/exa.api_server_pb.ApiServerService/GetCliModelConfigs'
const USER_STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus'

function refusedCredential(error: unknown): boolean {
  return error instanceof DevinUnaryError && (error.status === 401 || error.status === 403)
}

function refusalWords(error: unknown): string {
  return refusedCredential(error) ? `Devin refused the credential (${error instanceof Error ? error.message : String(error)})` : `Devin's model list could not be read: ${error instanceof Error ? error.message : String(error)}`
}

export async function fetchDevinModels(opts: { base: string; token: string; fetchImpl?: typeof fetch }): Promise<DevinModelConfig[]> {
  return decodeDevinModelConfigs(await devinUnaryCall({ ...opts, path: MODEL_CONFIGS_PATH, identity: 'catalogue' }))
}

export async function fetchDevinUserStatus(opts: { base: string; token: string; fetchImpl?: typeof fetch }): Promise<DevinUserStatus> {
  return decodeDevinUserStatus(await devinUnaryCall({ ...opts, path: USER_STATUS_PATH, identity: 'cli' }))
}

export interface DevinCatalogueSnapshot {
  source: DevinCredentialSource
  models: DevinModelConfig[]
  status?: DevinUserStatus
  fetchedAtMs: number
  lastAttemptAtMs?: number
  lastError?: string
  credentialRefused?: true
}

const cache = new Map<string, DevinCatalogueSnapshot>()
const inFlight = new Map<string, Promise<DevinCatalogueSnapshot | null>>()

export function devinCatalogueIdentity(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  const credential = resolveDevinCredential(env)
  return credential ? `${credential.source}:${credentialFingerprint(credential.token)}:${devinServerBase(env)}` : undefined
}

export function getCachedDevinCatalogue(env: NodeJS.ProcessEnv = hostEnv()): DevinCatalogueSnapshot | null {
  const identity = devinCatalogueIdentity(env)
  return identity === undefined ? null : cache.get(identity) ?? null
}

export function devinListedModel(snapshot: DevinCatalogueSnapshot | null, id: string): DevinModelConfig | undefined {
  const wanted = devinWireId(id).toLowerCase()
  return snapshot?.models.find(row => row.uid.toLowerCase() === wanted)
}

export function refreshDevinCatalogue(opts?: { force?: boolean; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number }): Promise<DevinCatalogueSnapshot | null> {
  const env = opts?.env ?? hostEnv()
  const now = opts?.now ?? Date.now
  const credential = resolveDevinCredential(env)
  const identity = devinCatalogueIdentity(env)
  if (!credential || identity === undefined) return Promise.resolve(null)
  const cached = cache.get(identity) ?? null
  if (!catalogueTrafficVerdict('devin', env).allowed) return Promise.resolve(cached)
  const anchor = cached?.lastAttemptAtMs ?? cached?.fetchedAtMs ?? 0
  if (!opts?.force && cached && now() - anchor < 300_000) return Promise.resolve(cached)
  const running = inFlight.get(identity)
  if (running) return running
  const call = { base: devinServerBase(env), token: credential.token, ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) }
  const work = (async (): Promise<DevinCatalogueSnapshot | null> => {
    try {
      const [models, status] = await Promise.allSettled([fetchDevinModels(call), fetchDevinUserStatus(call)])
      if (models.status === 'rejected') throw models.reason
      const snapshot: DevinCatalogueSnapshot = { source: credential.source, models: models.value, ...(status.status === 'fulfilled' ? { status: status.value } : {}), fetchedAtMs: now() }
      cache.set(identity, snapshot)
      return snapshot
    } catch (error) {
      const refused = refusedCredential(error)
      const lastError = refusalWords(error).split(credential.token).join('[redacted]')
      if (refused && credential.source === 'sign-in') markDevinSignInExpired(credential.token, lastError)
      const snapshot: DevinCatalogueSnapshot = {
        source: credential.source, models: refused ? [] : cached?.models ?? [], fetchedAtMs: refused ? 0 : cached?.fetchedAtMs ?? 0,
        ...(!refused && cached?.status ? { status: cached.status } : {}), lastAttemptAtMs: now(), lastError, ...(refused ? { credentialRefused: true as const } : {}),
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
}

interface DevinCatalogueRow {
  id: string
  displayName: string
  observedAt: string
  contextWindow?: number
  listedLive: boolean
}
type DevinCatalogueSource = { kind: 'live'; count: number; fetchedAtMs: number } | { kind: 'unread' }

export function devinCatalogueRows(env: NodeJS.ProcessEnv = hostEnv()): { rows: DevinCatalogueRow[]; source: DevinCatalogueSource } {
  const snapshot = getCachedDevinCatalogue(env)
  if (!snapshot || snapshot.fetchedAtMs === 0) return { rows: [], source: { kind: 'unread' } }
  const observedAt = new Date(snapshot.fetchedAtMs).toISOString().slice(0, 10)
  const listed = [...snapshot.models].sort((a, b) => Number(b.accountDefault) - Number(a.accountDefault))
  const rows = listed.map(model => ({ id: devinQualifiedId(model.uid), displayName: model.label, observedAt, ...(model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}), listedLive: true }))
  return { rows, source: { kind: 'live', count: rows.length, fetchedAtMs: snapshot.fetchedAtMs } }
}

export function devinContextWindowFor(model: string): number | undefined {
  const window = devinListedModel(getCachedDevinCatalogue(), model)?.contextWindow
  return window !== undefined && window > 0 ? window : undefined
}

export function devinOutputMaxFor(model: string): number | undefined {
  const max = devinListedModel(getCachedDevinCatalogue(), model)?.maxOutputTokens
  return max !== undefined && max > 0 ? max : undefined
}

export function devinTakesImages(model: string): boolean {
  return devinListedModel(getCachedDevinCatalogue(), model)?.images === true
}
