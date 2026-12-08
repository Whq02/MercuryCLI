import { createServer, type Server } from 'node:http'
import { createSignInResultSlot, type SignInRefusalAnswer } from '../../../platform/network/signInResultSlot.js'
import { signInPageLook } from '../../../screen/widgets/signInPageLook.js'
import { googleRedirectWords, isGoogleRedirect } from './geminiRedirect.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { durableAtomicPublishSync } from '../../../platform/substrate/durablePublish.js'
import { getAuthConfigHomeDir } from '../../../platform/environment/envUtils.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { refuseProofWriteIntoAccountStore } from '../proofHomeGuard.js'
import { getApiFetch, getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { getUserAgent } from '../requestHeaders.js'
import { credentialFingerprint } from '../../sign-in/account-ledger/credentialIdentity.js'
import { openBrowser } from '../../../platform/host-os/browser.js'
import {
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
} from '../../sign-in/oauth/crypto.js'
import { credentialFileUnwritten, credentialJsonToWriteOver, probeCredentialJson, readStoredGeminiApiKey } from '../../sign-in/account-ledger/providerSecrets.js'
import { resolveProviderKeyCommand } from '../providerKeyCommand.js'
import { recordSignIn, noteCredentialChange } from '../../sign-in/account-ledger/signInLedger.js'
import { lockedRefresh } from '../../sign-in/lifecycle/lockedRefresh.js'
import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import {
  ANTIGRAVITY_OAUTH_CLIENT_ID,
  ANTIGRAVITY_OAUTH_CLIENT_SECRET,
  ANTIGRAVITY_OAUTH_SCOPE,
  antigravityUserAgent,
  peekAntigravityClient,
} from './antigravityClientContract.js'
import { antigravityCodeAssistBases, discoverGeminiPlan, geminiPlanTierWords, type GeminiPlanTierFacts } from './geminiPlanAccess.js'
import {
  GEMINI_AI_PLAN_CALLBACK_PATH,
  GEMINI_AI_PLAN_CONNECTIONS_PAGE,
  GEMINI_AI_PLAN_LABEL,
  GEMINI_AI_PLAN_NO_REFRESH_WORDS,
  GEMINI_AI_PLAN_NO_SCOPE_WORDS,
  GEMINI_AI_PLAN_REFRESH_DEADLINE_MS,
  GEMINI_AI_PLAN_SCOPE,
  GeminiAiPlanTokenError,
  exchangeGeminiAiPlanCode,
  geminiAiPlanAddress,
  geminiAiPlanAddressRefusedWords,
  geminiAiPlanAuthorizeUrl,
  geminiAiPlanClient,
  geminiAiPlanClientRefusedWords,
  refreshGeminiAiPlanTokens,
  revokeGeminiAiPlanGrant,
  verifyGeminiAiPlanIdToken,
} from './geminiAiPlan.js'
import { geminiAiPlanDpopKeyOf, makeGeminiAiPlanDpopKey, type GeminiAiPlanDpopKey } from './geminiAiPlanDpop.js'
import { geminiKeyRoad, type GeminiInteractionsRoad } from './geminiInteractionsCodec.js'
import { usagePollTtlMs } from '../usageFreshness.js'
import { passedOver, passedOverAs } from '../../../platform/errors/passedOver.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { startTimeout } from '../../../platform/async/timers.js'


const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'
const GOOGLE_OAUTH_AUTH_BASE = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_OAUTH_TOKEN_BASE = 'https://oauth2.googleapis.com/token'
const GOOGLE_OAUTH_REVOKE_BASE = 'https://oauth2.googleapis.com/revoke'
const GEMINI_OAUTH_SCOPE =
  'https://www.googleapis.com/auth/cloud-platform https://www.googleapis.com/auth/generative-language.retriever'
const GEMINI_REDIRECT_PORT = 1457
const GEMINI_REDIRECT_URI = `http://127.0.0.1:${GEMINI_REDIRECT_PORT}/oauth2/callback`
const GEMINI_PLAN_REDIRECT_PORT = 51121
const GEMINI_PLAN_REDIRECT_PATH = '/oauth-callback'
export const GEMINI_PLAN_REDIRECT_URI = `http://127.0.0.1:${GEMINI_PLAN_REDIRECT_PORT}${GEMINI_PLAN_REDIRECT_PATH}`
const GOOGLE_USERINFO_BASE = 'https://www.googleapis.com'

const LOGIN_EXCHANGE_TIMEOUT_MS = 15_000

export function geminiApiBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  return flagEnv('MERCURY_GEMINI_API_BASE', env)?.trim() || GEMINI_API_BASE
}

