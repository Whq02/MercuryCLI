import { readStoredZaiApiKey, readStoredZaiKeyPlan } from '../sign-in/account-ledger/providerSecrets.js'
import { planlessZaiKeyPlan } from './zai/zaiKeyPlan.js'
import type { ZaiDispatch } from './zai/zaiAccounts.js'
import type { MoonshotAccountRef } from './moonshot/moonshotAccounts.js'
import type { ProviderFamilyId } from './providerAdapter.js'
import {
  resolveOpenaiAccount,
  type OpenaiAccountRef,
} from './openai/openaiAccounts.js'
import { openrouterKeySource } from './openrouter/openrouterAccounts.js'
import { resolveGeminiAccount } from './gemini/geminiAccounts.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { nextMicrotask } from '../../platform/async/timers.js'

const PROVIDER_DISCOVERY_TTL_MS = 5 * 60_000

export interface OpenaiDiscovery {
  provider: 'openai'
  probedAtMs: number
  account?: OpenaiAccountRef
}

export interface ZaiDiscovery {
  provider: 'zai'
  probedAtMs: number
  keyPresent: boolean
  keySource?: 'env' | 'stored'
  keyPlan?: 'coding'
}

export interface OpenrouterDiscovery {
  provider: 'openrouter'
  probedAtMs: number
  keyPresent: boolean
  keySource?: 'env' | 'oauth' | 'stored'
}

export interface GeminiDiscovery {
  provider: 'gemini'
  probedAtMs: number
  account?: { kind: 'oauth' | 'api-key' | 'plan' | 'ai-plan'; label: string }
}

export interface MoonshotDiscovery {
  provider: 'moonshot'
  probedAtMs: number
  keyPresent: boolean
  keySource?: 'env' | 'stored'
  account?: MoonshotAccountRef
}

export interface CompatDiscovery {
  provider: 'openai-compat'
  probedAtMs: number
  configured: boolean
  keyPresent: boolean
  keySource?: 'env' | 'stored'
  label?: string
}

export interface HuggingfaceDiscovery {
  provider: 'huggingface'
  probedAtMs: number
  keyPresent: boolean
  keySource?: 'env' | 'oauth' | 'stored'
  accountLabel?: string
}

export interface LocalDiscovery {
  provider: 'local'
  probed: boolean
  probedAtMs: number
  serverPresent: boolean
  keyPresent: boolean
  keySource?: 'env' | 'stored'
  serverCount: number
  modelCount: number
  label?: string
}

export type ProviderDiscovery = ReturnType<(typeof PROBES)[keyof typeof PROBES]>

function probeOpenai(env: NodeJS.ProcessEnv): OpenaiDiscovery {
  const account = resolveOpenaiAccount(env)
  return {
    provider: 'openai',
    probedAtMs: Date.now(),
    ...(account ? { account } : {}),
  }
}

export function resolveZaiApiKey(
  env: Record<string, string | undefined> = hostEnv(),
): string | undefined {
  return resolveZaiDispatch(env)?.key
}

export function resolveZaiDispatch(
  env: Record<string, string | undefined> = hostEnv(),
): ZaiDispatch | undefined {
  const envKey = env.ZAI_API_KEY?.trim()
  if (envKey) return { key: envKey, source: 'env', ...planlessZaiKeyPlan(envKey, env) }
  const { resolveProviderKeyCommand } = require('./providerKeyCommand.js') as typeof import('./providerKeyCommand.js')
  const fromCommand = resolveProviderKeyCommand('zai')
  if (fromCommand) return { key: fromCommand, source: 'stored', ...planlessZaiKeyPlan(fromCommand, env) }
  const stored = readStoredZaiApiKey()
  if (!stored) return undefined
  return { key: stored, source: 'stored', plan: readStoredZaiKeyPlan() === 'coding' ? 'coding' : 'general', planSource: 'stored' }
}

function probeZai(env: NodeJS.ProcessEnv): ZaiDiscovery {
  const dispatch = resolveZaiDispatch(env)
  return {
    provider: 'zai',
    probedAtMs: Date.now(),
    keyPresent: dispatch !== undefined,
    ...(dispatch ? { keySource: dispatch.source } : {}),
    ...(dispatch?.plan === 'coding' ? { keyPlan: 'coding' as const } : {}),
  }
}

function probeOpenrouter(env: NodeJS.ProcessEnv): OpenrouterDiscovery {
  const source = openrouterKeySource(env)
  return {
    provider: 'openrouter',
    probedAtMs: Date.now(),
    keyPresent: source !== undefined,
    ...(source ? { keySource: source } : {}),
  }
}

function probeGemini(env: NodeJS.ProcessEnv): GeminiDiscovery {
  const account = resolveGeminiAccount(env)
  return {
    provider: 'gemini',
    probedAtMs: Date.now(),
    ...(account ? { account: { kind: account.kind, label: account.label } } : {}),
  }
}

