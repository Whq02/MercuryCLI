import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { COMPAT_ENDPOINT_NAME } from '../../../platform/settings/compatProvider.js'
import { configuredCompatEndpoints as settingsCompatEndpoints, type CompatEndpoint } from '../../../platform/settings/compatEndpoints.js'
import { readStoredCompatApiKey, storedCompatKeyNames } from '../../sign-in/account-ledger/providerSecrets.js'
import { configuredProviderKeyCommand, resolveProviderKeyCommand } from '../providerKeyCommand.js'
import { COMPAT_MODEL_PREFIX } from '../idSpaces.js'
import { keyHostById, keyHostDocuments, keyHosts, type KeyHost } from '../../hosts/keyHost.js'
import { signInOf, signIns } from '../../sign-in/slot/list.js'
import type { SignIn } from '../../sign-in/slot/signIn.js'
import { signInEndpoint, signedInWords, standingSignIn } from '../../sign-in/slot/store.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'

export type { CompatEndpoint }

function keyHostEnvKey(host: KeyHost, env: Record<string, string | undefined>): { key: string; name: string } | undefined {
  for (const name of host.keyEnv) {
    const key = env[name]?.trim()
    if (key) return { key, name }
  }
  return undefined
}

function builtInKeyHost(name: string, env: Record<string, string | undefined>): KeyHost | undefined {
  const host = keyHostById(name)
  if (host === undefined || host.addressIsYours) return host
  try {
    const own = settingsCompatEndpoints(env as NodeJS.ProcessEnv).find(endpoint => endpoint.name === name)
    return own === undefined || keyHostDocuments(host, own.baseUrl) ? host : undefined
  } catch (error) { passedOver(error); return undefined }
}

function builtInSignIn(name: string, env: Record<string, string | undefined>): SignIn | undefined {
  const signIn = signInOf(name)
  if (signIn === undefined) return undefined
  try {
    return settingsCompatEndpoints(env as NodeJS.ProcessEnv).some(endpoint => endpoint.name === name) ? undefined : signIn
  } catch (error) { passedOver(error); return undefined }
}

function keyHostEndpoint(host: KeyHost, own: CompatEndpoint | undefined, models: string[]): CompatEndpoint {
  const headers = { ...host.headers, ...own?.headers }
  const sessionAffinityHeader = own?.sessionAffinityHeader ?? host.sessionAffinityHeader
  return {
    ...own,
    name: host.id,
    named: true,
    builtIn: true,
    baseUrl: own?.baseUrl ?? host.baseUrl,
    label: own !== undefined && own.label !== own.name ? own.label : host.label,
    models: own !== undefined && own.models.length > 0 ? own.models : models,
    dialect: own?.dialect ?? host.dialect,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(sessionAffinityHeader ? { sessionAffinityHeader } : {}),
  }
}

export function configuredCompatEndpoints(env: NodeJS.ProcessEnv = hostEnv()): CompatEndpoint[] {
  const configured = settingsCompatEndpoints(env)
  const slot = configured.find(endpoint => !endpoint.named)
  const stored = storedCompatKeyNames()
  const keyed = (host: KeyHost): boolean => stored.includes(host.id) || keyHostEnvKey(host, env) !== undefined || Boolean(env[compatKeyEnvName(host.id)]?.trim())
  const beside = (host: KeyHost): string[] => slot === undefined ? [] : host.models.map(model => model.id).filter(id => !slot.models.includes(`${host.id}/${id}`))
  let hosted = false
  const own = configured.map(endpoint => {
    const host = endpoint.named ? keyHostById(endpoint.name) : undefined
    if (host === undefined || host.addressIsYours || !keyHostDocuments(host, endpoint.baseUrl)) return endpoint
    hosted = true
    return keyHostEndpoint(host, endpoint, [])
  })
  const added = keyHosts().filter(host => !configured.some(endpoint => endpoint.name === host.id) && keyed(host) && (slot === undefined || beside(host).length > 0)).map(host => keyHostEndpoint(host, undefined, beside(host)))
  const signedIn = slot !== undefined ? [] : signIns().flatMap(signIn => (configured.some(endpoint => endpoint.name === signIn.id) ? [] : signInEndpoint(signIn, env) ?? []))
  return hosted || added.length > 0 || signedIn.length > 0 ? [...own, ...added, ...signedIn] : configured
}