export function geminiKeyInteractionsRoad(model: string, env: NodeJS.ProcessEnv = hostEnv()): GeminiInteractionsRoad | undefined {
  const road = geminiKeyRoad(model)
  return road !== undefined && activeGeminiSource(env)?.kind === 'api-key' && geminiAiPlanAddress('api', geminiApiBase(env)) !== undefined ? road : undefined
}
function googleOauthAuthBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  return flagEnv('MERCURY_GEMINI_OAUTH_AUTH_BASE', env)?.trim() || GOOGLE_OAUTH_AUTH_BASE
}
function googleOauthTokenBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  return flagEnv('MERCURY_GEMINI_OAUTH_TOKEN_BASE', env)?.trim() || GOOGLE_OAUTH_TOKEN_BASE
}
function googleOauthRevokeBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  return flagEnv('MERCURY_GEMINI_OAUTH_REVOKE_BASE', env)?.trim() || GOOGLE_OAUTH_REVOKE_BASE
}
function googleUserinfoBase(env: NodeJS.ProcessEnv = hostEnv()): string {
  const pinned = (env === hostEnv() ? flagEnv('MERCURY_GOOGLE_USERINFO_BASE') : flagEnv('MERCURY_GOOGLE_USERINFO_BASE', env))?.trim()
  return (pinned && /^https?:\/\//i.test(pinned) ? pinned : GOOGLE_USERINFO_BASE).replace(/\/+$/, '')
}


const GEMINI_AUTH_VERSION = 1
const AUTH_FILE_NAME = '.gemini-auth.json'

interface GeminiStoredTokens {
  accessToken: string
  refreshToken: string
  accessTokenExpiresAtMs?: number
  scope?: string
}

interface GeminiOauthClientConfig {
  clientId: string
  clientSecret?: string
}

interface GeminiPlanStored {
  tokens: GeminiStoredTokens
  projectId: string
  email?: string
  tier?: GeminiPlanTierFacts
  tierReadAtMs?: number
  lastRefreshMs?: number
}

interface GeminiAiPlanStored {
  tokens: GeminiStoredTokens
  subject: string
  email?: string
  clientId: string
  dpopKey: GeminiAiPlanDpopKey
  dpopNonce?: string
  lastRefreshMs?: number
}

export type GeminiSourceKind = 'oauth' | 'api-key' | 'plan' | 'ai-plan'

interface GeminiAuthFile {
  version: number
  client?: GeminiOauthClientConfig
  tokens?: GeminiStoredTokens
  plan?: GeminiPlanStored
  aiPlan?: GeminiAiPlanStored
  aiPlanConsent?: { email?: string }
  lastRefreshMs?: number
  preferredSource?: GeminiSourceKind
  [k: string]: unknown
}

function storedAiPlanOf(file: GeminiAuthFile | null): GeminiAiPlanStored | undefined {
  const aiPlan = file?.aiPlan
  if (!aiPlan || typeof aiPlan !== 'object') return undefined
  const tokens = aiPlan.tokens
  if (!tokens || typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string') return undefined
  if (typeof aiPlan.subject !== 'string' || aiPlan.subject === '' || typeof aiPlan.clientId !== 'string' || aiPlan.clientId === '') return undefined
  return geminiAiPlanDpopKeyOf(aiPlan.dpopKey) ? aiPlan : undefined
}

function aiPlanOf(file: GeminiAuthFile | null): GeminiAiPlanStored | undefined {
  const aiPlan = storedAiPlanOf(file)
  return aiPlan?.tokens.refreshToken ? aiPlan : undefined
}

function shownAiPlanOf(aiPlan: GeminiAiPlanStored | undefined, env: NodeJS.ProcessEnv): GeminiAiPlanStored | undefined {
  return aiPlan !== undefined && geminiAiPlanClient(env)?.clientId === aiPlan.clientId ? aiPlan : undefined
}

function storedPlanOf(file: GeminiAuthFile | null): GeminiPlanStored | undefined {
  const plan = file?.plan
  if (!plan || typeof plan !== 'object') return undefined
  const tokens = plan.tokens
  if (!tokens || typeof tokens.accessToken !== 'string' || typeof tokens.refreshToken !== 'string') return undefined
  if (typeof plan.projectId !== 'string' || plan.projectId === '') return undefined
  return plan
}

function planOf(file: GeminiAuthFile | null): GeminiPlanStored | undefined {
  const plan = storedPlanOf(file)
  return plan?.tokens.refreshToken ? plan : undefined
}

function authFilePath(): string {
  return join(getAuthConfigHomeDir(), AUTH_FILE_NAME)
}

let authFileUnreadSaid: string | undefined

function readAuthFile(): GeminiAuthFile | null {
  const read = probeCredentialJson(authFilePath())
  if (read.state === 'ok') return read.file as GeminiAuthFile
  if (read.state !== 'absent') {
    const why = read.state === 'unreadable' ? read.message : `it is ${read.why}`
    if (why !== authFileUnreadSaid) {
      authFileUnreadSaid = why
      logError(new Error(`the Gemini auth file ${AUTH_FILE_NAME} could not be read (${why}), so its stored tokens, plan and accounts are not used`))
    }
  }
  return null
}

function writeAuthFile(mutate: (file: GeminiAuthFile) => GeminiAuthFile): void {
  refuseProofWriteIntoAccountStore(getAuthConfigHomeDir(), `the auth file ${AUTH_FILE_NAME}`)
  mkdirSync(getAuthConfigHomeDir(), { recursive: true })
  const existing = (credentialJsonToWriteOver('The Gemini auth file', 'gemini-auth', authFilePath()) as GeminiAuthFile | null) ?? { version: GEMINI_AUTH_VERSION }
  const next = mutate({ ...existing, version: GEMINI_AUTH_VERSION })
  const path = authFilePath()
  try {
    durableAtomicPublishSync(path, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  } catch (error) {
    throw credentialFileUnwritten('The Gemini auth file', path, error)
  }
  try {
    chmodSync(path, 0o600)
  } catch (error) {
    passedOver(error)
  }
  noteCredentialChange()
}

export function geminiAuthPathForDisplay(): string {
  return authFilePath()
}


export function geminiOauthClientConfig(
  env: NodeJS.ProcessEnv = hostEnv(),
): (GeminiOauthClientConfig & { source: 'env' | 'stored' }) | undefined {
  const envId = flagEnv('MERCURY_GEMINI_OAUTH_CLIENT_ID', env)?.trim()
  if (envId) {
    const envSecret = flagEnv('MERCURY_GEMINI_OAUTH_CLIENT_SECRET', env)?.trim()
    return { clientId: envId, ...(envSecret ? { clientSecret: envSecret } : {}), source: 'env' }
  }
  const stored = readAuthFile()?.client
  if (stored?.clientId?.trim()) {
    return {
      clientId: stored.clientId.trim(),
      ...(stored.clientSecret?.trim() ? { clientSecret: stored.clientSecret.trim() } : {}),
      source: 'stored',
    }
  }
  return undefined
}

export const GEMINI_CLIENT_STORED_UNVERIFIED_NOTE =
  'If Google shows invalid_client, press esc and correct the client ID here.'

export function writeGeminiOauthClientConfig(config: GeminiOauthClientConfig | null): void {
  writeAuthFile(file => {
    const next = { ...file }
    if (config === null || !config.clientId.trim()) delete next.client
    else
      next.client = {
        clientId: config.clientId.trim(),
        ...(config.clientSecret?.trim() ? { clientSecret: config.clientSecret.trim() } : {}),
      }
    return next
  })
}


type GeminiKeySource = 'env-google' | 'env-gemini' | 'stored'

export interface GeminiAccountRef {
  provider: 'gemini'
  kind: GeminiSourceKind
  label: string
  keySource?: GeminiKeySource
}

interface GeminiPlanFacts {
  email?: string
  tier?: GeminiPlanTierFacts
  tierReadAtMs?: number
  projectId: string
}

export function geminiPlanConnected(): boolean {
  return planOf(readAuthFile()) !== undefined
}

function planFactsOf(plan: GeminiPlanStored): GeminiPlanFacts {
  return {
    ...(plan.email ? { email: plan.email } : {}),
    ...(plan.tier ? { tier: plan.tier } : {}),
    ...(plan.tierReadAtMs !== undefined ? { tierReadAtMs: plan.tierReadAtMs } : {}),
    projectId: plan.projectId,
  }
}

export function geminiPlanFacts(): GeminiPlanFacts | undefined {
  const plan = planOf(readAuthFile())
  return plan ? planFactsOf(plan) : undefined
}

export function geminiExpiredSignIns(env: NodeJS.ProcessEnv = hostEnv()): { plan?: GeminiPlanFacts; aiPlan?: GeminiAiPlanFacts; oauth: boolean } {
  const file = readAuthFile()
  const plan = storedPlanOf(file)
  const aiPlan = shownAiPlanOf(storedAiPlanOf(file), env)
  return {
    ...(plan && plan.tokens.refreshToken === '' ? { plan: planFactsOf(plan) } : {}),
    ...(aiPlan && aiPlan.tokens.refreshToken === '' ? { aiPlan: aiPlanFactsOf(aiPlan) } : {}),
    oauth: file?.tokens?.refreshToken === '',
  }
}

interface GeminiAiPlanFacts {
  subject: string
  email?: string
}

function aiPlanFactsOf(aiPlan: GeminiAiPlanStored): GeminiAiPlanFacts {
  return { subject: aiPlan.subject, ...(aiPlan.email ? { email: aiPlan.email } : {}) }
}

export function geminiAiPlanFacts(env: NodeJS.ProcessEnv = hostEnv()): GeminiAiPlanFacts | undefined {
  const aiPlan = shownAiPlanOf(aiPlanOf(readAuthFile()), env)
  return aiPlan ? aiPlanFactsOf(aiPlan) : undefined
}

export function geminiAiPlanConnected(env: NodeJS.ProcessEnv = hostEnv()): boolean {
  return geminiAiPlanFacts(env) !== undefined
}

export function disconnectGeminiAiPlan(): void {
  writeAuthFile(file => {
    const next = { ...file }
    delete next.aiPlan
    delete next.aiPlanConsent
    if (next.preferredSource === 'ai-plan') delete next.preferredSource
    return next
  })
}

export async function disconnectGeminiAiPlanAtGoogle(opts?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<{ ok: boolean; receipt: string }> {
  const aiPlan = storedAiPlanOf(readAuthFile())
  const revokeUrl = geminiAiPlanAddress('revoke', googleOauthRevokeBase(opts?.env ?? hostEnv()))
  const revoked = !aiPlan?.tokens.refreshToken
    ? { revoked: true as const }
    : revokeUrl === undefined
      ? { revoked: false as const, said: geminiAiPlanAddressRefusedWords('revoke') }
      : await revokeGeminiAiPlanGrant({ revokeUrl, fetchImpl: opts?.fetchImpl ?? getApiFetch(), ...(opts?.signal ? { signal: opts.signal } : {}) }, aiPlan.tokens.refreshToken)
  disconnectGeminiAiPlan()
  return revoked.revoked
    ? { ok: true, receipt: `Gemini: the ${GEMINI_AI_PLAN_LABEL} is disconnected — Google revoked Mercury's access and nothing of it stays on this device.` }
    : { ok: false, receipt: `Gemini: the ${GEMINI_AI_PLAN_LABEL} is signed out on this device, but Google did not confirm the disconnect (Google said: ${revoked.said}) — remove Mercury at ${GEMINI_AI_PLAN_CONNECTIONS_PAGE}.` }
}

export function geminiPlanLabel(facts: Pick<GeminiPlanFacts, 'tier'> | undefined): string {
  return `Google sign-in (${geminiPlanTierWords(facts?.tier)})`
}

export function disconnectGeminiPlan(): void {
  writeAuthFile(file => {
    const next = { ...file }
    delete next.plan
    if (next.preferredSource === 'plan') delete next.preferredSource
    return next
  })
}

export function resolveGeminiApiKey(
  env: NodeJS.ProcessEnv = hostEnv(),
): { key: string; source: GeminiKeySource } | undefined {
  const googleKey = env.GOOGLE_API_KEY?.trim()
  if (googleKey) return { key: googleKey, source: 'env-google' }
  const geminiKey = env.GEMINI_API_KEY?.trim()
  if (geminiKey) return { key: geminiKey, source: 'env-gemini' }
  const fromCommand = resolveProviderKeyCommand('gemini')
  if (fromCommand) return { key: fromCommand, source: 'stored' }
  const stored = readStoredGeminiApiKey()
  return stored ? { key: stored, source: 'stored' } : undefined
}

export function geminiOauthConnected(): boolean {
  return Boolean(readAuthFile()?.tokens?.refreshToken)
}

export function geminiOauthRef(): GeminiAccountRef | undefined {
  if (!geminiOauthConnected()) return undefined
  return { provider: 'gemini', kind: 'oauth', label: 'Google account (OAuth)' }
}

export function readPreferredGeminiSource(): GeminiSourceKind | undefined {
  const value = readAuthFile()?.preferredSource
  return value === 'oauth' || value === 'api-key' || value === 'plan' || value === 'ai-plan' ? value : undefined
}

export function geminiSourceIdentity(
  sourceKind: GeminiSourceKind,
  env: NodeJS.ProcessEnv = hostEnv(),
): string {
  if (sourceKind === 'api-key') return credentialFingerprint(resolveGeminiApiKey(env)?.key)
  if (sourceKind === 'plan') {
    const plan = planOf(readAuthFile())
    return credentialFingerprint(plan?.tokens.refreshToken ?? plan?.tokens.accessToken)
  }
  if (sourceKind === 'ai-plan') {
    const aiPlan = aiPlanOf(readAuthFile())
    return credentialFingerprint(aiPlan?.tokens.refreshToken ?? aiPlan?.tokens.accessToken)
  }
  const tokens = readAuthFile()?.tokens
  return credentialFingerprint(tokens?.refreshToken ?? tokens?.accessToken)
}

export function geminiSourceMatchesCredential(sourceKind: GeminiSourceKind, credential: string): boolean {
  const file = readAuthFile()
  const current = sourceKind === 'api-key' ? resolveGeminiApiKey()?.key : sourceKind === 'plan' ? planOf(file)?.tokens.accessToken : sourceKind === 'ai-plan' ? aiPlanOf(file)?.tokens.accessToken : file?.tokens?.accessToken
  return credential !== '' && credential === current
}

const SECRET_MASK = '«masked»'
const SECRET_SHAPES = [/ya29\.[A-Za-z0-9._-]+/g, /AIza[A-Za-z0-9_-]{20,}/g, /1\/\/[A-Za-z0-9._-]{20,}/g]

export function maskGeminiSecrets(text: string, env: NodeJS.ProcessEnv = hostEnv()): string {
  const file = readAuthFile()
  const material = [
    file?.tokens?.accessToken,
    file?.tokens?.refreshToken,
    file?.plan?.tokens?.accessToken,
    file?.plan?.tokens?.refreshToken,
    file?.aiPlan?.tokens?.accessToken,
    file?.aiPlan?.tokens?.refreshToken,
    file?.aiPlan?.dpopKey?.d,
    file?.client?.clientSecret,
    file?.client?.clientId,
    resolveGeminiApiKey(env)?.key,
  ].filter((value): value is string => typeof value === 'string' && value.length >= 8)
  let masked = text
  for (const secret of material) masked = masked.split(secret).join(SECRET_MASK)
  for (const shape of SECRET_SHAPES) masked = masked.replace(shape, SECRET_MASK)
  return masked
}

export function writePreferredGeminiSource(kind: GeminiSourceKind | null): void {
  writeAuthFile(file => {
    const next = { ...file }
    if (kind === null) delete next.preferredSource
    else next.preferredSource = kind
    return next
  })
}

export const GEMINI_PLAN_ENDED_WORDS = 'Your Google sign-in ended. Sign in again or choose your Gemini API key in /logins.'

type GeminiActiveSource = GeminiAccountRef | { kind: 'ended-plan' } | undefined

export function activeGeminiSource(env: NodeJS.ProcessEnv = hostEnv()): GeminiActiveSource {
  const oauth = geminiOauthRef()
  const key = resolveGeminiApiKey(env)
  const keyRef = (): GeminiAccountRef | undefined =>
    key
      ? {
          provider: 'gemini',
          kind: 'api-key',
          label:
            key.source === 'env-google'
              ? 'Gemini API key (GOOGLE_API_KEY env)'
              : key.source === 'env-gemini'
                ? 'Gemini API key (GEMINI_API_KEY env)'
                : 'Gemini API key (stored)',
          keySource: key.source,
        }
      : undefined
  const file = readAuthFile()
  const stored = storedPlanOf(file)
  const planRef = (kind: 'plan' | 'ai-plan', label: string, tokens?: GeminiStoredTokens): GeminiActiveSource =>
    tokens === undefined ? undefined : tokens.refreshToken ? { provider: 'gemini', kind, label } : { kind: 'ended-plan' }
  const plan = planRef('plan', geminiPlanLabel(stored), stored?.tokens)
  const aiPlan = planRef('ai-plan', GEMINI_AI_PLAN_LABEL, shownAiPlanOf(storedAiPlanOf(file), env)?.tokens)
  const preferred = file?.preferredSource
  if (preferred === 'api-key') return keyRef() ?? plan ?? aiPlan ?? oauth
  if (preferred === 'oauth') return oauth ?? plan ?? aiPlan ?? keyRef()
  if (preferred === 'ai-plan') return aiPlan ?? plan ?? oauth ?? keyRef()
  return plan ?? aiPlan ?? oauth ?? keyRef()
}

export function resolveGeminiAccount(env: NodeJS.ProcessEnv = hostEnv()): GeminiAccountRef | undefined {
  const source = activeGeminiSource(env)
  return source?.kind === 'ended-plan' ? undefined : source
}

const REFRESH_SKEW_MS = 5 * 60_000
const refreshOauth = lockedRefresh<GeminiStoredTokens>()
const refreshPlan = lockedRefresh<GeminiStoredTokens>()
const refreshAiPlan = lockedRefresh<GeminiStoredTokens & { dpopNonce?: string }>()

function tokensFresh(tokens: GeminiStoredTokens | undefined, nowMs: number): boolean {
  return Boolean(
    tokens?.accessToken &&
      tokens.accessTokenExpiresAtMs !== undefined &&
      tokens.accessTokenExpiresAtMs - nowMs > REFRESH_SKEW_MS,
  )
}

async function postGoogleToken(
  body: URLSearchParams,
  fetchImpl: typeof fetch,
  env: NodeJS.ProcessEnv,
): Promise<Record<string, unknown>> {
  const url = googleOauthTokenBase(env)
  let response: Response
  try {
    response = await fetchWithProviderDeadline(fetchImpl, 'gemini', LOGIN_EXCHANGE_TIMEOUT_MS, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': getUserAgent(),
      },
      body: body.toString(),
      ...(getProxyFetchOptions() as Record<string, unknown>),
      redirect: 'error',
    } as RequestInit)
  } catch (error) {
    throw new Error(`google token endpoint unreachable (${url}): ${errorMessageWithCause(error)}`)
  }
  if (!response.ok) {
    let oauthError = ''
    try {
      const body = (await response.json()) as Record<string, unknown>
      if (typeof body.error === 'string' && body.error !== '') oauthError = body.error
    } catch (error) {
      passedOver(error)
    }
    throw new Error(
      `google token endpoint returned HTTP ${response.status}${oauthError ? ` (${oauthError})` : ''}`,
    )
  }
  return (await response.json()) as Record<string, unknown>
}

function tokensFromTokenResponse(
  raw: Record<string, unknown>,
  fallbackRefreshToken: string | undefined,
  now: () => number,
): GeminiStoredTokens {
  const accessToken = typeof raw.access_token === 'string' ? raw.access_token : ''
  const refreshToken =
    typeof raw.refresh_token === 'string' && raw.refresh_token
      ? raw.refresh_token
      : (fallbackRefreshToken ?? '')
  const expiresInS = typeof raw.expires_in === 'number' ? raw.expires_in : undefined
  const scope = typeof raw.scope === 'string' ? raw.scope : undefined
  if (!accessToken) throw new Error('google token endpoint returned no access token')
  return {
    accessToken,
    refreshToken,
    ...(expiresInS !== undefined ? { accessTokenExpiresAtMs: now() + expiresInS * 1000 } : {}),
    ...(scope ? { scope } : {}),
  }
}

interface GoogleRefreshOptions {
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  now?: () => number
  force?: boolean
  signal?: AbortSignal
}

async function refreshedGoogleTokens(
  refresh: ReturnType<typeof lockedRefresh<GeminiStoredTokens>>,
  opts: GoogleRefreshOptions | undefined,
  read: () => GeminiStoredTokens | undefined,
  stored: (file: GeminiAuthFile, pair: GeminiStoredTokens, nowMs: number) => GeminiAuthFile,
  client: Record<string, string> | undefined,
): Promise<GeminiStoredTokens | undefined> {
  const env = opts?.env ?? hostEnv()
  const now = opts?.now ?? Date.now
  const answer = await refresh({
    path: authFilePath(),
    exchangeDeadlineMs: LOGIN_EXCHANGE_TIMEOUT_MS,
    force: opts?.force === true,
    ...(opts?.signal ? { signal: opts.signal } : {}),
    read,
    write: pair => writeAuthFile(file => stored(file, pair, now())),
    fresh: pair => tokensFresh(pair, now()),
    exchange: async old => {
      if (!client) throw new Error('no Google OAuth client is configured')
      const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: old.refreshToken, ...client })
      try {
        const raw = await postGoogleToken(body, opts?.fetchImpl ?? getApiFetch(), env)
        return { state: 'refreshed', pair: tokensFromTokenResponse(raw, old.refreshToken, now) }
      } catch (error) {
        if (error instanceof Error && (/\(invalid_grant\)$/.test(error.message) || (refresh === refreshPlan && /\(unauthorized_client\)$/.test(error.message)))) return { state: 'dead', error }
        throw error
      }
    },
  })
  switch (answer.state) {
    case 'refreshed':
    case 'current':
      return answer.pair
    case 'busy':
    case 'failed':
      return client ? answer.pair : undefined
    case 'absent':
    case 'dead':
      return undefined
  }
}

