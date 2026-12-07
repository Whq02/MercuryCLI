import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { getUserAgent } from '../requestHeaders.js'
import { isProofShapeRun } from '../privacyLevel.js'
import { geminiAiPlanCodeJti, geminiAiPlanRandomJti, signGeminiAiPlanDpopProof, type GeminiAiPlanDpopKey } from './geminiAiPlanDpop.js'

export const GEMINI_AI_PLAN_LABEL = 'Google AI Ultra plan'

const GEMINI_AI_PLAN_ADDRESSES = {
  authorize: { official: 'https://accounts.google.com/o/oauth2/v2/auth', setting: 'MERCURY_GEMINI_OAUTH_AUTH_BASE' },
  token: { official: 'https://oauth2.googleapis.com/token', setting: 'MERCURY_GEMINI_OAUTH_TOKEN_BASE' },
  revoke: { official: 'https://oauth2.googleapis.com/revoke', setting: 'MERCURY_GEMINI_OAUTH_REVOKE_BASE' },
  api: { official: 'https://generativelanguage.googleapis.com/v1beta', setting: 'MERCURY_GEMINI_API_BASE' },
} as const

export type GeminiAiPlanAddressKind = keyof typeof GEMINI_AI_PLAN_ADDRESSES

function canonicalLoopback(configured: string): boolean {
  let url: URL
  try {
    url = new URL(configured)
  } catch {
    return false
  }
  return (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === '[::1]') &&
    url.port !== '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    `${url.origin}${url.pathname}` === configured
  )
}

export function geminiAiPlanAddress(kind: GeminiAiPlanAddressKind, configured: string): string | undefined {
  const { official } = GEMINI_AI_PLAN_ADDRESSES[kind]
  if (configured === official) return official
  return isProofShapeRun() && canonicalLoopback(configured) ? configured : undefined
}

export function geminiAiPlanAddressRefusedWords(kind: GeminiAiPlanAddressKind): string {
  return `The ${GEMINI_AI_PLAN_LABEL} talks only to Google's own addresses, and ${GEMINI_AI_PLAN_ADDRESSES[kind].setting} names another, so nothing was sent.`
}
const TOKEN_DEADLINE_MS = 30_000
export const GEMINI_AI_PLAN_REFRESH_DEADLINE_MS = 3 * TOKEN_DEADLINE_MS
const ENDING_CODES: ReadonlySet<string> = new Set(['invalid_grant', 'unauthorized_client'])

export interface GeminiAiPlanClient {
  clientId: string
  clientSecret?: string
  source: 'mercury' | 'env'
}

const MERCURY_AI_PLAN_CLIENT = undefined as Omit<GeminiAiPlanClient, 'source'> | undefined

export function geminiAiPlanClient(env: NodeJS.ProcessEnv = hostEnv()): GeminiAiPlanClient | undefined {
  if (MERCURY_AI_PLAN_CLIENT) return { ...MERCURY_AI_PLAN_CLIENT, source: 'mercury' }
  const clientId = flagEnv('MERCURY_GEMINI_AI_PLAN_CLIENT_ID', env)?.trim()
  if (!clientId) return undefined
  const clientSecret = flagEnv('MERCURY_GEMINI_AI_PLAN_CLIENT_SECRET', env)?.trim()
  return { clientId, ...(clientSecret ? { clientSecret } : {}), source: 'env' }
}

export class GeminiAiPlanTokenError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly ends: boolean,
  ) {
    super(message)
    this.name = 'GeminiAiPlanTokenError'
  }
}

export interface GeminiAiPlanTokens {
  accessToken: string
  expiresAtMs: number
  refreshToken?: string
  scope?: string
  idToken?: string
}

export interface TokenRoad {
  tokenUrl: string
  fetchImpl: typeof fetch
  client: Omit<GeminiAiPlanClient, 'source'>
  key: GeminiAiPlanDpopKey
  now: () => number
  signal?: AbortSignal
}

interface TokenAnswer {
  status: number
  tokens?: GeminiAiPlanTokens
  code?: string
  description?: string
  nonce?: string
  serverTimeS?: number
}