export function resolveCompatSlotConfig(env: NodeJS.ProcessEnv = hostEnv(), name = 'default'): { baseUrl: string; label: string; models: string[] } | undefined {
  const endpoint = configuredCompatEndpoints(env).find(entry => entry.name === name)
  return endpoint ? { baseUrl: endpoint.baseUrl, label: endpoint.label, models: endpoint.models } : undefined
}

export function compatModelEndpoint(model: string, env: NodeJS.ProcessEnv = hostEnv(), known?: CompatEndpoint[]): { endpoint: CompatEndpoint; wireId: string } | undefined {
  const raw = model.trim().replace(/\[(?:[0-9]+m|served)\]/gi, '')
  if (!raw.toLowerCase().startsWith(COMPAT_MODEL_PREFIX)) return undefined
  const inner = raw.slice(COMPAT_MODEL_PREFIX.length)
  const endpoints = known ?? configuredCompatEndpoints(env)
  const slot = endpoints.find(entry => !entry.named)
  const slash = inner.indexOf('/')
  if (slash >= 1 && slash < inner.length - 1 && !slot?.models.includes(inner)) {
    const name = inner.slice(0, slash)
    const wireId = inner.slice(slash + 1)
    const endpoint = COMPAT_ENDPOINT_NAME.test(name) ? endpoints.find(entry => entry.named && entry.name === name) : undefined
    if (endpoint && (slot === undefined || endpoint.models.includes(wireId))) return { endpoint, wireId }
  }
  return slot && inner ? { endpoint: slot, wireId: inner } : undefined
}

export function compatChatCompletionsUrl(env: NodeJS.ProcessEnv = hostEnv(), name = 'default'): string | undefined {
  const config = resolveCompatSlotConfig(env, name)
  return config ? `${config.baseUrl}/chat/completions` : undefined
}

export function compatKeyEnvName(name: string): string {
  if (!COMPAT_ENDPOINT_NAME.test(name)) throw new Error(`compatProvider.${name}: endpoint names must match [a-z0-9-]{1,32}`)
  return `MERCURY_COMPAT_${name.toUpperCase().replace(/-/g, '_')}_API_KEY`
}

export function resolveCompatApiKey(env: Record<string, string | undefined> = hostEnv(), name = 'default'): { key: string; source: 'env' | 'stored'; envName?: string; signedIn?: string; since?: number } | undefined {
  const slotKey = name === 'default' ? flagEnv('MERCURY_COMPAT_API_KEY', env)?.trim() : undefined
  if (slotKey) return { key: slotKey, source: 'env', envName: 'MERCURY_COMPAT_API_KEY' }
  const signIn = name === 'default' ? undefined : builtInSignIn(name, env)
  if (signIn !== undefined) {
    const standing = standingSignIn(signIn, env)
    if (standing.state !== 'signed-in') return undefined
    return { key: standing.login.accessToken, source: standing.source, signedIn: signedInWords(signIn, standing), ...(standing.source === 'env' ? { envName: standing.envName } : { since: standing.since }) }
  }
  const namedKey = env[compatKeyEnvName(name)]?.trim()
  if (namedKey) return { key: namedKey, source: 'env', envName: compatKeyEnvName(name) }
  const host = name === 'default' ? undefined : builtInKeyHost(name, env)
  const hostKey = host === undefined ? undefined : keyHostEnvKey(host, env)
  if (hostKey) return { key: hostKey.key, source: 'env', envName: hostKey.name }
  const fromCommand = resolveProviderKeyCommand(`compat:${name}`)
  if (fromCommand) return { key: fromCommand, source: 'stored' }
  const stored = readStoredCompatApiKey(name)
  return stored ? { key: stored, source: 'stored' } : undefined
}

function compatEndpointAccount(endpoint: CompatEndpoint, env: NodeJS.ProcessEnv): { kind: 'api-key' | 'keyless'; label: string; keySource?: 'env' | 'stored' } | undefined {
  const key = resolveCompatApiKey(env, endpoint.name)
  if (key) return { kind: 'api-key', label: key.source === 'env' ? `${endpoint.label} — ${key.envName} (env)` : `${endpoint.label} — ${key.signedIn ?? 'API key (stored, auth-scoped)'}`, keySource: key.source }
  if (endpoint.builtIn || configuredProviderKeyCommand(`compat:${endpoint.name}`)) return undefined
  const rental = endpoint.hostPodId ? rentedMachineWords(endpoint.hostPodId) : undefined
  return { kind: 'keyless', label: rental ? `${endpoint.label} — ${rental} (no key)` : `${endpoint.label} — no key (local/auth-free endpoint)` }
}