export async function currentGeminiTokens(opts?: GoogleRefreshOptions): Promise<GeminiStoredTokens | undefined> {
  const client = geminiOauthClientConfig(opts?.env ?? hostEnv())
  return refreshedGoogleTokens(
    refreshOauth,
    opts,
    () => readAuthFile()?.tokens,
    (file, pair, nowMs) => ({ ...file, tokens: pair, lastRefreshMs: nowMs }),
    client && { client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) },
  )
}

export async function currentGeminiPlanTokens(opts?: GoogleRefreshOptions): Promise<GeminiStoredTokens | undefined> {
  return refreshedGoogleTokens(
    refreshPlan,
    opts,
    () => planOf(readAuthFile())?.tokens,
    (file, pair, nowMs) => {
      const kept = storedPlanOf(file)
      return kept ? { ...file, plan: { ...kept, tokens: pair, lastRefreshMs: nowMs } } : file
    },
    { client_id: ANTIGRAVITY_OAUTH_CLIENT_ID, client_secret: ANTIGRAVITY_OAUTH_CLIENT_SECRET },
  )
}

export function noteGeminiAiPlanConsentNeeded(): void {
  writeAuthFile(file => {
    const email = storedAiPlanOf(file)?.email
    return { ...file, aiPlanConsent: email ? { email } : {} }
  })
}