function words(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function tokensOf(body: Record<string, unknown>, nowMs: number): GeminiAiPlanTokens | undefined {
  const accessToken = words(body.access_token)
  const expiresIn = body.expires_in
  if (!accessToken || typeof expiresIn !== 'number' || !(expiresIn > 0)) return undefined
  const refreshToken = words(body.refresh_token)
  const scope = words(body.scope)
  const idToken = words(body.id_token)
  return { accessToken, expiresAtMs: nowMs + expiresIn * 1000, ...(refreshToken ? { refreshToken } : {}), ...(scope ? { scope } : {}), ...(idToken ? { idToken } : {}) }
}

export async function postGeminiAiPlanToken(road: TokenRoad, form: Record<string, string>, proof: { jti: string; nonce?: string; iatS?: number }): Promise<TokenAnswer> {
  const iat = proof.iatS ?? Math.floor(road.now() / 1000)
  const dpop = await signGeminiAiPlanDpopProof(road.key, { url: road.tokenUrl, jti: proof.jti, iat, ...(proof.nonce ? { nonce: proof.nonce } : {}) })
  const body = new URLSearchParams({ ...form, client_id: road.client.clientId, ...(road.client.clientSecret ? { client_secret: road.client.clientSecret } : {}) })
  let response: Response
  try {
    response = await fetchWithProviderDeadline(road.fetchImpl, 'gemini', TOKEN_DEADLINE_MS, road.tokenUrl, {
      method: 'POST',
      headers: { dpop, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': getUserAgent() },
      body: body.toString(),
      redirect: 'error',
      ...(road.signal ? { signal: road.signal } : {}),
      ...(getProxyFetchOptions() as Record<string, unknown>),
    } as RequestInit)
  } catch (error) {
    throw new Error(`Google's token endpoint could not be reached (${road.tokenUrl}): ${errorMessageWithCause(error)}`)
  }
  let parsed: Record<string, unknown> = {}
  try {
    const raw: unknown = await response.json()
    if (typeof raw === 'object' && raw !== null) parsed = raw as Record<string, unknown>
  } catch (error) {
    passedOver(error)
  }
  const nonce = response.headers.get('dpop-nonce') ?? undefined
  const serverTime = Date.parse(response.headers.get('date') ?? '')
  const code = words(parsed.error)
  const description = words(parsed.error_description)
  const tokens = response.ok ? tokensOf(parsed, road.now()) : undefined
  return {
    status: response.status,
    ...(tokens ? { tokens } : {}),
    ...(code ? { code } : {}),
    ...(description ? { description } : {}),
    ...(nonce ? { nonce } : {}),
    ...(Number.isFinite(serverTime) ? { serverTimeS: Math.floor(serverTime / 1000) } : {}),
  }
}

export function geminiAiPlanGoogleSaid(answer: Pick<TokenAnswer, 'status' | 'code' | 'description'>): string {
  return answer.description ?? answer.code ?? `HTTP ${answer.status}`
}

export async function refreshGeminiAiPlanTokens(road: TokenRoad, held: { refreshToken: string; nonce?: string }): Promise<{ tokens: GeminiAiPlanTokens; nonce?: string }> {
  const form = { grant_type: 'refresh_token', refresh_token: held.refreshToken }
  const proof: { nonce?: string; iatS?: number } = held.nonce ? { nonce: held.nonce } : {}
  let answer = await postGeminiAiPlanToken(road, form, { ...proof, jti: geminiAiPlanRandomJti() })
  for (let retry = 0; retry < 2 && !answer.tokens; retry++) {
    if (answer.code === 'use_dpop_nonce' && answer.nonce && answer.nonce !== proof.nonce) proof.nonce = answer.nonce
    else if (answer.code === 'invalid_dpop_proof' && proof.iatS === undefined && answer.serverTimeS !== undefined) proof.iatS = answer.serverTimeS
    else break
    answer = await postGeminiAiPlanToken(road, form, { ...proof, jti: geminiAiPlanRandomJti() })
  }
  const nonce = answer.nonce ?? proof.nonce
  if (answer.tokens) return { tokens: answer.tokens, ...(nonce ? { nonce } : {}) }
  const ends = answer.code !== undefined && ENDING_CODES.has(answer.code)
  throw new GeminiAiPlanTokenError(
    ends
      ? `The ${GEMINI_AI_PLAN_LABEL} sign-in has ended (Google said: ${geminiAiPlanGoogleSaid(answer)}); sign in again from /logins.`
      : `Google did not refresh the ${GEMINI_AI_PLAN_LABEL} sign-in (Google said: ${geminiAiPlanGoogleSaid(answer)}).`,
    answer.code,
    ends,
  )
}

export const GEMINI_AI_PLAN_SCOPE = 'https://www.googleapis.com/auth/generative-language.peruserquota'
export const GEMINI_AI_PLAN_CALLBACK_PATH = '/oauth2callback'
export const GEMINI_AI_PLAN_CONNECTIONS_PAGE = 'https://myaccount.google.com/connections'
export const GEMINI_AI_PLAN_TERMS_PAGE = 'https://ai.google.dev/gemini-api/terms#unpaid-services'
const ID_TOKEN_ISSUERS: ReadonlySet<string> = new Set(['https://accounts.google.com', 'accounts.google.com'])
const ID_TOKEN_SKEW_MS = 60_000

export const GEMINI_AI_PLAN_NO_REFRESH_WORDS = `Google gave no lasting access to the ${GEMINI_AI_PLAN_LABEL}, so it is not connected — sign in again and Google's consent screen asks once more.`
export const GEMINI_AI_PLAN_NO_SCOPE_WORDS = `The Gemini permission was not granted, so the ${GEMINI_AI_PLAN_LABEL} is not connected — sign in again and allow it on Google's consent screen.`

export function geminiAiPlanAuthorizeUrl(authUrl: string, opts: { clientId: string; redirectUri: string; challenge: string; state: string; nonce: string; consent?: { email?: string } }): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: `openid email profile ${GEMINI_AI_PLAN_SCOPE}`,
    access_type: 'offline',
    code_challenge: opts.challenge,
    code_challenge_method: 'S256',
    state: opts.state,
    nonce: opts.nonce,
    ...(opts.consent ? { prompt: 'consent', ...(opts.consent.email ? { login_hint: opts.consent.email } : {}) } : {}),
  })
  return `${authUrl}?${params.toString()}`
}