function rentedMachineWords(hostPodId: string): string | undefined {
  try {
    const { readHostRecord } = require('../../hosting/store.js') as typeof import('../../hosting/store.js')
    const { hostMachineName } = require('../../../commands/llmhost/words.js') as typeof import('../../../commands/llmhost/words.js')
    const record = readHostRecord(hostPodId)
    return record ? hostMachineName(record.vendor ?? 'runpod', record.id) + ' · $' + record.price.toFixed(2) + '/hr' : undefined
  } catch (error) { passedOver(error); return undefined }
}

export function resolveCompatAccount(env: NodeJS.ProcessEnv = hostEnv(), name?: string): { kind: 'api-key' | 'keyless'; label: string; keySource?: 'env' | 'stored' } | undefined {
  for (const endpoint of configuredCompatEndpoints(env)) {
    if (name !== undefined && endpoint.name !== name) continue
    const account = compatEndpointAccount(endpoint, env)
    if (account) return account
  }
  return undefined
}

export function isCompatEndpointCredentialed(endpoint: CompatEndpoint, env: NodeJS.ProcessEnv = hostEnv()): boolean {
  return compatEndpointAccount(endpoint, env) !== undefined
}

export function compatCredentialReader(env: NodeJS.ProcessEnv = hostEnv()): { credentialed(model: string): boolean; refusalEndpoint(model?: string): string | undefined } {
  const endpoints = configuredCompatEndpoints(env)
  const verdicts = new Map<string, boolean>()
  const endpointCredentialed = (endpoint: CompatEndpoint): boolean => {
    let verdict = verdicts.get(endpoint.name)
    if (verdict === undefined) {
      verdict = compatEndpointAccount(endpoint, env) !== undefined
      verdicts.set(endpoint.name, verdict)
    }
    return verdict
  }
  return {
    credentialed(model) {
      if (model === 'openai-compat') return endpoints.some(endpointCredentialed)
      const resolved = compatModelEndpoint(model, env, endpoints)
      return resolved !== undefined && endpointCredentialed(resolved.endpoint)
    },
    refusalEndpoint(model) {
      if (model !== undefined && model !== 'openai-compat') {
        const resolved = compatModelEndpoint(model, env, endpoints)
        return resolved?.endpoint.named ? resolved.endpoint.name : undefined
      }
      return endpoints.find(endpoint => endpoint.named && !endpointCredentialed(endpoint))?.name
    },
  }
}

export function isCompatModelCredentialed(model: string, env: NodeJS.ProcessEnv = hostEnv()): boolean {
  return compatCredentialReader(env).credentialed(model)
}

export function compatSlotModelIds(env: NodeJS.ProcessEnv = hostEnv()): string[] {
  const { compatEndpointModelIds } = require('./compatCatalogue.js') as typeof import('./compatCatalogue.js')
  return configuredCompatEndpoints(env).flatMap(endpoint => compatEndpointModelIds(endpoint, env).map(id => `${COMPAT_MODEL_PREFIX}${endpoint.named ? `${endpoint.name}/` : ''}${id}`))
}

export function compatModelRefusal(model: string): string | undefined {
  const resolved = compatModelEndpoint(model)
  if (!resolved) return `Model '${model}' has no configured endpoint in compatProvider; mercury://models lists the available endpoint models.`
  const { boxEndpointNotice } = require('../../hosting/boxService.js') as typeof import('../../hosting/boxService.js')
  const boxNotice = boxEndpointNotice(resolved.endpoint.name, resolved.endpoint.baseUrl)
  if (boxNotice) return boxNotice
  if (!resolved.endpoint.named) return undefined
  const { cachedCompatCatalogue, compatEndpointModelIds } = require('./compatCatalogue.js') as typeof import('./compatCatalogue.js')
  const listed = compatEndpointModelIds(resolved.endpoint)
  const cached = cachedCompatCatalogue(resolved.endpoint)
  if ((resolved.endpoint.models.length > 0 || cached?.fetchedAtMs) && !listed.includes(resolved.wireId)) return `Model '${model}' is not listed by endpoint '${resolved.endpoint.name}'; mercury://models lists the available endpoint models.`
  return undefined
}