const cache = new Map<ProviderFamilyId, ProviderDiscovery>()
const inFlight = new Map<ProviderFamilyId, Promise<ProviderDiscovery | null>>()

export function getCachedProviderDiscovery(
  id: ProviderFamilyId,
): ProviderDiscovery | null {
  return cache.get(id) ?? null
}

function remember<D extends ProviderDiscovery>(record: D): D {
  cache.set(record.provider, record)
  return record
}

export function primeZaiDiscovery(): ZaiDiscovery | null {
  return remember(probeZai({ ...hostEnv() }))
}

export function primeOpenaiDiscovery(): OpenaiDiscovery | null {
  return remember(probeOpenai({ ...hostEnv() }))
}

export function primeOpenrouterDiscovery(): OpenrouterDiscovery | null {
  return remember(probeOpenrouter({ ...hostEnv() }))
}

export function primeGeminiDiscovery(): GeminiDiscovery | null {
  return remember(probeGemini({ ...hostEnv() }))
}


function probeMoonshot(env: NodeJS.ProcessEnv): MoonshotDiscovery {
  const {
    resolveMoonshotApiKey,
    resolveMoonshotAccount,
  } = require('./moonshot/moonshotAccounts.js') as typeof import('./moonshot/moonshotAccounts.js')
  const key = resolveMoonshotApiKey(env)
  const account = resolveMoonshotAccount(env)
  return {
    provider: 'moonshot',
    probedAtMs: Date.now(),
    keyPresent: key !== undefined,
    ...(key ? { keySource: key.source } : {}),
    ...(account ? { account } : {}),
  }
}

function keyProbe<P extends ProviderFamilyId, S extends string>(
  provider: P,
  key: { source: S } | undefined,
): { provider: P; probedAtMs: number; keyPresent: boolean; keySource?: S } {
  return { provider, probedAtMs: Date.now(), keyPresent: key !== undefined, ...(key ? { keySource: key.source } : {}) }
}

function probeCompat(env: NodeJS.ProcessEnv): CompatDiscovery {
  const {
    configuredCompatEndpoints,
    isCompatEndpointCredentialed,
    resolveCompatApiKey,
  } = require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
  const endpoints = configuredCompatEndpoints(env)
  const credentialed = endpoints.find(entry => isCompatEndpointCredentialed(entry, env))
  const config = credentialed ?? endpoints[0]
  const key = config ? resolveCompatApiKey(env, config.name) : undefined
  return {
    provider: 'openai-compat',
    probedAtMs: Date.now(),
    configured: credentialed !== undefined,
    keyPresent: key !== undefined,
    ...(key ? { keySource: key.source } : {}),
    ...(config ? { label: config.label } : {}),
  }
}

export function primeMoonshotDiscovery(): MoonshotDiscovery | null {
  return remember(probeMoonshot({ ...hostEnv() }))
}

export function primeDeepseekDiscovery(): ReturnType<typeof PROBES.deepseek> | null {
  return remember(PROBES.deepseek({ ...hostEnv() }))
}

export function primeXaiDiscovery(): ReturnType<typeof PROBES.xai> | null {
  return remember(PROBES.xai({ ...hostEnv() }))
}

export function primeNousDiscovery(): ReturnType<typeof PROBES.nous> | null {
  return remember(PROBES.nous({ ...hostEnv() }))
}

export function primeCompatDiscovery(): CompatDiscovery | null {
  return remember(probeCompat({ ...hostEnv() }))
}

function probeHuggingface(env: NodeJS.ProcessEnv): HuggingfaceDiscovery {
  const { resolveHuggingfaceAccount } =
    require('./huggingface/huggingfaceAccounts.js') as typeof import('./huggingface/huggingfaceAccounts.js')
  const account = resolveHuggingfaceAccount(env)
  return {
    provider: 'huggingface',
    probedAtMs: Date.now(),
    keyPresent: account !== undefined,
    ...(account ? { keySource: account.keySource, accountLabel: account.label } : {}),
  }
}

function probeLocal(env: NodeJS.ProcessEnv): LocalDiscovery {
  const { resolveLocalAccount, resolveLocalApiKey } =
    require('./local/localAccounts.js') as typeof import('./local/localAccounts.js')
  const { getCachedLocalDiscovery } =
    require('./local/localDiscovery.js') as typeof import('./local/localDiscovery.js')
  const snapshot = getCachedLocalDiscovery()
  const account = resolveLocalAccount(env)
  const key = resolveLocalApiKey(env)
  return {
    provider: 'local',
    probed: snapshot !== null,
    probedAtMs: snapshot?.probedAtMs ?? 0,
    serverPresent: account !== undefined,
    keyPresent: key !== undefined,
    ...(key ? { keySource: key.source } : {}),
    serverCount: account?.serverCount ?? 0,
    modelCount: account?.modelCount ?? 0,
    ...(account ? { label: account.label } : {}),
  }
}

