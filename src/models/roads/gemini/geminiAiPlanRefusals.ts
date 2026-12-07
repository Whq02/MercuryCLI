import { API_ERROR_MESSAGE_PREFIX } from '../../../engine/requests/apiErrorRows.js'
import { providerWaitWords } from '../../../engine/requests/recoveryBudget.js'
import { geminiAiPlanModelList } from './geminiAiPlanModels.js'

export type GeminiAiPlanRefusalCase =
  | 'daily-limit'
  | 'limited'
  | 'no-plan'
  | 'permission-off'
  | 'client-refused'
  | 'location'
  | 'model-not-served'
  | 'signed-out'
  | 'other'

export interface GeminiAiPlanRefusal {
  case: GeminiAiPlanRefusalCase
  status: number
  said: string
  resetsInMs?: number
  link?: string
}

export const GEMINI_AI_PLAN_PLANS_URL = 'https://one.google.com/ai'
export const GEMINI_AI_PLAN_LIMITED_WAIT_MS = 15_000

const INSUFFICIENT_SCOPES = /\binsufficient authentication scopes\b/i
const CLIENT_REFUSED = /\bOAuth client is not authorized\b/i
const DAILY = /\b(?:tokens|requests) per day\b|\breached today's\b[^\n]{0,80}\blimit\b|\bdaily limit\b/i
const ZERO_ALLOWANCE = /\blimit: 0\b/i
const UPGRADE_TIER = /\bupgrade your tier\b/i
const ONE_GOOGLE = /https:\/\/one\.google\.com\/\S*/
const PLAN_REQUIRED = /\bactive subscription\b|\bupgrade to Google AI\b/i
const LOCATION = /\blocation is not supported\b|\bnot available in your current location\b/i
const PER_USER_UNSUPPORTED = /\bnot supported for per-user quota\b/i
const RETRY_IN = /\bretry in ((?:\d+(?:\.\d+)?[hms])+)/i
const GOOGLE_STATUS_CODES: Record<string, number> = { UNAUTHENTICATED: 401, PERMISSION_DENIED: 403, RESOURCE_EXHAUSTED: 429, INVALID_ARGUMENT: 400, NOT_FOUND: 404, FAILED_PRECONDITION: 400 }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function records(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.flatMap((item: unknown): Array<Record<string, unknown>> => { const found = record(item); return found ? [found] : [] }) : []
}

export function googleErrorBody(text: string): Record<string, unknown> | undefined {
  const candidates = [text, ...text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice('data:'.length))]
  for (const candidate of candidates) {
    const trimmed = candidate.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      continue
    }
    const status = record(Array.isArray(parsed) ? parsed[0] : parsed)
    if (record(status?.error)) return status
  }
  return undefined
}

export function googleErrorStatus(body: Record<string, unknown> | undefined, fallback: number): number {
  const error = record(body?.error)
  if (typeof error?.code === 'number' && error.code >= 400) return error.code
  const named = typeof error?.status === 'string' ? GOOGLE_STATUS_CODES[error.status] : typeof error?.code === 'string' ? GOOGLE_STATUS_CODES[error.code.toUpperCase()] : undefined
  return named ?? fallback
}

function factsOf(body: Record<string, unknown> | undefined): { message?: string; reason?: string; perDay: boolean; perDayLimit?: number } {
  const error = record(body?.error)
  const details = records(error?.details)
  const typed = (suffix: string): Record<string, unknown> | undefined => details.find(item => String(item['@type']).endsWith(suffix))
  const info = typed('google.rpc.ErrorInfo') ?? details.find(item => typeof item.reason === 'string')
  const violations = typed('google.rpc.QuotaFailure')?.violations
  const perDay = records(violations).find(item => typeof item.quotaId === 'string' && item.quotaId.includes('PerDay'))
  const value = perDay?.quotaValue
  const limit = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : undefined
  return {
    ...(typeof error?.message === 'string' ? { message: error.message } : {}),
    ...(typeof info?.reason === 'string' ? { reason: info.reason } : {}),
    perDay: perDay !== undefined,
    ...(limit !== undefined && Number.isFinite(limit) ? { perDayLimit: limit } : {}),
  }
}

function retryInMs(said: string): number | undefined {
  const spelled = RETRY_IN.exec(said)?.[1]
  if (spelled === undefined) return undefined
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000 }
  return [...spelled.matchAll(/(\d+(?:\.\d+)?)([hms])/gi)].reduce((sum, part) => sum + Number(part[1]) * unit[part[2]!.toLowerCase()]!, 0)
}

