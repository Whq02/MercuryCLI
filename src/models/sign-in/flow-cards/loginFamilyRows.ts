import { configuredCompatEndpoints } from '../../roads/openaicompat/compatAccounts.js'
import { cachedCompatCatalogue, compatEndpointPodTerminated } from '../../roads/openaicompat/compatCatalogue.js'
import { META_SIGN_IN_ROADS } from '../../facts/loginWords.js'
import { keysOf } from '../../../platform/primitives/entriesOf.js'
import { keyHostById, keyHosts, type KeyHost } from '../../hosts/keyHost.js'
import { offeredSignIn, signInRows } from '../slot/rows.js'
export type LoginFamilyValue =
  | 'anthropic'
  | 'openai'
  | 'openrouter'
  | 'gemini'
  | 'huggingface'
  | 'moonshot'
  | 'zai'
  | 'deepseek'
  | 'xai'
  | 'meta'
  | 'mistral'
  | 'nous'
  | 'zen'
  | 'minimax'
  | 'together'
  | 'cohere'
  | 'groq'
  | 'melious'
  | 'orcarouter'
  | 'cerebras'
  | 'fireworks'
  | 'qwen'
  | 'devin'
  | 'bedrock'

export const TENSORFOLD_FAMILY_VALUE = 'tensorfold'
export const ADD_ENDPOINT_ROW_VALUE = 'compat-add' as const
export const ADD_ENDPOINT_TITLE = 'Add an OpenAI-compatible endpoint'

export interface LoginFamilyRow {
  label: string
  value: LoginFamilyValue | `compat/${string}` | typeof ADD_ENDPOINT_ROW_VALUE | typeof TENSORFOLD_FAMILY_VALUE
}

export type TensorFoldOffer =
  | { kind: 'host' }
  | { kind: 'served'; model: string; version: string; servedBy?: string }
  | { kind: 'ready' | 'install'; label: string; place: 'mac' | 'gpu' | 'adapter' }

export const ADAPTER_PLACE_WORDS = "this machine with Mercury's engine"

export function tensorFoldFamilyRow(offer: TensorFoldOffer): LoginFamilyRow {
  const place = (where: 'mac' | 'gpu' | 'adapter'): string => (where === 'mac' ? 'this Mac' : where === 'adapter' ? ADAPTER_PLACE_WORDS : "this machine's NVIDIA GPU")
  const words =
    offer.kind === 'host'
      ? 'on a host: a server on your network or a rented GPU pod'
      : offer.kind === 'served'
        ? offer.servedBy !== undefined
          ? `run ${offer.model} on ${ADAPTER_PLACE_WORDS}, no account`
          : `run ${offer.model} on TensorFold ${offer.version}, no account`
        : offer.kind === 'ready'
          ? `run ${offer.label} on ${place(offer.place)}, no account`
          : `install and run ${offer.label} on ${place(offer.place)}, no account`
  return { label: `TensorFold — ${words} (/tensorfold)`, value: TENSORFOLD_FAMILY_VALUE }
}

export const META_LOGIN_FAMILY_LABEL = `Meta — ${META_SIGN_IN_ROADS}`
export const ANTHROPIC_FAMILY_ROW_LABEL = 'Anthropic — Claude subscription or Console sign-in / API key'

export function hostRowLabel(host: KeyHost): string {
  return `${host.label} — ${host.addressIsYours ? 'a gateway you run, key optional' : 'API key'}`
}

function userEndpointRows(): LoginFamilyRow[] {
  return configuredCompatEndpoints()
    .filter(endpoint => endpoint.named && !endpoint.builtIn && keyHostById(endpoint.name)?.addressIsYours !== true)
    .map(endpoint => ({ label: `${endpoint.label} (${endpoint.name}) — ${cachedCompatCatalogue(endpoint)?.error || compatEndpointPodTerminated(endpoint) ? 'server is not answering · retry or remove in /model' : 'endpoint API key'}`, value: `compat/${endpoint.name}` as const }))
}

function hostRows(): LoginFamilyRow[] {
  const replaced = new Set(userEndpointRows().map(row => row.value))
  return [...keyHosts()]
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }))
    .map(host => ({ label: hostRowLabel(host), value: `compat/${host.id}` as const }))
    .filter(row => !replaced.has(row.value))
}

export function loginRowMatches(row: { label: string; value: string }, find: string): boolean {
  const wanted = find.trim().toLowerCase()
  return wanted === '' || row.label.toLowerCase().includes(wanted) || row.value.toLowerCase().includes(wanted)
}

export function loginFindLine(find: string, shown: number, total: number): string {
  return `find: ${find}▌ · ${shown} of ${total} · esc clears`
}