export async function currentGeminiAiPlanTokens(opts?: GoogleRefreshOptions): Promise<GeminiStoredTokens | undefined> {
  const env = opts?.env ?? hostEnv()
  const now = opts?.now ?? Date.now
  const held = aiPlanOf(readAuthFile())
  const client = geminiAiPlanClient(env)
  if (!held || !client || client.clientId !== held.clientId) return undefined
  const answer = await refreshAiPlan({
    path: authFilePath(),
    exchangeDeadlineMs: GEMINI_AI_PLAN_REFRESH_DEADLINE_MS,
    force: opts?.force === true,
    ...(opts?.signal ? { signal: opts.signal } : {}),
    read: () => {
      const aiPlan = aiPlanOf(readAuthFile())
      return aiPlan && { ...aiPlan.tokens, ...(aiPlan.dpopNonce ? { dpopNonce: aiPlan.dpopNonce } : {}) }
    },
    write: ({ dpopNonce, ...tokens }) =>
      writeAuthFile(file => {
        const kept = storedAiPlanOf(file)
        return kept ? { ...file, aiPlan: { ...kept, tokens, ...(dpopNonce ? { dpopNonce } : {}), lastRefreshMs: now() } } : file
      }),
    fresh: pair => tokensFresh(pair, now()),
    exchange: async old => {
      const key = storedAiPlanOf(readAuthFile())?.dpopKey ?? held.dpopKey
      const tokenUrl = geminiAiPlanAddress('token', googleOauthTokenBase(env))
      if (tokenUrl === undefined) throw new Error(geminiAiPlanAddressRefusedWords('token'))
      try {
        const refreshed = await refreshGeminiAiPlanTokens(
          { tokenUrl, fetchImpl: opts?.fetchImpl ?? getApiFetch(), client, key, now, ...(opts?.signal ? { signal: opts.signal } : {}) },
          { refreshToken: old.refreshToken, ...(old.dpopNonce ? { nonce: old.dpopNonce } : {}) },
        )
        const scope = refreshed.tokens.scope ?? old.scope
        const dpopNonce = refreshed.nonce ?? old.dpopNonce
        return {
          state: 'refreshed',
          pair: {
            accessToken: refreshed.tokens.accessToken,
            refreshToken: refreshed.tokens.refreshToken ?? old.refreshToken,
            accessTokenExpiresAtMs: refreshed.tokens.expiresAtMs,
            ...(scope ? { scope } : {}),
            ...(dpopNonce ? { dpopNonce } : {}),
          },
        }
      } catch (error) {
        if (error instanceof GeminiAiPlanTokenError && error.ends) return { state: 'dead', error }
        throw error
      }
    },
  })
  switch (answer.state) {
    case 'refreshed':
    case 'current':
      return answer.pair
    case 'busy':
    case 'failed':
      return answer.pair.accessTokenExpiresAtMs !== undefined && answer.pair.accessTokenExpiresAtMs > now() ? answer.pair : undefined
    case 'absent':
    case 'dead':
      return undefined
  }
}