export function classifyGeminiAiPlanRefusal(input: { status: number; text: string; model: string; retryAfterMs?: number }): GeminiAiPlanRefusal {
  const body = googleErrorBody(input.text)
  const facts = factsOf(body)
  const said = (facts.message ?? input.text).replace(/\s+/g, ' ').trim() || `HTTP ${input.status}`
  const link = ONE_GOOGLE.exec(said)?.[0].replace(/[.,)]+$/, '')
  const of = (kind: GeminiAiPlanRefusalCase, extra: Partial<GeminiAiPlanRefusal> = {}): GeminiAiPlanRefusal => ({ case: kind, status: input.status, said, ...extra })
  if (input.status === 401) return of('signed-out')
  if (input.status === 403 && (facts.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || INSUFFICIENT_SCOPES.test(said))) return of('permission-off')
  if (CLIENT_REFUSED.test(input.text) || facts.reason === 'SERVICE_DISABLED') return of('client-refused')
  if (input.status === 429) {
    if (!facts.perDay && !DAILY.test(said)) return of('limited')
    const resetsInMs = input.retryAfterMs ?? retryInMs(said)
    if (facts.perDayLimit === 0 || ZERO_ALLOWANCE.test(said) || (UPGRADE_TIER.test(said) && resetsInMs === undefined)) return of('no-plan', link !== undefined ? { link } : {})
    return of('daily-limit', resetsInMs !== undefined ? { resetsInMs } : {})
  }
  if (link !== undefined || PLAN_REQUIRED.test(said)) return of('no-plan', link !== undefined ? { link } : {})
  if (input.status === 400 && LOCATION.test(said)) return of('location')
  if (input.status === 404 || (input.status === 400 && (said.includes(input.model) || PER_USER_UNSUPPORTED.test(said)))) return of('model-not-served')
  return of('other')
}

export function geminiAiPlanRefusalWords(refusal: GeminiAiPlanRefusal, model: string, tries: number): string | undefined {
  switch (refusal.case) {
    case 'daily-limit':
      return `${API_ERROR_MESSAGE_PREFIX}: today's Google AI Ultra plan limit for ${model} is reached; ${refusal.resetsInMs !== undefined ? `it resets in ${providerWaitWords(refusal.resetsInMs)}` : 'Google did not say when it resets'} · /model picks another model meanwhile.`
    case 'limited':
      return `${API_ERROR_MESSAGE_PREFIX}: Google is limiting requests to the Google AI Ultra plan; Mercury sent the request ${tries === 1 ? 'once' : `${tries} times`}, waiting between tries as Google asks, and Google refused each · send again in a moment, or /model picks another model meanwhile.`
    case 'no-plan':
      return `${API_ERROR_MESSAGE_PREFIX}: this Google account has no eligible Google AI Ultra plan · plans are at ${refusal.link ?? GEMINI_AI_PLAN_PLANS_URL}; /logins adds a Gemini API key meanwhile.`
    case 'permission-off':
      return `${API_ERROR_MESSAGE_PREFIX}: the Gemini permission is off for this Google sign-in · /logins → Sign in with Google (AI Ultra) signs in again; approve the Gemini permission on Google's page.`
    case 'client-refused':
      return `${API_ERROR_MESSAGE_PREFIX}: Google refused Mercury's sign-in client: "${refusal.said}" · signing in again does not mend this.`
    case 'location':
      return `${API_ERROR_MESSAGE_PREFIX}: Google does not serve the Google AI Ultra plan in this location: "${refusal.said}"`
    case 'model-not-served':
      return geminiAiPlanModelNotServedWords(model)
    case 'signed-out':
    case 'other':
      return undefined
  }
}

export function geminiAiPlanModelNotServedWords(model: string): string {
  return `${API_ERROR_MESSAGE_PREFIX}: the Google AI Ultra plan does not serve '${model}' · it serves ${geminiAiPlanModelList()}; /model picks one.`
}

const dailyLimits = new Map<string, { resetsAtMs?: number; observedAtMs: number }>()
const UNSTATED_RESET_HOLD_MS = 24 * 60 * 60 * 1000

export function recordGeminiAiPlanDailyLimit(model: string, resetsInMs: number | undefined, now: number = Date.now()): void {
  dailyLimits.set(model, { ...(resetsInMs !== undefined ? { resetsAtMs: now + resetsInMs } : {}), observedAtMs: now })
}

export function noteGeminiAiPlanServed(model: string): void {
  dailyLimits.delete(model)
}

export function geminiAiPlanDailyLimits(now: number = Date.now()): Array<{ model: string; resetsAtMs?: number; observedAtMs: number }> {
  for (const [model, limit] of dailyLimits) if ((limit.resetsAtMs ?? limit.observedAtMs + UNSTATED_RESET_HOLD_MS) <= now) dailyLimits.delete(model)
  return [...dailyLimits].map(([model, limit]) => ({ model, ...limit }))
}

export function __resetGeminiAiPlanRefusalsForTest(): void {
  dailyLimits.clear()
}