export function loginFindAfterKey(find: string | null, input: string, key: { escape?: boolean; backspace?: boolean; delete?: boolean; ctrl?: boolean; meta?: boolean; tab?: boolean; return?: boolean }): string | null | undefined {
  if (find === null) return input === '/' && !key.ctrl && !key.meta ? '' : undefined
  if (key.escape) return null
  if (key.backspace || key.delete) return find.slice(0, -1)
  return input.length > 0 && !key.ctrl && !key.meta && !key.tab && !key.return && !/[\x00-\x1f\x7f]/.test(input) ? find + input : undefined
}

export function loginFamilySectionOf(row: LoginFamilyRow): 'endpoint' | 'host' | 'provider' | 'sign-in' {
  if (row.value === ADD_ENDPOINT_ROW_VALUE) return 'endpoint'
  if (!row.value.startsWith('compat/')) return 'provider'
  if (offeredSignIn(row.value) !== undefined) return 'sign-in'
  const name = row.value.slice('compat/'.length)
  const host = keyHostById(name)
  if (host !== undefined && row.label === hostRowLabel(host)) return 'host'
  return configuredCompatEndpoints().some(endpoint => endpoint.named && endpoint.name === name) ? 'endpoint' : 'provider'
}

export function loginFamilyRows({ engineLegs, tensorfold }: { engineLegs: boolean; tensorfold?: TensorFoldOffer | null }): LoginFamilyRow[] {
  const offered = tensorfold === undefined || tensorfold === null ? undefined : tensorFoldFamilyRow(tensorfold)
  return [
    ...(engineLegs
      ? [{ label: 'OpenAI — ChatGPT subscription or API key', value: 'openai' as const }]
      : []),
    { label: ANTHROPIC_FAMILY_ROW_LABEL, value: 'anthropic' },
    ...(engineLegs
      ? [
          {
            label: 'OpenRouter — browser sign-in or API key',
            value: 'openrouter' as const,
          },
          { label: 'Google Gemini — Google sign-in, API key', value: 'gemini' as const },
          {
            label: 'Hugging Face — sign-in or Hub token',
            value: 'huggingface' as const,
          },
          { label: 'Kimi (Moonshot) — device-code sign-in or API key', value: 'moonshot' as const },
          { label: 'GLM (Z.AI) — API key (general or GLM Coding Plan)', value: 'zai' as const },
          { label: 'DeepSeek — API key', value: 'deepseek' as const },
          { label: 'xAI — Grok subscription sign-in or API key', value: 'xai' as const },
          { label: META_LOGIN_FAMILY_LABEL, value: 'meta' as const },
          { label: 'Mistral — API key', value: 'mistral' as const },
          { label: 'Nous Portal — sign-in or API key', value: 'nous' as const },
          { label: 'MiniMax — API key or M Plan key', value: 'minimax' as const },
          { label: 'Together AI — API key', value: 'together' as const },
          { label: 'Cohere — API key', value: 'cohere' as const },
          { label: 'Groq — API key', value: 'groq' as const },
          { label: 'Melious AI — API key', value: 'melious' as const },
          { label: 'OrcaRouter — device-code sign-in or API key', value: 'orcarouter' as const },
          { label: 'Cerebras — API key', value: 'cerebras' as const },
          { label: 'Fireworks — API key', value: 'fireworks' as const },
          { label: 'Qwen — QwenCloud or Model Studio API key', value: 'qwen' as const },
          { label: 'Devin — browser sign-in or API key', value: 'devin' as const },
          { label: 'Amazon Bedrock — API key', value: 'bedrock' as const },
          { label: 'OpenCode Zen — API key', value: 'zen' as const },
          ...signInRows(),
          { label: ADD_ENDPOINT_TITLE, value: ADD_ENDPOINT_ROW_VALUE },
          ...userEndpointRows(),
          ...hostRows(),
        ]
      : []),
    ...(offered !== undefined ? [offered] : []),
  ]
}

export function loginFamilyInitialFocus<T extends string>(
  rows: readonly { value: T }[],
  recordedFocus: string | undefined,
  initialFocus?: string,
): T | undefined {
  for (const value of [initialFocus, recordedFocus]) {
    const row = rows.find(candidate => candidate.value === value)
    if (row) return row.value
  }
  return rows[0]?.value
}

export const openaiArmPickRows = [
  { label: 'ChatGPT subscription — browser sign-in', value: 'subscription' },
  { label: 'OpenAI API key — usage-based billing', value: 'key' },
] as const

export const anthropicArmPickRows = [
  { label: 'Claude subscription — browser sign-in', value: 'claudeai' },
  { label: 'Anthropic Console — browser sign-in', value: 'console' },
  { label: 'Anthropic API key — usage-based billing', value: 'key' },
] as const

