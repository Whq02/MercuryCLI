import { createHash } from 'node:crypto'
import { boxEndpointNotice } from '../../hosting/boxService.js'
import { readHostRecord } from '../../hosting/store.js'
import { sleepingHostReading } from '../../hosting/wake.js'
import { bumpCatalogueEpoch } from '../catalogueEpoch.js'
import { catalogueTrafficVerdict } from '../catalogueGate.js'
import { configuredCompatEndpoints, compatModelEndpoint, isCompatEndpointCredentialed, resolveCompatApiKey, type CompatEndpoint } from './compatAccounts.js'
import { inspectCompatServer, type CompatServerReading } from './compatProbe.js'
import { keyHostById, keyHostModel, keyHostSkips, type KeyHost } from '../../hosts/keyHost.js'
import { endedWords } from '../../sign-in/slot/words.js'
import { signInReading, signInSeeds, wiredSignIn } from '../../sign-in/slot/road.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

interface CompatCatalogue extends CompatServerReading {
  fetchedAtMs: number
  attemptedAtMs: number
  error?: string
}
const cache = new Map<string, CompatCatalogue>()
const inFlight = new Map<string, Promise<CompatCatalogue>>()

function identity(endpoint: CompatEndpoint, env: NodeJS.ProcessEnv): string {
  const key = resolveCompatApiKey(env, endpoint.name)
  return createHash('sha256').update(JSON.stringify([endpoint.name, endpoint.baseUrl, endpoint.headers, endpoint.dialect, key?.since === undefined ? key?.key : { signedInSince: key.since }])).digest('hex')
}

export function cachedCompatCatalogue(endpoint: CompatEndpoint, env: NodeJS.ProcessEnv = hostEnv()): CompatCatalogue | undefined {
  return cache.get(identity(endpoint, env))
}

function keyHostOf(endpoint: CompatEndpoint): KeyHost | undefined {
  return endpoint.builtIn ? keyHostById(endpoint.name) : undefined
}

function keyHostReading(host: KeyHost, reading: CompatServerReading): CompatServerReading {
  const listed = reading.models.filter(id => !keyHostSkips(host, id))
  const contextWindows = { ...reading.contextWindows }
  const efforts = { ...reading.efforts }
  const capabilities = { ...reading.capabilities }
  for (const model of host.models) {
    if (model.contextWindow !== undefined && contextWindows[model.id] === undefined) contextWindows[model.id] = model.contextWindow
    if (model.efforts !== undefined && efforts[model.id] === undefined) efforts[model.id] = [...model.efforts]
    if (model.images !== undefined && capabilities[model.id]?.images === undefined) capabilities[model.id] = { ...capabilities[model.id], images: model.images }
  }
  return { ...reading, models: listed.length > 0 ? listed : host.models.map(model => model.id), contextWindows, efforts, capabilities }
}

function builtInSeeds(endpoint: CompatEndpoint): CompatServerReading | undefined {
  if (!endpoint.builtIn) return undefined
  const host = keyHostById(endpoint.name)
  if (host !== undefined) return keyHostReading(host, { models: [], contextWindows: {} })
  const signIn = wiredSignIn(endpoint.name)
  return signIn === undefined ? undefined : signInSeeds(signIn)
}

export function compatEndpointModelIds(endpoint: CompatEndpoint, env: NodeJS.ProcessEnv = hostEnv()): string[] {
  if (endpoint.models.length > 0) return endpoint.models
  const cached = cachedCompatCatalogue(endpoint, env)
  return cached?.models ?? builtInSeeds(endpoint)?.models ?? []
}

export function compatContextWindowFor(model: string): number | undefined {
  const resolved = compatModelEndpoint(model)
  if (!resolved) return undefined
  const host = keyHostOf(resolved.endpoint)
  return cachedCompatCatalogue(resolved.endpoint)?.contextWindows[resolved.wireId] ?? (host ? keyHostModel(host, resolved.wireId)?.contextWindow : builtInSeeds(resolved.endpoint)?.contextWindows[resolved.wireId])
}

export function rememberCompatCatalogue(endpoint: CompatEndpoint, reading: CompatServerReading): void {
  cache.set(identity(endpoint, hostEnv()), { ...reading, fetchedAtMs: Date.now(), attemptedAtMs: Date.now() })
  bumpCatalogueEpoch()
}