export function disconnectGeminiOauth(): void {
  writeAuthFile(file => {
    const next = { ...file }
    delete next.tokens
    delete next.lastRefreshMs
    if (next.preferredSource === 'oauth') delete next.preferredSource
    return next
  })
}


interface GeminiRequestAuth {
  account: GeminiAccountRef
  baseUrl: string
  headers: Record<string, string>
  plan?: { projectId: string; bases: string[] }
}

export async function resolveGeminiRequestAuth(opts?: {
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  sourceKind?: GeminiSourceKind
  forceRefresh?: boolean
  signal?: AbortSignal
}): Promise<GeminiRequestAuth | undefined> {
  const env = opts?.env ?? hostEnv()
  const account = resolveGeminiAccount(env)
  const kind = opts?.sourceKind ?? account?.kind
  if (!kind) return undefined
  if (kind === 'ai-plan') {
    const baseUrl = geminiAiPlanAddress('api', geminiApiBase(env))
    if (baseUrl === undefined) return undefined
    const tokens = await currentGeminiAiPlanTokens({
      ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      env,
      ...(opts?.forceRefresh ? { force: true } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    })
    if (!tokens?.accessToken) return undefined
    return {
      account: { provider: 'gemini', kind: 'ai-plan', label: GEMINI_AI_PLAN_LABEL },
      baseUrl,
      headers: { authorization: `Bearer ${tokens.accessToken}`, 'user-agent': getUserAgent() },
    }
  }
  if (kind === 'plan') {
    const tokens = await currentGeminiPlanTokens({
      ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      env,
      ...(opts?.forceRefresh ? { force: true } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    })
    const facts = geminiPlanFacts()
    if (!tokens?.accessToken || !facts) return undefined
    const bases = antigravityCodeAssistBases(env)
    return {
      account: { provider: 'gemini', kind: 'plan', label: geminiPlanLabel(facts) },
      baseUrl: bases[0]!,
      headers: { authorization: `Bearer ${tokens.accessToken}`, 'user-agent': antigravityUserAgent() },
      plan: { projectId: facts.projectId, bases },
    }
  }
  if (kind === 'api-key') {
    const key = resolveGeminiApiKey(env)
    if (!key) return undefined
    return {
      account: {
        provider: 'gemini',
        kind: 'api-key',
        label:
          key.source === 'env-google'
            ? 'Gemini API key (GOOGLE_API_KEY env)'
            : key.source === 'env-gemini'
              ? 'Gemini API key (GEMINI_API_KEY env)'
              : 'Gemini API key (stored)',
        keySource: key.source,
      },
      baseUrl: geminiApiBase(env),
      headers: { 'x-goog-api-key': key.key },
    }
  }
  const tokens = await currentGeminiTokens({
    ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    env,
    ...(opts?.forceRefresh ? { force: true } : {}),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  })
  if (!tokens?.accessToken) return undefined
  return {
    account: { provider: 'gemini', kind: 'oauth', label: 'Google account (OAuth)' },
    baseUrl: geminiApiBase(env),
    headers: { authorization: `Bearer ${tokens.accessToken}` },
  }
}


export interface GeminiConnectHandles {
  authorizeUrl: string
  result: Promise<GeminiAccountRef>
  completeWithRedirect(pasted: string): void
  cancel(reason?: string): void
  boundLoopbackPort(): number | undefined
}

export function geminiOauthClientMissingCopy(env: NodeJS.ProcessEnv = hostEnv()): string | undefined {
  if (geminiOauthClientConfig(env)) return undefined
  return 'Google OAuth needs your own OAuth client (Google Cloud Console → Credentials → OAuth client ID, type "Desktop app"): set MERCURY_GEMINI_OAUTH_CLIENT_ID (+_SECRET) or store it from this screen. API-key sign-in needs no client.'
}

function buildGeminiAuthorizeUrl(
  env: NodeJS.ProcessEnv,
  clientId: string,
  challenge: string,
  state: string,
): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: GEMINI_REDIRECT_URI,
    scope: GEMINI_OAUTH_SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
  })
  return `${googleOauthAuthBase(env)}?${params.toString()}`
}