export type KeyFamilyValue = Exclude<LoginFamilyValue, 'anthropic' | 'devin'>

export const KEY_PAGES: Record<KeyFamilyValue, string> = {
  openai: 'platform.openai.com/api-keys',
  openrouter: 'openrouter.ai/settings/keys',
  gemini: 'aistudio.google.com/apikey',
  huggingface: 'huggingface.co/settings/tokens',
  moonshot: 'platform.kimi.ai',
  zai: 'z.ai/manage-apikey',
  deepseek: 'platform.deepseek.com',
  xai: 'console.x.ai',
  meta: 'dev.meta.ai',
  mistral: 'console.mistral.ai/api-keys',
  nous: 'portal.nousresearch.com',
  zen: 'opencode.ai/auth',
  minimax: 'platform.minimax.io',
  together: 'api.together.ai/settings',
  cohere: 'dashboard.cohere.com/api-keys',
  groq: 'console.groq.com/keys',
  melious: 'melious.ai/account/api/keys',
  orcarouter: 'orcarouter.ai/console/token',
  cerebras: 'cloud.cerebras.ai',
  fireworks: 'app.fireworks.ai/api-keys',
  qwen: 'modelstudio.alibabacloud.com',
  bedrock: 'console.aws.amazon.com/bedrock',
}

export const KEY_FAMILIES: KeyFamilyValue[] = keysOf(KEY_PAGES)

export function keyPageMenuWord(family: KeyFamilyValue): string {
  return family === 'huggingface' ? 'Access Tokens' : 'API Keys'
}

export function keyPageLine(family: KeyFamilyValue): string {
  if (family === 'gemini') return `API key: ${KEY_PAGES[family]} — create a key, paste it here.`
  return `${family === 'huggingface' ? 'Token' : 'API key'}: ${KEY_PAGES[family]} — sign in, ${keyPageMenuWord(family)}, create, paste it here.`
}

export function loginFamilyFocusFor(defaultProvider: string | undefined): LoginFamilyRow['value'] | undefined {
  if (defaultProvider?.startsWith('compat/') && (keyHostById(defaultProvider.slice('compat/'.length)) !== undefined || offeredSignIn(defaultProvider) !== undefined || configuredCompatEndpoints().some(endpoint => `compat/${endpoint.name}` === defaultProvider))) return defaultProvider as `compat/${string}`
  switch (defaultProvider) {
    case 'anthropic':
    case 'openai':
    case 'openrouter':
    case 'gemini':
    case 'huggingface':
    case 'moonshot':
    case 'zai':
    case 'deepseek':
    case 'xai':
    case 'meta':
    case 'mistral':
    case 'nous':
    case 'zen':
    case 'minimax':
    case 'together':
    case 'cohere':
    case 'groq':
    case 'melious':
    case 'orcarouter':
    case 'cerebras':
    case 'fireworks':
    case 'qwen':
    case 'devin':
    case 'bedrock':
      return defaultProvider
    default:
      return undefined
  }
}

export const SIGN_IN_LATER_ROW = {
  label: 'Sign in later to look around. The agent needs a sign-in or a local model (/localsetup).',
  value: 'later',
} as const

export interface LocalRoadFacts {
  models: number
  labels: string[]
}

export function localRoadOpen(local: LocalRoadFacts | null | undefined): boolean {
  return local !== null && local !== undefined && local.models > 0 && local.labels.length > 0
}

export function signInLaterRow(local: LocalRoadFacts | null | undefined): { label: string; value: typeof SIGN_IN_LATER_ROW.value } {
  if (!localRoadOpen(local)) return SIGN_IN_LATER_ROW
  return {
    label: `Sign in later to look around, or run a local model — ${local!.models} found on ${local!.labels.join(' · ')}`,
    value: SIGN_IN_LATER_ROW.value,
  }
}

export function loginFamilyNameOf(row: LoginFamilyRow): string {
  return row.label.split(' — ')[0]!
}

export function firstRunLoginFamilyRows(rows: LoginFamilyRow[]): LoginFamilyRow[] {
  return rows.filter(row => row.value !== ADD_ENDPOINT_ROW_VALUE && loginFamilySectionOf(row) !== 'host' && loginFamilySectionOf(row) !== 'sign-in')
}

export function connectableLoginFamilyCount(tensorfold = false): number {
  return firstRunLoginFamilyRows(loginFamilyRows({ engineLegs: true })).filter(row => row.value !== 'openai' && row.value !== 'anthropic').length + (tensorfold ? 1 : 0)
}
