import { scanAccountScopes, type AccountScope } from '../sign-in/account-ledger/scopeScan.js'
import { getAnthropicApiKeyWithSource, isClaudeAISubscriber, readAnthropicPreferredSource } from '../sign-in/credentials/auth.js'
import { credentialStoreUnread, getSecureStorage } from '../../platform/secure-storage/index.js'
import type { OAuthTokens } from '../sign-in/oauth-shapes/types.js'
import {
  openaiSubscriptionRef,
  resolveOpenaiAccount,
  resolveOpenaiApiKey,
  subscriptionConnected,
} from '../roads/openai/openaiAccounts.js'
import {
  readMintedOpenrouterKey,
  resolveOpenrouterApiKey,
} from '../roads/openrouter/openrouterAccounts.js'
import {
  geminiOauthConnected,
  geminiPlanFacts,
  geminiPlanLabel,
  resolveGeminiAccount,
  resolveGeminiApiKey,
} from '../roads/gemini/geminiAccounts.js'
import {
  kimiRegionLabel,
  moonshotLoginRegion,
  moonshotStoredTokens,
  resolveMoonshotAccount,
  resolveMoonshotApiKey,
} from '../roads/moonshot/moonshotAccounts.js'
import {
  huggingfaceOauthIdentity,
  huggingfaceStoredTokens,
  resolveHuggingfaceApiKey,
} from '../roads/huggingface/huggingfaceAccounts.js'
import { maskedKeyTail } from '../sign-in/account-ledger/credentialIdentity.js'
import { kimiHostWords } from './identityWords.js'
import {
  credentialEnvNames,
  readStoredHuggingfaceApiKey,
  readStoredOpenrouterApiKey,
} from '../sign-in/account-ledger/providerSecrets.js'
import { signInLedgerEpoch } from '../sign-in/account-ledger/signInLedger.js'
import { providerDisplayName } from '../roads/routeLaw.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'

export type WalletProvider = 'anthropic' | 'openai' | 'openrouter' | 'gemini' | 'moonshot' | 'huggingface'

type WalletIdentitySource = 'profile' | 'receipt'

export type WalletAuthKind = 'subscription-oauth' | 'oauth' | 'api-key'

type WalletEntryId = string

export interface WalletEntry {
  id: WalletEntryId
  provider: WalletProvider
  kind: WalletAuthKind
  label: string
  identity?: { email?: string; name?: string; accountId?: string; plan?: string; source?: WalletIdentitySource }
  keyTail?: string
  host?: string
  state?: 'unverified'
  stateNote?: string
  custodian:
    | 'anthropic-slots'
    | 'anthropic-auth'
    | 'openai-accounts'
    | 'openrouter-accounts'
    | 'gemini-accounts'
    | 'moonshot-accounts'
    | 'huggingface-accounts'
    | 'provider-secrets'
}

export type AnthropicCredentialFacts = Pick<OAuthTokens, 'profile' | 'tokenAccount'>

export interface ReportedAccount {
  email: string
  uuid?: string
  source: WalletIdentitySource
}

function reportedAccount(email: unknown, uuid: unknown, source: WalletIdentitySource): ReportedAccount | undefined {
  if (typeof email !== 'string' || email.trim() === '') return undefined
  return {
    email: email.trim(),
    ...(typeof uuid === 'string' && uuid.trim() !== '' ? { uuid: uuid.trim() } : {}),
    source,
  }
}

export function anthropicCredentialAccount(
  credential: AnthropicCredentialFacts | null | undefined,
): ReportedAccount | undefined {
  const profile = credential?.profile?.account
  const receipt = credential?.tokenAccount
  return (
    reportedAccount(profile?.email, profile?.uuid, 'profile') ??
    reportedAccount(receipt?.emailAddress, receipt?.uuid, 'receipt')
  )
}

function anthropicScopeEntry(
  scope: Pick<AccountScope, 'name' | 'isCurrent' | 'uuid'>,
  credential: AnthropicCredentialFacts | null | undefined,
): WalletEntry {
  const reported = scope.isCurrent ? anthropicCredentialAccount(credential) : undefined
  const accountId = reported?.uuid ?? scope.uuid
  return {
    id: `anthropic:oauth:${scope.name}`,
    provider: 'anthropic',
    kind: 'subscription-oauth',
    label: reported !== undefined ? `Claude account (${reported.email})` : `Claude account (${scope.name})`,
    identity: {
      ...(reported !== undefined ? { email: reported.email, source: reported.source } : {}),
      ...(accountId ? { accountId } : {}),
    },
    custodian: 'anthropic-slots',
  }
}