export function primeHuggingfaceDiscovery(): HuggingfaceDiscovery | null {
  return remember(probeHuggingface({ ...hostEnv() }))
}

export function primeLocalDiscovery(): LocalDiscovery | null {
  return remember(probeLocal({ ...hostEnv() }))
}

const PROBES = {
  openai: probeOpenai,
  zai: probeZai,
  moonshot: probeMoonshot,
  deepseek: env => keyProbe('deepseek', (require('./deepseek/deepseekAccounts.js') as typeof import('./deepseek/deepseekAccounts.js')).resolveDeepseekApiKey(env)),
  xai: env => keyProbe('xai', (require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')).resolveXaiCredentialSnapshot(env)),
  meta: env => keyProbe('meta', (require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')).resolveMetaApiKey(env)),
  'openai-compat': probeCompat,
  openrouter: probeOpenrouter,
  gemini: probeGemini,
  huggingface: probeHuggingface,
  local: probeLocal,
  mistral: env => keyProbe('mistral', (require('./mistral/mistralAccounts.js') as typeof import('./mistral/mistralAccounts.js')).resolveMistralApiKey(env)),
  nous: env => keyProbe('nous', (require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')).resolveNousCredentialSnapshot(env)),
  zen: env => keyProbe('zen', (require('./zen/zenAccounts.js') as typeof import('./zen/zenAccounts.js')).resolveZenApiKey(env)),
  minimax: env => keyProbe('minimax', (require('./minimax/minimaxAccounts.js') as typeof import('./minimax/minimaxAccounts.js')).resolveMinimaxApiKey(env)),
  together: env => keyProbe('together', (require('./together/togetherAccounts.js') as typeof import('./together/togetherAccounts.js')).resolveTogetherApiKey(env)),
  cohere: env => keyProbe('cohere', (require('./cohere/cohereAccounts.js') as typeof import('./cohere/cohereAccounts.js')).resolveCohereApiKey(env)),
  groq: env => keyProbe('groq', (require('./groq/groqAccounts.js') as typeof import('./groq/groqAccounts.js')).resolveGroqApiKey(env)),
  melious: env => keyProbe('melious', (require('./melious/meliousAccounts.js') as typeof import('./melious/meliousAccounts.js')).resolveMeliousApiKey(env)),
  orcarouter: env => keyProbe('orcarouter', (require('./orcarouter/orcarouterAccounts.js') as typeof import('./orcarouter/orcarouterAccounts.js')).resolveOrcarouterApiKey(env)),
  cerebras: env => keyProbe('cerebras', (require('./cerebras/cerebrasAccounts.js') as typeof import('./cerebras/cerebrasAccounts.js')).resolveCerebrasApiKey(env)),
  fireworks: env => keyProbe('fireworks', (require('./fireworks/fireworksAccounts.js') as typeof import('./fireworks/fireworksAccounts.js')).resolveFireworksApiKey(env)),
  qwen: env => keyProbe('qwen', (require('./qwen/qwenAccounts.js') as typeof import('./qwen/qwenAccounts.js')).resolveQwenCredentialSnapshot(env)),
  devin: env => keyProbe('devin', (require('./devin/devinAccounts.js') as typeof import('./devin/devinAccounts.js')).resolveDevinCredential(env)),
  bedrock: env => keyProbe('bedrock', (require('./bedrock/bedrockAccounts.js') as typeof import('./bedrock/bedrockAccounts.js')).resolveBedrockApiKey(env)),
} satisfies Record<Exclude<ProviderFamilyId, 'anthropic'>, (env: NodeJS.ProcessEnv) => { provider: ProviderFamilyId; probedAtMs: number }>

export function refreshProviderDiscovery(
  id: ProviderFamilyId,
  opts?: { force?: boolean },
): Promise<ProviderDiscovery | null> {
  if (id === 'anthropic') return Promise.resolve(null)
  const env = { ...hostEnv() }
  const cached = cache.get(id)
  if (!opts?.force && cached && Date.now() - cached.probedAtMs < PROVIDER_DISCOVERY_TTL_MS) {
    return Promise.resolve(cached)
  }
  const existing = inFlight.get(id)
  if (existing) return existing
  const work = (async (): Promise<ProviderDiscovery | null> => {
    await nextMicrotask()
    try {
      if (id === 'local') {
        const { refreshLocalDiscovery } =
          require('./local/localDiscovery.js') as typeof import('./local/localDiscovery.js')
        await refreshLocalDiscovery({ ...(opts?.force ? { force: true } : {}), env }).catch(passedOverAs(undefined))
      }
      const record = PROBES[id](env)
      cache.set(id, record)
      return record
    } finally {
      inFlight.delete(id)
    }
  })()
  inFlight.set(id, work)
  return work
}