export function geminiOauthErrorRemedy(code: string, description?: string): string {
  const detail = description ? ` (${description})` : ''
  if (code === 'access_denied') {
    return (
      'Google refused the sign-in: access_denied' +
      detail +
      ' — your OAuth app is in testing mode and this Google account is not one of its test users. ' +
      'In Google Cloud Console → APIs & Services → OAuth consent screen, add your account under Test users, ' +
      'or publish the app; then retry from /logins.'
    )
  }
  if (code === 'org_internal') {
    return (
      'Google refused the sign-in: org_internal' +
      detail +
      ' — the OAuth app is restricted to its own Google Workspace organization. ' +
      'Sign in with an account from that organization, or set the app user type to External in ' +
      'Google Cloud Console → OAuth consent screen; then retry from /logins.'
    )
  }
  return `Google refused the sign-in: ${code}${detail} — fix the OAuth app in Google Cloud Console, then retry from /logins.`
}

function geminiRefusalAnswer(code: string): SignInRefusalAnswer {
  if (code === 'access_denied') {
    return {
      reasonDetail: 'This Google account is not listed under Test users for your OAuth client.',
      nextStep: { beforeCommand: 'Add this account under Test users in Google Cloud Console, then run', command: '/logins', afterCommand: 'in Mercury.' },
    }
  }
  if (code === 'org_internal') {
    return {
      reasonDetail: 'This OAuth client is restricted to its own Google Workspace organization.',
      nextStep: { beforeCommand: 'Sign in with an account from that organization, or set the user type to External in Google Cloud Console, then run', command: '/logins', afterCommand: 'in Mercury.' },
    }
  }
  return { nextStep: { beforeCommand: 'Fix the OAuth client in Google Cloud Console, then run', command: '/logins', afterCommand: 'in Mercury.' } }
}

interface GeminiConnectOptions {
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  skipBrowserOpen?: boolean
  onListenerIssue?: (message: string) => void
  onAuthorizeUrl?: (authorizeUrl: string) => void
  onSettledAfterCancel?: (ref: GeminiAccountRef) => void
  loopbackPort?: number
}

interface GoogleLoopbackRoad {
  requestedPort: number
  callbackPath: string
  authorizeUrl: string | ((port: number) => string)
  state: string
  exchange: (code: string) => Promise<GeminiAccountRef>
  ownClient: boolean
  landed: (ref: GeminiAccountRef) => { accountLabel: string; planBadge?: string }
  refusal?: (code: string, description?: string) => string
}

type GoogleExchangeEnd = { end: 'settled' | 'disclosed'; ref: GeminiAccountRef } | { end: 'failed'; failure: unknown } | { end: 'ignored' }

function runGoogleLoopbackConnect(road: GoogleLoopbackRoad, opts: GeminiConnectOptions | undefined): GeminiConnectHandles {
  const { requestedPort, state } = road
  const refusal = road.refusal ?? geminiOauthErrorRemedy
  let authorizeUrl = typeof road.authorizeUrl === 'string' ? road.authorizeUrl : ''
  let settle!: (ref: GeminiAccountRef) => void
  let fail!: (error: Error) => void
  const result = new Promise<GeminiAccountRef>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  let server: Server | undefined
  let done = false
  let exchangeInFlight = false
  let cancelledMidExchange = false
  let settled = false
  const doSettle = (ref: GeminiAccountRef): void => {
    if (settled) return
    settled = true
    settle(ref)
  }
  const doFail = (error: Error): void => {
    if (settled) return
    settled = true
    fail(error)
  }

  const closeListener = (): void => {
    answers.end()
    server = undefined
  }

  const finish = async (code: string): Promise<GoogleExchangeEnd> => {
    if (done) return { end: 'ignored' }
    done = true
    exchangeInFlight = true
    try {
      const ref = await road.exchange(code)
      if (cancelledMidExchange) {
        opts?.onSettledAfterCancel?.(ref)
        return { end: 'disclosed', ref }
      }
      doSettle(ref)
      return { end: 'settled', ref }
    } catch (error) {
      doFail(error instanceof Error ? error : new Error(String(error)))
      return { end: 'failed', failure: error }
    } finally {
      exchangeInFlight = false
      closeListener()
    }
  }

  const extractCode = (
    pasted: string,
  ): { code?: string; state?: string; error?: string; errorDescription?: string } => {
    const trimmed = pasted.trim()
    try {
      const url = new URL(trimmed)
      return {
        code: url.searchParams.get('code') ?? undefined,
        state: url.searchParams.get('state') ?? undefined,
        error: url.searchParams.get('error') ?? undefined,
        errorDescription: url.searchParams.get('error_description') ?? undefined,
      }
    } catch {
      return { code: trimmed || undefined }
    }
  }

  const failTerminal = (error: Error): void => {
    if (done) return
    done = true
    closeListener()
    doFail(error)
  }

  const answers = createSignInResultSlot({
    roadKind: 'sign-in',
    look: signInPageLook(),
    providerName: 'Google Gemini',
    authorityName: 'Google',
    callbackPath: road.callbackPath,
    expectedState: () => state,
    exchanging: () => exchangeInFlight,
    redeem: async code => {
      const ended = await finish(code)
      if (ended.end === 'settled') return { outcome: 'connected', ...road.landed(ended.ref) }
      if (ended.end === 'failed') return { outcome: 'exchange-failed', failure: ended.failure }
      return { outcome: 'late', saved: ended.end === 'disclosed' }
    },
    refused: ({ word, query }) => {
      failTerminal(new Error(refusal(word, query.get('error_description') ?? undefined)))
      return road.ownClient ? geminiRefusalAnswer(word) : {}
    },
    shut: () => listener.close(),
  })
  const listener = createServer((req, res) => answers.handle(req, res))
  server = listener
  listener.on('error', error => {
    closeListener()
    const said = error instanceof Error ? error.message : String(error)
    if (authorizeUrl === '') {
      failTerminal(new Error(`loopback listener unavailable (${said}) — the sign-in cannot start`))
      return
    }
    opts?.onListenerIssue?.(`loopback listener unavailable (${said}) — finish by pasting the redirected URL`)
    if (!opts?.skipBrowserOpen) void openBrowser(authorizeUrl)
  })
  listener.listen(requestedPort, '127.0.0.1', () => {
    if (typeof road.authorizeUrl !== 'string') {
      const address = listener.address()
      authorizeUrl = road.authorizeUrl(typeof address === 'object' && address !== null ? address.port : requestedPort)
      opts?.onAuthorizeUrl?.(authorizeUrl)
    }
    if (!opts?.skipBrowserOpen) void openBrowser(authorizeUrl)
  })
  listener.unref?.()

  return {
    get authorizeUrl(): string {
      return authorizeUrl
    },
    result,
    completeWithRedirect(pasted: string): void {
      const extracted = extractCode(pasted)
      if (extracted.error) {
        failTerminal(new Error(refusal(extracted.error, extracted.errorDescription)))
        return
      }
      if (!extracted.code) {
        failTerminal(new Error('no authorization code found in the pasted value'))
        return
      }
      if (extracted.state && extracted.state !== state) {
        failTerminal(new Error('pasted state does not match this sign-in attempt'))
        return
      }
      void finish(extracted.code)
    },
    cancel(reason?: string): void {
      if (exchangeInFlight) cancelledMidExchange = true
      done = true
      answers.release()
      server = undefined
      doFail(new Error(reason ?? 'gemini connect cancelled'))
    },
    boundLoopbackPort(): number | undefined {
      const address = server?.address()
      return typeof address === 'object' && address !== null ? address.port : undefined
    },
  }
}