function anthropicUnreadScopeEntry(
  scope: Pick<AccountScope, 'name' | 'uuid' | 'email'>,
  unreadError: string,
): WalletEntry {
  const note = `credentials could not be read (${unreadError})`
  return {
    id: `anthropic:oauth:${scope.name}`,
    provider: 'anthropic',
    kind: 'subscription-oauth',
    label: `Claude account (unverified — ${note})`,
    ...(scope.email || scope.uuid
      ? {
          identity: {
            ...(scope.email ? { email: scope.email } : {}),
            ...(scope.uuid ? { accountId: scope.uuid } : {}),
          },
        }
      : {}),
    state: 'unverified',
    stateNote: note,
    custodian: 'anthropic-slots',
  }
}

function storedAnthropicCredential(): AnthropicCredentialFacts | undefined {
  try {
    return getSecureStorage().read()?.claudeAiOauth ?? undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

const ENTRIES_TTL_MS = 5_000
let entriesMemo: { at: number; key: string; entries: WalletEntry[] } | null = null

function anthropicPreference(): string {
  try {
    return readAnthropicPreferredSource() ?? ''
  } catch (error) {
    passedOver(error)
    return ''
  }
}

function entriesKey(): string {
  let env = ''
  for (const name of credentialEnvNames()) env += `${name}=${hostEnv()[name] ?? ''}\u0000`
  const unread = credentialStoreUnread()
  return `${signInLedgerEpoch()}:${anthropicPreference()}:${unread ? `${unread.code}:${unread.message ?? ''}` : ''}:${env}`
}

let generation = 0

export function credentialGeneration(): string {
  return `${generation}:${entriesKey()}`
}

export function resetWalletEntriesMemo(): void {
  generation += 1
  entriesMemo = null
  activeMemo.clear()
}

export function walletEntries(): WalletEntry[] {
  const key = entriesKey()
  const now = Date.now()
  if (entriesMemo !== null && entriesMemo.key === key && now - entriesMemo.at < ENTRIES_TTL_MS) return entriesMemo.entries
  const entries = composeWalletEntries()
  entriesMemo = { at: now, key, entries }
  return entries
}

function composeWalletEntries(): WalletEntry[] {
  const entries: WalletEntry[] = []

  for (const scope of scanAccountScopes()) {
    if (scope.foreignHarness) continue
    if (scope.authed) {
      entries.push(anthropicScopeEntry(scope, scope.isCurrent ? storedAnthropicCredential() : undefined))
    } else if (scope.unreadError !== undefined) {
      entries.push(anthropicUnreadScopeEntry(scope, scope.unreadError))
    }
  }

  try {
    const { key, source } = getAnthropicApiKeyWithSource({
      skipRetrievingKeyFromApiKeyHelper: true,
    })
    if ((key !== null || source === 'credentials.keyCommand') && source !== 'none' && !isClaudeAISubscriber()) {
      const keyTail = maskedKeyTail(key ?? undefined)
      entries.push({
        id: `anthropic:api-key:${source === 'ANTHROPIC_API_KEY' ? 'env' : source === 'credentials.keyCommand' ? 'helper' : 'managed'}`,
        provider: 'anthropic',
        kind: 'api-key',
        label: `Anthropic API key (${source})`,
        ...(keyTail !== '' ? { keyTail } : {}),
        custodian: 'anthropic-auth',
      })
    }
  } catch (error) {
    passedOver(error)
  }

  if (subscriptionConnected()) {
    const subscription = openaiSubscriptionRef()
    const accountId = subscription?.accountId
    const plan = subscription?.planType
    const email = subscription?.email
    entries.push({
      id: `openai:oauth:${accountId ? accountId.slice(0, 8) : 'subscription'}`,
      provider: 'openai',
      kind: 'subscription-oauth',
      label: subscription?.label ?? 'ChatGPT subscription',
      identity: {
        ...(email ? { email, source: 'receipt' as const } : {}),
        ...(accountId ? { accountId } : {}),
        ...(plan ? { plan } : {}),
      },
      custodian: 'openai-accounts',
    })
  }
  const openaiKey = resolveOpenaiApiKey()
  if (openaiKey) {
    const keyTail = maskedKeyTail(openaiKey.key)
    entries.push({
      id: `openai:api-key:${openaiKey.source}`,
      provider: 'openai',
      kind: 'api-key',
      label: `OpenAI API key (${openaiKey.source})`,
      ...(keyTail !== '' ? { keyTail } : {}),
      custodian: openaiKey.source === 'env' ? 'openai-accounts' : 'provider-secrets',
    })
  }

  const minted = readMintedOpenrouterKey()
  if (minted) {
    const keyTail = maskedKeyTail(minted.key)
    entries.push({
      id: 'openrouter:oauth-key',
      provider: 'openrouter',
      kind: 'api-key',
      label: 'OpenRouter (OAuth-minted key)',
      ...(keyTail !== '' ? { keyTail } : {}),
      custodian: 'openrouter-accounts',
    })
  }
  {
    const envKey = hostEnv().OPENROUTER_API_KEY?.trim()
    const storedKey = readStoredOpenrouterApiKey()
    if (envKey || storedKey) {
      const keyTail = maskedKeyTail(envKey || storedKey)
      entries.push({
        id: `openrouter:api-key:${envKey ? 'env' : 'stored'}`,
        provider: 'openrouter',
        kind: 'api-key',
        label: envKey ? 'OpenRouter API key (env)' : 'OpenRouter API key (stored)',
        ...(keyTail !== '' ? { keyTail } : {}),
        custodian: envKey ? 'openrouter-accounts' : 'provider-secrets',
      })
    }
  }

  {
    const plan = geminiPlanFacts()
    if (plan) {
      entries.push({
        id: 'gemini:plan',
        provider: 'gemini',
        kind: 'subscription-oauth',
        label: geminiPlanLabel(plan),
        ...(plan.email ? { identity: { email: plan.email, source: 'profile' } } : {}),
        custodian: 'gemini-accounts',
      })
    }
  }
  if (geminiOauthConnected()) {
    entries.push({
      id: 'gemini:oauth',
      provider: 'gemini',
      kind: 'oauth',
      label: 'Google account (OAuth)',
      custodian: 'gemini-accounts',
    })
  }
  {
    const geminiKey = resolveGeminiApiKey()
    if (geminiKey) {
      const keyTail = maskedKeyTail(geminiKey.key)
      entries.push({
        id: `gemini:api-key:${geminiKey.source}`,
        provider: 'gemini',
        kind: 'api-key',
        label:
          geminiKey.source === 'env-google'
            ? 'Gemini API key (GOOGLE_API_KEY env)'
            : geminiKey.source === 'env-gemini'
              ? 'Gemini API key (GEMINI_API_KEY env)'
              : 'Gemini API key (stored)',
        ...(keyTail !== '' ? { keyTail } : {}),
        custodian: geminiKey.source === 'stored' ? 'provider-secrets' : 'gemini-accounts',
      })
    }
  }

  if (moonshotStoredTokens()) {
    const region = moonshotLoginRegion()
    entries.push({
      id: 'moonshot:oauth',
      provider: 'moonshot',
      kind: 'oauth',
      label: `Kimi account (device-code sign-in · ${kimiRegionLabel(region)})`,
      host: kimiHostWords(region),
      custodian: 'moonshot-accounts',
    })
  }
  {
    const moonshotKey = resolveMoonshotApiKey()
    if (moonshotKey) {
      const keyTail = maskedKeyTail(moonshotKey.key)
      entries.push({
        id: `moonshot:api-key:${moonshotKey.source}`,
        provider: 'moonshot',
        kind: 'api-key',
        label: moonshotKey.source === 'env' ? 'MOONSHOT_API_KEY (env)' : 'Moonshot API key (stored, auth-scoped)',
        ...(keyTail !== '' ? { keyTail } : {}),
        custodian: moonshotKey.source === 'env' ? 'moonshot-accounts' : 'provider-secrets',
      })
    }
  }

  if (huggingfaceStoredTokens()) {
    const identity = huggingfaceOauthIdentity()
    const username = identity?.username?.trim()
    entries.push({
      id: 'huggingface:oauth',
      provider: 'huggingface',
      kind: 'oauth',
      label: username ? `Hugging Face account (${username})` : 'Hugging Face account (OAuth device flow)',
      identity: username ? { name: username, source: 'profile' } : {},
      custodian: 'huggingface-accounts',
    })
  }
  {
    const envKey = hostEnv().HF_TOKEN?.trim()
    const storedKey = readStoredHuggingfaceApiKey()
    if (envKey || storedKey) {
      const keyTail = maskedKeyTail(envKey || storedKey)
      entries.push({
        id: `huggingface:api-key:${envKey ? 'env' : 'stored'}`,
        provider: 'huggingface',
        kind: 'api-key',
        label: envKey ? 'HF_TOKEN (env)' : 'Hugging Face token (stored, auth-scoped)',
        ...(keyTail !== '' ? { keyTail } : {}),
        custodian: envKey ? 'huggingface-accounts' : 'provider-secrets',
      })
    }
  }

  return entries
}

export type NotLoggedInGate =
  | { state: 'ok' }
  | { state: 'not-logged-in' }
  | { state: 'provider-missing'; missingProvider: string; steering: string }

export function notLoggedInGateDecision(
  entries: readonly WalletEntry[],
  route: string | null,
): NotLoggedInGate {
  if (route !== 'anthropic' && route !== 'openai') return { state: 'ok' }
  const openaiConnected = entries.some(e => e.provider === 'openai')
  const anthropicConnected = entries.some(e => e.provider === 'anthropic')
  const sessionProviderConnected = route === 'openai' ? openaiConnected : anthropicConnected
  if (sessionProviderConnected) return { state: 'ok' }
  if (entries.length === 0) return { state: 'not-logged-in' }
  const missingProvider = providerDisplayName(route)
  const { familyRouteWords } =
    require('../roads/accountSlots.js') as typeof import('../roads/accountSlots.js')
  return {
    state: 'provider-missing',
    missingProvider,
    steering: `No ${missingProvider} account for the current model · /model switches to a connected provider · ${familyRouteWords(route)} adds one`,
  }
}

export function activeWalletEntry(provider: WalletProvider): WalletEntry | undefined {
  const key = entriesKey()
  const now = Date.now()
  const hit = activeMemo.get(provider)
  if (hit !== undefined && hit.key === key && now - hit.at < ENTRIES_TTL_MS) return hit.entry
  const entry = composeActiveWalletEntry(provider)
  activeMemo.set(provider, { at: now, key, entry })
  return entry
}

const activeMemo = new Map<WalletProvider, { at: number; key: string; entry: WalletEntry | undefined }>()

function composeActiveWalletEntry(provider: WalletProvider): WalletEntry | undefined {
  const entries = walletEntries()
  if (provider === 'openrouter') {
    const active = resolveOpenrouterApiKey()
    if (!active) return undefined
    return entries.find(
      e =>
        e.provider === 'openrouter' &&
        (active.source === 'oauth' ? e.id === 'openrouter:oauth-key' : e.id.startsWith('openrouter:api-key')),
    )
  }
  if (provider === 'gemini') {
    const active = resolveGeminiAccount()
    if (!active) return undefined
    return entries.find(
      e =>
        e.provider === 'gemini' &&
        (active.kind === 'oauth' ? e.kind === 'oauth' : active.kind === 'plan' ? e.kind === 'subscription-oauth' : e.kind === 'api-key'),
    )
  }
  if (provider === 'openai') {
    const active = resolveOpenaiAccount()
    if (!active) return undefined
    return entries.find(
      e =>
        e.provider === 'openai' &&
        (active.kind === 'chatgpt-subscription'
          ? e.kind === 'subscription-oauth'
          : e.kind === 'api-key'),
    )
  }
  if (provider === 'moonshot') {
    const active = resolveMoonshotAccount()
    if (!active) return undefined
    return entries.find(
      e =>
        e.provider === 'moonshot' &&
        (active.kind === 'kimi-oauth' ? e.kind === 'oauth' : e.id === `moonshot:api-key:${active.keySource}`),
    )
  }
  if (provider === 'huggingface') {
    const active = resolveHuggingfaceApiKey()
    if (!active) return undefined
    return entries.find(
      e =>
        e.provider === 'huggingface' &&
        (active.source === 'oauth' ? e.kind === 'oauth' : e.id === `huggingface:api-key:${active.source}`),
    )
  }
  const apiKeyEntry = entries.find(e => e.provider === 'anthropic' && e.kind === 'api-key')
  if (apiKeyEntry) return apiKeyEntry
  const scopes = scanAccountScopes()
  const current = scopes.find(s => s.isCurrent && s.authed && !s.foreignHarness)
  if (current) {
    return entries.find(e => e.id === `anthropic:oauth:${current.name}`)
  }
  const unreadCurrent = scopes.find(s => s.isCurrent && !s.foreignHarness && s.unreadError !== undefined)
  if (unreadCurrent) {
    return entries.find(e => e.id === `anthropic:oauth:${unreadCurrent.name}`)
  }
  return undefined
}
