import { passedOver } from '../../../platform/errors/passedOver.js'

export const GEMINI_PLAN_USAGE_ABSENCE_NOTE =
  "Google states no spend or credit figure for a Google sign-in; the tier it reports and the quota left per model on its roster (read with the model list) are the only meters it gives — the plan's own page at one.google.com is the view."

export const GEMINI_AI_PLAN_USAGE_ABSENCE_NOTE =
  'Google states no usage figure for the Google AI Ultra plan: each model has a daily limit of its own, and Google says only when one is reached — that model then shows here with when it resets.'

export const GEMINI_USAGE_ABSENCE_NOTE =
  'Usage is metered per model on the Google Cloud project behind this credential; the Gemini API states no usage, quota or credit figure to it (no usage endpoint, no quota headers on its replies) — the Cloud console Quotas page for the Generative Language API, or Google AI Studio, is the view.'

export type GeminiLimitWindow =
  | { state: 'limited'; resetsAtMs: number; observedAtMs: number }
  | { state: 'clear' }

let observed: { resetsAtMs: number; observedAtMs: number } | null = null

export function recordGeminiUsageLimit(
  resetsAtMs: number | undefined,
  now: () => number = Date.now,
): void {
  if (resetsAtMs === undefined || !Number.isFinite(resetsAtMs)) return
  observed = { resetsAtMs, observedAtMs: now() }
}

export function recordGeminiRateHeaders(
  headers: Headers | undefined,
  now: () => number = Date.now,
): void {
  if (!headers || typeof headers.get !== 'function') return
  try {
    const retryAfter = Number(headers.get('retry-after') ?? '')
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      observed = { resetsAtMs: now() + retryAfter * 1000, observedAtMs: now() }
    }
  } catch (error) {
    passedOver(error)
  }
}

export function geminiLimitWindow(now: () => number = Date.now): GeminiLimitWindow {
  if (observed === null || observed.resetsAtMs <= now()) return { state: 'clear' }
  return { state: 'limited', resetsAtMs: observed.resetsAtMs, observedAtMs: observed.observedAtMs }
}

export function geminiObservedWall(): { resetsAtMs: number; observedAtMs: number } | null {
  return observed
}

export function forgetGeminiObservedLimit(): void {
  observed = null
}

export function __resetGeminiUsageStateForTest(): void {
  observed = null
}

export function clearGeminiUsageLimit(): void {
  observed = null
}
