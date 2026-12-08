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

export const PROVIDER_DISCOVERY_TTL_MS = 5 * 60_000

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

export interface DiscoveryIo {
  env: Record<string, string | undefined>
  now(): number
}

function defaultIo(): DiscoveryIo {
  return {
    env: { ...hostEnv() },
    now: () => Date.now(),
  }
}

function probeOpenai(io: DiscoveryIo): OpenaiDiscovery {
  const account = resolveOpenaiAccount(io.env as NodeJS.ProcessEnv)
  return {
    provider: 'openai',
    probedAtMs: io.now(),
    ...(account ? { account } : {}),
  }
}

export function resolveZaiApiKey(
  env: Record<string, string | undefined> = hostEnv(),
): string | undefined {
  return resolveZaiDispatch(env)?.key
}

export function zaiKeySource(
  env: Record<string, string | undefined> = hostEnv(),
): 'env' | 'stored' | undefined {
  return resolveZaiDispatch(env)?.source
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

function probeZai(io: DiscoveryIo): ZaiDiscovery {
  const dispatch = resolveZaiDispatch(io.env)
  return {
    provider: 'zai',
    probedAtMs: io.now(),
    keyPresent: dispatch !== undefined,
    ...(dispatch ? { keySource: dispatch.source } : {}),
    ...(dispatch?.plan === 'coding' ? { keyPlan: 'coding' as const } : {}),
  }
}

function probeOpenrouter(io: DiscoveryIo): OpenrouterDiscovery {
  const source = openrouterKeySource(io.env as NodeJS.ProcessEnv)
  return {
    provider: 'openrouter',
    probedAtMs: io.now(),
    keyPresent: source !== undefined,
    ...(source ? { keySource: source } : {}),
  }
}

function probeGemini(io: DiscoveryIo): GeminiDiscovery {
  const account = resolveGeminiAccount(io.env as NodeJS.ProcessEnv)
  return {
    provider: 'gemini',
    probedAtMs: io.now(),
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

export function primeZaiDiscovery(io?: DiscoveryIo): ZaiDiscovery | null {
  return remember(probeZai(io ?? defaultIo()))
}

export function primeOpenaiDiscovery(io?: DiscoveryIo): OpenaiDiscovery | null {
  return remember(probeOpenai(io ?? defaultIo()))
}

export function primeOpenrouterDiscovery(io?: DiscoveryIo): OpenrouterDiscovery | null {
  return remember(probeOpenrouter(io ?? defaultIo()))
}

export function primeGeminiDiscovery(io?: DiscoveryIo): GeminiDiscovery | null {
  return remember(probeGemini(io ?? defaultIo()))
}


function probeMoonshot(io: DiscoveryIo): MoonshotDiscovery {
  const {
    resolveMoonshotApiKey,
    resolveMoonshotAccount,
  } = require('./moonshot/moonshotAccounts.js') as typeof import('./moonshot/moonshotAccounts.js')
  const key = resolveMoonshotApiKey(io.env)
  const account = resolveMoonshotAccount(io.env as NodeJS.ProcessEnv)
  return {
    provider: 'moonshot',
    probedAtMs: io.now(),
    keyPresent: key !== undefined,
    ...(key ? { keySource: key.source } : {}),
    ...(account ? { account } : {}),
  }
}

function keyProbe<P extends ProviderFamilyId, S extends string>(
  provider: P,
  key: { source: S } | undefined,
  io: DiscoveryIo,
): { provider: P; probedAtMs: number; keyPresent: boolean; keySource?: S } {
  return { provider, probedAtMs: io.now(), keyPresent: key !== undefined, ...(key ? { keySource: key.source } : {}) }
}

function probeCompat(io: DiscoveryIo): CompatDiscovery {
  const {
    configuredCompatEndpoints,
    isCompatEndpointCredentialed,
    resolveCompatApiKey,
  } = require('./openaicompat/compatAccounts.js') as typeof import('./openaicompat/compatAccounts.js')
  const env = io.env as NodeJS.ProcessEnv
  const endpoints = configuredCompatEndpoints(env)
  const credentialed = endpoints.find(entry => isCompatEndpointCredentialed(entry, env))
  const config = credentialed ?? endpoints[0]
  const key = config ? resolveCompatApiKey(io.env, config.name) : undefined
  return {
    provider: 'openai-compat',
    probedAtMs: io.now(),
    configured: credentialed !== undefined,
    keyPresent: key !== undefined,
    ...(key ? { keySource: key.source } : {}),
    ...(config ? { label: config.label } : {}),
  }
}

export function primeMoonshotDiscovery(io?: DiscoveryIo): MoonshotDiscovery | null {
  return remember(probeMoonshot(io ?? defaultIo()))
}

export function primeDeepseekDiscovery(io?: DiscoveryIo): ReturnType<typeof PROBES.deepseek> | null {
  return remember(PROBES.deepseek(io ?? defaultIo()))
}

export function primeXaiDiscovery(io?: DiscoveryIo): ReturnType<typeof PROBES.xai> | null {
  return remember(PROBES.xai(io ?? defaultIo()))
}

export function primeNousDiscovery(io?: DiscoveryIo): ReturnType<typeof PROBES.nous> | null {
  return remember(PROBES.nous(io ?? defaultIo()))
}

export function primeCompatDiscovery(io?: DiscoveryIo): CompatDiscovery | null {
  return remember(probeCompat(io ?? defaultIo()))
}

function probeHuggingface(io: DiscoveryIo): HuggingfaceDiscovery {
  const { resolveHuggingfaceAccount } =
    require('./huggingface/huggingfaceAccounts.js') as typeof import('./huggingface/huggingfaceAccounts.js')
  const account = resolveHuggingfaceAccount(io.env as NodeJS.ProcessEnv)
  return {
    provider: 'huggingface',
    probedAtMs: io.now(),
    keyPresent: account !== undefined,
    ...(account ? { keySource: account.keySource, accountLabel: account.label } : {}),
  }
}

function probeLocal(io: DiscoveryIo): LocalDiscovery {
  const { resolveLocalAccount, resolveLocalApiKey } =
    require('./local/localAccounts.js') as typeof import('./local/localAccounts.js')
  const { getCachedLocalDiscovery } =
    require('./local/localDiscovery.js') as typeof import('./local/localDiscovery.js')
  const snapshot = getCachedLocalDiscovery()
  const account = resolveLocalAccount(io.env as NodeJS.ProcessEnv)
  const key = resolveLocalApiKey(io.env)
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

export function primeHuggingfaceDiscovery(io?: DiscoveryIo): HuggingfaceDiscovery | null {
  return remember(probeHuggingface(io ?? defaultIo()))
}

export function primeLocalDiscovery(io?: DiscoveryIo): LocalDiscovery | null {
  return remember(probeLocal(io ?? defaultIo()))
}

const PROBES = {
  openai: probeOpenai,
  zai: probeZai,
  moonshot: probeMoonshot,
  deepseek: io => keyProbe('deepseek', (require('./deepseek/deepseekAccounts.js') as typeof import('./deepseek/deepseekAccounts.js')).resolveDeepseekApiKey(io.env), io),
  xai: io => keyProbe('xai', (require('./xai/xaiAccounts.js') as typeof import('./xai/xaiAccounts.js')).resolveXaiCredentialSnapshot(io.env), io),
  meta: io => keyProbe('meta', (require('./meta/metaAccounts.js') as typeof import('./meta/metaAccounts.js')).resolveMetaApiKey(io.env), io),
  'openai-compat': probeCompat,
  openrouter: probeOpenrouter,
  gemini: probeGemini,
  huggingface: probeHuggingface,
  local: probeLocal,
  mistral: io => keyProbe('mistral', (require('./mistral/mistralAccounts.js') as typeof import('./mistral/mistralAccounts.js')).resolveMistralApiKey(io.env), io),
  nous: io => keyProbe('nous', (require('./nous/nousAccounts.js') as typeof import('./nous/nousAccounts.js')).resolveNousCredentialSnapshot(io.env), io),
  zen: io => keyProbe('zen', (require('./zen/zenAccounts.js') as typeof import('./zen/zenAccounts.js')).resolveZenApiKey(io.env), io),
  minimax: io => keyProbe('minimax', (require('./minimax/minimaxAccounts.js') as typeof import('./minimax/minimaxAccounts.js')).resolveMinimaxApiKey(io.env), io),
  together: io => keyProbe('together', (require('./together/togetherAccounts.js') as typeof import('./together/togetherAccounts.js')).resolveTogetherApiKey(io.env), io),
  cohere: io => keyProbe('cohere', (require('./cohere/cohereAccounts.js') as typeof import('./cohere/cohereAccounts.js')).resolveCohereApiKey(io.env), io),
  groq: io => keyProbe('groq', (require('./groq/groqAccounts.js') as typeof import('./groq/groqAccounts.js')).resolveGroqApiKey(io.env), io),
  melious: io => keyProbe('melious', (require('./melious/meliousAccounts.js') as typeof import('./melious/meliousAccounts.js')).resolveMeliousApiKey(io.env), io),
  orcarouter: io => keyProbe('orcarouter', (require('./orcarouter/orcarouterAccounts.js') as typeof import('./orcarouter/orcarouterAccounts.js')).resolveOrcarouterApiKey(io.env), io),
  cerebras: io => keyProbe('cerebras', (require('./cerebras/cerebrasAccounts.js') as typeof import('./cerebras/cerebrasAccounts.js')).resolveCerebrasApiKey(io.env), io),
  fireworks: io => keyProbe('fireworks', (require('./fireworks/fireworksAccounts.js') as typeof import('./fireworks/fireworksAccounts.js')).resolveFireworksApiKey(io.env), io),
  qwen: io => keyProbe('qwen', (require('./qwen/qwenAccounts.js') as typeof import('./qwen/qwenAccounts.js')).resolveQwenCredentialSnapshot(io.env), io),
  devin: io => keyProbe('devin', (require('./devin/devinAccounts.js') as typeof import('./devin/devinAccounts.js')).resolveDevinCredential(io.env), io),
  bedrock: io => keyProbe('bedrock', (require('./bedrock/bedrockAccounts.js') as typeof import('./bedrock/bedrockAccounts.js')).resolveBedrockApiKey(io.env), io),
} satisfies Record<Exclude<ProviderFamilyId, 'anthropic'>, (io: DiscoveryIo) => { provider: ProviderFamilyId; probedAtMs: number }>

export function refreshProviderDiscovery(
  id: ProviderFamilyId,
  opts?: { force?: boolean; io?: DiscoveryIo },
): Promise<ProviderDiscovery | null> {
  if (id === 'anthropic') return Promise.resolve(null)
  const io = opts?.io ?? defaultIo()
  const cached = cache.get(id)
  if (!opts?.force && cached && io.now() - cached.probedAtMs < PROVIDER_DISCOVERY_TTL_MS) {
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
        await refreshLocalDiscovery({ ...(opts?.force ? { force: true } : {}), env: io.env as NodeJS.ProcessEnv }).catch(passedOverAs(undefined))
      }
      const record = PROBES[id](io)
      cache.set(id, record)
      return record
    } finally {
      inFlight.delete(id)
    }
  })()
  inFlight.set(id, work)
  return work
}

export function __resetProviderDiscoveryForTest(): void {
  cache.clear()
  inFlight.clear()
}
