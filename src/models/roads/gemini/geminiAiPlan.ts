import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { errorMessageWithCause } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { getProxyFetchOptions } from '../../../platform/network/proxy.js'
import { fetchWithProviderDeadline } from '../fetchDeadline.js'
import { getUserAgent } from '../requestHeaders.js'
import { geminiAiPlanRandomJti, signGeminiAiPlanDpopProof, type GeminiAiPlanDpopKey } from './geminiAiPlanDpop.js'

export const GEMINI_AI_PLAN_LABEL = 'Google AI Ultra plan'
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

interface TokenRoad {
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