export function beginGeminiBrowserConnect(opts?: GeminiConnectOptions): GeminiConnectHandles {
  const env = opts?.env ?? hostEnv()
  const requestedPort = opts?.loopbackPort ?? GEMINI_REDIRECT_PORT
  const client = geminiOauthClientConfig(env)
  const verifier = generateCodeVerifier()
  const challenge = generateCodeChallenge(verifier)
  const state = generateState()
  const authorizeUrl = client ? buildGeminiAuthorizeUrl(env, client.clientId, challenge, state) : ''
  const fetchImpl = opts?.fetchImpl ?? getApiFetch()

  if (!client) {
    const result = new Promise<GeminiAccountRef>((_resolve, reject) => {
      startTimeout(() => reject(new Error(geminiOauthClientMissingCopy(env)!)), 0)
    })
    return {
      authorizeUrl: '',
      result,
      completeWithRedirect: () => {},
      cancel: () => {},
      boundLoopbackPort: () => undefined,
    }
  }

  const exchange = async (code: string): Promise<GeminiAccountRef> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: GEMINI_REDIRECT_URI,
      client_id: client.clientId,
      ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
      code_verifier: verifier,
    })
    const raw = await postGoogleToken(body, fetchImpl, env)
    const tokens = tokensFromTokenResponse(raw, undefined, Date.now)
    if (!tokens.refreshToken) {
      throw new Error(
        'google returned no refresh token — remove the app from your Google account access page and retry the connect',
      )
    }
    writeAuthFile(file => ({
      ...file,
      tokens,
      lastRefreshMs: Date.now(),
      preferredSource: 'oauth',
    }))
    recordSignIn('gemini', 'oauth')
    return { provider: 'gemini', kind: 'oauth', label: 'Google account (OAuth)' }
  }

  return runGoogleLoopbackConnect(
    {
      requestedPort,
      callbackPath: '/oauth2/callback',
      authorizeUrl,
      state,
      exchange,
      ownClient: true,
      landed: ref => ({ accountLabel: ref.label }),
    },
    opts,
  )
}

const GEMINI_PLAN_NO_REFRESH_TOKEN_WORDS =
  'Google returned no refresh token for the plan sign-in — sign in again and let the consent screen complete'

function buildGeminiPlanAuthorizeUrl(env: NodeJS.ProcessEnv, challenge: string, state: string): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: ANTIGRAVITY_OAUTH_CLIENT_ID,
    redirect_uri: GEMINI_PLAN_REDIRECT_URI,
    scope: ANTIGRAVITY_OAUTH_SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
  })
  return `${googleOauthAuthBase(env)}?${params.toString()}`
}

async function readGoogleAccountEmail(accessToken: string, fetchImpl: typeof fetch, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const response = await fetchWithProviderDeadline(fetchImpl, 'gemini', LOGIN_EXCHANGE_TIMEOUT_MS, `${googleUserinfoBase(env)}/oauth2/v2/userinfo`, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json', 'user-agent': getUserAgent() },
    ...(getProxyFetchOptions() as Record<string, unknown>),
    redirect: 'manual',
  } as RequestInit).catch(passedOverAs(undefined))
  if (!response) return undefined
  if (isGoogleRedirect(response.status)) {
    await response.body?.cancel().catch(passedOver)
    throw new Error(googleRedirectWords(response.status, 'MERCURY_GOOGLE_USERINFO_BASE'))
  }
  if (!response.ok) return undefined
  try {
    const body = (await response.json()) as Record<string, unknown>
    return typeof body.email === 'string' && body.email.includes('@') && body.email.length < 256 ? body.email : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function beginGeminiPlanBrowserConnect(opts?: GeminiConnectOptions & { sleep?: (ms: number) => Promise<void> }): GeminiConnectHandles {
  const env = opts?.env ?? hostEnv()
  const requestedPort = opts?.loopbackPort ?? GEMINI_PLAN_REDIRECT_PORT
  const verifier = generateCodeVerifier()
  const challenge = generateCodeChallenge(verifier)
  const state = generateState()
  const authorizeUrl = buildGeminiPlanAuthorizeUrl(env, challenge, state)
  const fetchImpl = opts?.fetchImpl ?? getApiFetch()
  void peekAntigravityClient({ env, ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) }).catch(passedOverAs(undefined))

  const exchange = async (code: string): Promise<GeminiAccountRef> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: GEMINI_PLAN_REDIRECT_URI,
      client_id: ANTIGRAVITY_OAUTH_CLIENT_ID,
      client_secret: ANTIGRAVITY_OAUTH_CLIENT_SECRET,
      code_verifier: verifier,
    })
    const raw = await postGoogleToken(body, fetchImpl, env)
    const tokens = tokensFromTokenResponse(raw, undefined, Date.now)
    if (!tokens.refreshToken) throw new Error(GEMINI_PLAN_NO_REFRESH_TOKEN_WORDS)
    const email = await readGoogleAccountEmail(tokens.accessToken, fetchImpl, env)
    const discovered = await discoverGeminiPlan({
      accessToken: tokens.accessToken,
      env,
      ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts?.sleep ? { sleep: opts.sleep } : {}),
    })
    const readAtMs = Date.now()
    writeAuthFile(file => ({
      ...file,
      plan: {
        tokens,
        projectId: discovered.projectId,
        ...(email ? { email } : {}),
        tier: discovered.tier,
        tierReadAtMs: readAtMs,
        lastRefreshMs: readAtMs,
      },
      preferredSource: 'plan',
    }))
    recordSignIn('gemini', 'subscription')
    return { provider: 'gemini', kind: 'plan', label: geminiPlanLabel({ tier: discovered.tier }) }
  }

  return runGoogleLoopbackConnect(
    {
      requestedPort,
      callbackPath: GEMINI_PLAN_REDIRECT_PATH,
      authorizeUrl,
      state,
      exchange,
      ownClient: false,
      landed: ref => {
        const facts = geminiPlanFacts()
        return facts?.email ? { accountLabel: facts.email, ...(facts.tier ? { planBadge: geminiPlanTierWords(facts.tier) } : {}) } : { accountLabel: ref.label }
      },
    },
    opts,
  )
}