export async function exchangeGeminiAiPlanCode(road: TokenRoad, grant: { code: string; verifier: string; redirectUri: string }): Promise<GeminiAiPlanTokens> {
  const answer = await postGeminiAiPlanToken(road, { grant_type: 'authorization_code', code: grant.code, code_verifier: grant.verifier, redirect_uri: grant.redirectUri }, { jti: geminiAiPlanCodeJti(grant.code) })
  if (answer.tokens) return answer.tokens
  if (answer.code === 'unauthorized_client' || answer.code === 'invalid_client') throw new GeminiAiPlanTokenError(geminiAiPlanClientRefusedWords(geminiAiPlanGoogleSaid(answer)), answer.code, false)
  throw new GeminiAiPlanTokenError(`Google did not complete the ${GEMINI_AI_PLAN_LABEL} sign-in (Google said: ${geminiAiPlanGoogleSaid(answer)}).`, answer.code, false)
}

export function geminiAiPlanClientRefusedWords(said: string): string {
  return `Google refused this OAuth client for the ${GEMINI_AI_PLAN_LABEL} (Google said: ${said}).`
}

export function verifyGeminiAiPlanIdToken(idToken: string | undefined, expected: { clientId: string; nonce: string; nowMs: number }): { subject: string; email?: string } {
  const refuse = (reason: string): never => {
    throw new Error(`Google's sign-in answer did not check out (${reason}), so nothing was stored — sign in again.`)
  }
  if (!idToken) return refuse('no ID token')
  let claims: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'))
    claims = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : refuse('the ID token is unreadable')
  } catch {
    return refuse('the ID token is unreadable')
  }
  if (typeof claims.iss !== 'string' || !ID_TOKEN_ISSUERS.has(claims.iss)) refuse('issuer')
  if (claims.aud !== expected.clientId) refuse('audience')
  if (typeof claims.exp !== 'number' || claims.exp * 1000 + ID_TOKEN_SKEW_MS < expected.nowMs) refuse('expired')
  if (claims.nonce !== expected.nonce) refuse('nonce')
  const subject = words(claims.sub) ?? refuse('subject')
  const email = words(claims.email)
  return { subject, ...(email ? { email } : {}) }
}

export async function revokeGeminiAiPlanGrant(road: { revokeUrl: string; fetchImpl: typeof fetch; signal?: AbortSignal }, refreshToken: string): Promise<{ revoked: true } | { revoked: false; said: string }> {
  try {
    const response = await fetchWithProviderDeadline(road.fetchImpl, 'gemini', TOKEN_DEADLINE_MS, road.revokeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': getUserAgent() },
      body: new URLSearchParams({ token: refreshToken }).toString(),
      redirect: 'error',
      ...(road.signal ? { signal: road.signal } : {}),
      ...(getProxyFetchOptions() as Record<string, unknown>),
    } as RequestInit)
    if (response.ok) return { revoked: true }
    let said = `HTTP ${response.status}`
    try {
      const body = (await response.json()) as Record<string, unknown>
      said = words(body.error_description) ?? words(body.error) ?? said
    } catch (error) {
      passedOver(error)
    }
    return { revoked: false, said }
  } catch (error) {
    return { revoked: false, said: errorMessageWithCause(error) }
  }
}