export async function refreshCompatCatalogues(opts: { force?: boolean; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; name?: string; signal?: AbortSignal } = {}): Promise<void> {
  const env = opts.env ?? hostEnv()
  await Promise.all(configuredCompatEndpoints(env).map(async endpoint => {
    if (!endpoint.named || (opts.name !== undefined && endpoint.name !== opts.name) || !catalogueTrafficVerdict('openai-compat', env).allowed) return
    const id = identity(endpoint, env)
    const fromRecipe = sleepingHostReading(endpoint)
    if (fromRecipe) { if (!cache.has(id)) { cache.set(id, { ...fromRecipe, fetchedAtMs: Date.now(), attemptedAtMs: Date.now() }); bumpCatalogueEpoch() } return }
    const cached = cache.get(id)
    if (!opts.force && cached && Date.now() - cached.attemptedAtMs < 300_000) return
    const pending = inFlight.get(id)
    if (pending) { await pending; return }
    const key = resolveCompatApiKey(env, endpoint.name)?.key
    const host = keyHostOf(endpoint)
    const work = (async (): Promise<CompatCatalogue> => {
      try {
        const signIn = host === undefined && endpoint.builtIn ? wiredSignIn(endpoint.name) : undefined
        const listed = signIn !== undefined
          ? await signInReading(signIn, { ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.signal ? { signal: opts.signal } : {}) })
          : host !== undefined && !host.liveList ? { models: [], contextWindows: {} } : await inspectCompatServer(endpoint, { key, fetchImpl: opts.fetchImpl, signal: opts.signal })
        const reading = host === undefined ? listed : keyHostReading(host, listed)
        const result = { ...reading, fetchedAtMs: Date.now(), attemptedAtMs: Date.now() }
        cache.set(id, result)
        return result
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        const standing: CompatServerReading = builtInSeeds(endpoint) ?? { models: [], contextWindows: {} }
        const result = { ...standing, fetchedAtMs: 0, attemptedAtMs: Date.now(), error: key ? detail.split(key).join('[redacted]') : detail }
        cache.set(id, result)
        return result
      } finally {
        inFlight.delete(id)
        bumpCatalogueEpoch()
      }
    })()
    inFlight.set(id, work)
    await work
  }))
}

export function compatEndpointPodTerminated(endpoint: CompatEndpoint): boolean {
  return Boolean(endpoint.hostPodId && !readHostRecord(endpoint.hostPodId))
}

export function compatCatalogueStatusWords(endpoint: CompatEndpoint): string {
  if (compatEndpointPodTerminated(endpoint)) return `${endpoint.label} · pod terminated — /llmhost rents again`
  const snapshot = cachedCompatCatalogue(endpoint)
  if (endpoint.builtIn) {
    if (snapshot?.error) return `${endpoint.label} · ${new URL(endpoint.baseUrl).host} did not list its models (${snapshot.error}) — ↵ retries · /logins compat/${endpoint.name} ${wiredSignIn(endpoint.name) ? 'signs in again' : 'replaces the key'}`
    return `${endpoint.label} · ${snapshot ? 'no models listed' : 'reading models'} — ↵ retries`
  }
  if (snapshot?.error) return `${endpoint.label} · server at ${new URL(endpoint.baseUrl).host} not answering (${snapshot.error}) — ↵ retries · /llmhost checks it`
  return `${endpoint.label} · ${snapshot ? 'no models listed' : 'reading models'} — ↵ retries · /llmhost checks it`
}

export function namedCompatModelOptions(): import('../../catalogue/modelOptions.js').ModelOption[] {
  const endpoints = configuredCompatEndpoints().filter(endpoint => endpoint.named)
  if (endpoints.length === 0) return []
  void refreshCompatCatalogues()
  return endpoints.flatMap(endpoint => {
    const models = compatEndpointModelIds(endpoint)
    const group = endpoint.builtIn ? endpoint.label : `Custom endpoint · ${endpoint.label} (${endpoint.name})`
    const snapshot = cachedCompatCatalogue(endpoint)
    const credentialed = isCompatEndpointCredentialed(endpoint)
    const boxNotice = boxEndpointNotice(endpoint.name, endpoint.baseUrl, Boolean(snapshot?.error))
    const ended = !credentialed && endpoint.builtIn ? wiredSignIn(endpoint.name) : undefined
    if (ended !== undefined) return [{ value: `__mercury_connect__:compat/${endpoint.name}`, label: `${endpoint.label} · ended, sign in again — /logins compat/${endpoint.name}`, group, description: endedWords(ended) }]
    if (!credentialed) return [{ value: `__mercury_connect__:compat/${endpoint.name}`, label: `${endpoint.label} · needs a key — /logins compat/${endpoint.name}`, group, description: `The endpoint '${endpoint.name}' needs a key: /logins compat/${endpoint.name}` }]
    const unlisted = endpoint.builtIn && snapshot?.error && models.length > 0 ? `${new URL(endpoint.baseUrl).host} did not list its models (${snapshot.error}); these come with Mercury` : undefined
    const unavailable = Boolean((snapshot?.error && unlisted === undefined) || compatEndpointPodTerminated(endpoint))
    return models.length && !unavailable ? models.map(id => ({
      value: `compat/${endpoint.name}/${id}`,
      label: id,
      description: unlisted ?? (resolveCompatApiKey(hostEnv(), endpoint.name) ? '' : 'no key (local/auth-free endpoint)'),
      group,
      ...(boxNotice ? { unavailable: boxNotice } : {}),
    })) : [{
      value: `__mercury_connect__:compat/${endpoint.name}`, label: boxNotice ?? compatCatalogueStatusWords(endpoint), group,
      description: boxNotice ?? compatCatalogueStatusWords(endpoint),
    }]
  })
}