export function beginGeminiAiPlanBrowserConnect(opts?: GeminiConnectOptions): GeminiConnectHandles {
  const env = opts?.env ?? hostEnv()
  const client = geminiAiPlanClient(env)
  const authUrl = geminiAiPlanAddress('authorize', googleOauthAuthBase(env))
  const tokenUrl = geminiAiPlanAddress('token', googleOauthTokenBase(env))
  const refused = !client ? `No OAuth client is set for the ${GEMINI_AI_PLAN_LABEL}.` : authUrl === undefined ? geminiAiPlanAddressRefusedWords('authorize') : tokenUrl === undefined ? geminiAiPlanAddressRefusedWords('token') : undefined
  if (!client || authUrl === undefined || tokenUrl === undefined) {
    const result = new Promise<GeminiAccountRef>((_resolve, reject) => {
      startTimeout(() => reject(new Error(refused)), 0)
    })
    return { authorizeUrl: '', result, completeWithRedirect: () => {}, cancel: () => {}, boundLoopbackPort: () => undefined }
  }
  const verifier = generateCodeVerifier()
  const challenge = generateCodeChallenge(verifier)
  const state = generateState()
  const nonce = generateState()
  const consent = readAuthFile()?.aiPlanConsent
  const fetchImpl = opts?.fetchImpl ?? getApiFetch()
  let redirectUri = ''

  const exchange = async (code: string): Promise<GeminiAccountRef> => {
    const key = await makeGeminiAiPlanDpopKey()
    const road = { tokenUrl, fetchImpl, client, key, now: Date.now }
    const tokens = await exchangeGeminiAiPlanCode(road, { code, verifier, redirectUri })
    const identity = verifyGeminiAiPlanIdToken(tokens.idToken, { clientId: client.clientId, nonce, nowMs: Date.now() })
    const planGranted = tokens.scope?.split(' ').includes(GEMINI_AI_PLAN_SCOPE) === true
    if (!tokens.refreshToken || !planGranted) {
      writeAuthFile(file => ({ ...file, aiPlanConsent: identity.email ? { email: identity.email } : {} }))
      throw new Error(tokens.refreshToken ? GEMINI_AI_PLAN_NO_SCOPE_WORDS : GEMINI_AI_PLAN_NO_REFRESH_WORDS)
    }
    const checked = await refreshGeminiAiPlanTokens(road, { refreshToken: tokens.refreshToken })
    const signedAtMs = Date.now()
    writeAuthFile(file => {
      const next: GeminiAuthFile = {
        ...file,
        aiPlan: {
          tokens: {
            accessToken: checked.tokens.accessToken,
            refreshToken: checked.tokens.refreshToken ?? tokens.refreshToken!,
            accessTokenExpiresAtMs: checked.tokens.expiresAtMs,
            scope: checked.tokens.scope ?? tokens.scope!,
          },
          subject: identity.subject,
          ...(identity.email ? { email: identity.email } : {}),
          clientId: client.clientId,
          dpopKey: key,
          ...(checked.nonce ? { dpopNonce: checked.nonce } : {}),
          lastRefreshMs: signedAtMs,
        },
        preferredSource: 'ai-plan',
      }
      delete next.aiPlanConsent
      return next
    })
    recordSignIn('gemini', 'subscription')
    return { provider: 'gemini', kind: 'ai-plan', label: GEMINI_AI_PLAN_LABEL }
  }

  return runGoogleLoopbackConnect(
    {
      requestedPort: opts?.loopbackPort ?? 0,
      callbackPath: GEMINI_AI_PLAN_CALLBACK_PATH,
      authorizeUrl: port => {
        redirectUri = `http://127.0.0.1:${port}${GEMINI_AI_PLAN_CALLBACK_PATH}`
        return geminiAiPlanAuthorizeUrl(authUrl, { clientId: client.clientId, redirectUri, challenge, state, nonce, ...(consent ? { consent } : {}) })
      },
      state,
      exchange,
      ownClient: false,
      landed: ref => ({ accountLabel: geminiAiPlanFacts(env)?.email ?? ref.label, planBadge: GEMINI_AI_PLAN_LABEL }),
      refusal: (code, description) => (code === 'access_denied' ? `The ${GEMINI_AI_PLAN_LABEL} sign-in was cancelled on Google's page — nothing stored.` : geminiAiPlanClientRefusedWords(description ?? code)),
    },
    opts,
  )
}

async function rereadGeminiPlanTier(opts?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number }): Promise<GeminiPlanFacts | undefined> {
  const env = opts?.env ?? hostEnv()
  const tokens = await currentGeminiPlanTokens({ ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), env })
  const before = planOf(readAuthFile())
  if (!tokens?.accessToken || !before) return undefined
  const discovered = await discoverGeminiPlan({ accessToken: tokens.accessToken, env, ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) })
  const readAtMs = (opts?.now ?? Date.now)()
  writeAuthFile(file => {
    const kept = planOf(file)
    if (!kept) return file
    return { ...file, plan: { ...kept, projectId: discovered.projectId, tier: discovered.tier, tierReadAtMs: readAtMs } }
  })
  return geminiPlanFacts()
}

export async function rereadGeminiPlanTierOnShow(opts?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; now?: () => number; force?: boolean }): Promise<GeminiPlanFacts | undefined> {
  const before = planOf(readAuthFile())
  if (!before) return undefined
  const now = (opts?.now ?? Date.now)()
  if (opts?.force !== true && before.tierReadAtMs !== undefined && now - before.tierReadAtMs < usagePollTtlMs()) return geminiPlanFacts()
  return rereadGeminiPlanTier(opts)
}
