import { flagEnv } from '../../../platform/substrate/flagRegistry.js'
import { isClaudeAISubscriber } from '../../sign-in/credentials/auth.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { logError } from '../../../platform/logs/errorLog.js'
import { anthropicRefusalFactsOf, classifyAnthropicRefusal } from '../anthropicRefusal.js'
import { accountIdentityShown } from '../../wallet/identityWords.js'
import type { UsageFeed } from '../usageFreshness.js'
import type { AnthropicObservedUsageV1, AnthropicWindowFactV1 } from '../../../engine/connector/types.js'
import { providerAskedWaitMs, providerWaitIsWindow } from '../../../engine/requests/recoveryBudget.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { isOneOf } from '../../../platform/primitives/isOneOf.js'


export type RateLimitType = 'five_hour' | 'seven_day' | 'seven_day_opus' | 'seven_day_sonnet' | 'seven_day_fable' | 'overage'

export type OverageDisabledReason =
  | 'overage_not_provisioned'
  | 'no_limits_configured'
  | 'org_level_disabled'
  | 'org_level_disabled_until'
  | 'org_service_level_disabled'
  | 'seat_tier_level_disabled'
  | 'member_level_disabled'
  | 'seat_tier_zero_credit_limit'
  | 'group_zero_credit_limit'
  | 'member_zero_credit_limit'
  | 'org_service_zero_credit_limit'
  | 'out_of_credits'
  | 'unknown'

export type QuotaStatus = 'allowed' | 'allowed_warning' | 'rejected'

export type AnthropicLimits = {
  status: QuotaStatus
  unifiedRateLimitFallbackAvailable: boolean
  isUsingOverage: boolean
  resetsAt?: number
  utilization?: number
  rateLimitType?: RateLimitType
  overageStatus?: QuotaStatus
  overageResetsAt?: number
  overageDisabledReason?: OverageDisabledReason
  surpassedThreshold?: number
}

const DEFAULT_LIMITS: AnthropicLimits = {
  status: 'allowed',
  unifiedRateLimitFallbackAvailable: false,
  isUsingOverage: false,
}

export function anthropicWindowClosed(limits: Pick<AnthropicLimits, 'status' | 'isUsingOverage' | 'resetsAt'>, nowMs: number = Date.now()): boolean {
  if (limits.status !== 'rejected' || limits.isUsingOverage) return false
  const resetsAtMs = statedResetMs(limits.resetsAt)
  return resetsAtMs === undefined || resetsAtMs > nowMs
}

export function laneQuotaStatus(limits: Pick<AnthropicLimits, 'status' | 'isUsingOverage' | 'resetsAt'>, nowMs: number = Date.now()): QuotaStatus {
  return limits.status === 'rejected' && !anthropicWindowClosed(limits, nowMs) ? 'allowed' : limits.status
}

export let currentLimits: AnthropicLimits = { ...DEFAULT_LIMITS }

export const statusListeners: Set<(limits: AnthropicLimits) => void> = new Set()

function emitStatusChange(limits: AnthropicLimits): void {
  currentLimits = limits
  for (const listener of statusListeners) listener(limits)
}

const DISPLAY_NAMES: Readonly<Record<string, string>> = {
  five_hour: 'session limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'Opus limit',
  seven_day_sonnet: 'Sonnet limit',
  seven_day_fable: 'Fable limit',
  overage: 'extra usage limit',
} satisfies Record<RateLimitType, string>

export function getRateLimitDisplayName(type: string): string {
  return DISPLAY_NAMES[type] ?? type
}

export function rateLimitTypeOfClaim(claim: string): RateLimitType {
  return claim === 'seven_day_overage_included' ? 'seven_day_fable' : (claim as RateLimitType)
}


type RawWindow = { utilization: number; resets_at: number; source?: UsageFeed; observedAtMs?: number }
export type WeeklyPoolClaim = 'seven_day_fable' | 'seven_day_opus' | 'seven_day_sonnet'
export const WEEKLY_POOL_CLAIMS: readonly WeeklyPoolClaim[] = ['seven_day_fable', 'seven_day_opus', 'seven_day_sonnet']
type RawUtilization = { five_hour?: RawWindow; seven_day?: RawWindow } & Partial<Record<WeeklyPoolClaim, RawWindow>>

export function weeklyPoolClaimForModel(model: string): WeeklyPoolClaim | undefined {
  const id = model.toLowerCase()
  if (id.includes('fable') || id.includes('mythos')) return 'seven_day_fable'
  if (id.includes('opus')) return 'seven_day_opus'
  if (id.includes('sonnet')) return 'seven_day_sonnet'
  return undefined
}

let rawUtilization: RawUtilization = {}
let windowsAtMs: number | undefined
const WINDOW_FIELDS = {
  five_hour: 'fiveHour',
  seven_day: 'sevenDay',
  seven_day_fable: 'sevenDayFable',
  seven_day_opus: 'sevenDayOpus',
  seven_day_sonnet: 'sevenDaySonnet',
} as const satisfies Record<keyof RawUtilization, keyof AnthropicObservedUsageV1>
const WINDOW_CLAIMS = Object.keys(WINDOW_FIELDS) as (keyof RawUtilization)[]
const localOmissions = new Map<string, number>()

let usageRecordVersion = 0
const usageRecordListeners = new Set<() => void>()
export function noteUsageRecordChanged(): void {
  usageRecordVersion++
  for (const listener of usageRecordListeners) {
    try {
      listener()
    } catch (error) {
      passedOver(error)
    }
  }
}
export function getUsageRecordVersion(): number {
  return usageRecordVersion
}
export function subscribeUsageRecord(listener: () => void): () => void {
  usageRecordListeners.add(listener)
  return () => {
    usageRecordListeners.delete(listener)
  }
}

let observedOwner: string | null = null

const OWNER_CACHE_MS = 2_000
let ownerCache: { owner: string; atMs: number; epoch: number } | null = null
function currentAnthropicOwner(now: () => number = Date.now): string {
  const at = now()
  if (ownerCache !== null && ownerCache.epoch === usageCredentialEpoch && at - ownerCache.atMs < OWNER_CACHE_MS) {
    return ownerCache.owner
  }
  let owner = 'none'
  try {
    const { activeWalletEntry } = require('../../wallet/wallet.js') as typeof import('../../wallet/wallet.js')
    const entry = activeWalletEntry('anthropic')
    owner = entry === undefined ? 'none' : entry.identity?.accountId ? `${entry.id}:${entry.identity.accountId}` : entry.id
  } catch (error) {
    passedOver(error)
  }
  ownerCache = { owner, atMs: at, epoch: usageCredentialEpoch }
  return owner
}

let ownerOverrideForTest: (() => string) | null = null
let accountNameOverrideForTest: (() => string) | null = null
function resolveOwner(): string {
  return ownerOverrideForTest !== null ? ownerOverrideForTest() : currentAnthropicOwner()
}
export function anthropicUsageOwner(): string {
  return resolveOwner()
}
function currentAnthropicAccountName(): string {
  if (!accountIdentityShown()) return 'the signed-in account'
  if (accountNameOverrideForTest !== null) return accountNameOverrideForTest()
  try {
    const { activeWalletEntry } = require('../../wallet/wallet.js') as typeof import('../../wallet/wallet.js')
    const entry = activeWalletEntry('anthropic')
    return entry?.identity?.email ?? entry?.label ?? 'the signed-in account'
  } catch (error) {
    passedOver(error)
    return 'the signed-in account'
  }
}

function recomputeRawUtilization(headers: Headers): RawUtilization | undefined {
  const observedAtMs = Date.now()
  const stated: RawUtilization = {}
  for (const [window, short] of [
    ['five_hour', '5h'],
    ['seven_day', '7d'],
    ['seven_day_fable', '7d_oi'],
  ] as const) {
    const utilizationText = headerValue(headers, `anthropic-ratelimit-unified-${short}-utilization`)
    const resetText = headerValue(headers, `anthropic-ratelimit-unified-${short}-reset`)
    if (utilizationText === undefined && resetText === undefined) continue
    if (!utilizationText?.trim() || !resetText?.trim()) return
    const utilization = Number(utilizationText)
    const resets_at = Number(resetText)
    if (!Number.isFinite(utilization) || !Number.isFinite(resets_at) || utilization < 0 || resets_at < 0) return
    stated[window] = { utilization, resets_at, source: 'headers', observedAtMs }
  }
  if (mergeUsageWindows(stated)) {
    observedOwner = resolveOwner()
    noteUsageRecordChanged()
  }
  return stated
}

const SEED_DEFAULT_TTL_SECONDS = 2820

function mergeUsageWindows(stated: RawUtilization, fullAtMs?: number): boolean {
  const previous = windowsAtMs ?? -Infinity
  const next = { ...rawUtilization }
  let moved = fullAtMs !== undefined && fullAtMs > previous
  for (const key of WINDOW_CLAIMS) {
    const incoming = stated[key]
    const at = incoming?.observedAtMs ?? fullAtMs
    if (at === undefined || at <= Math.max(previous, next[key]?.observedAtMs ?? -Infinity)) continue
    if (incoming) next[key] = incoming
    else delete next[key]
    moved = true
  }
  if (!moved) return false
  if (fullAtMs !== undefined && fullAtMs > previous) windowsAtMs = fullAtMs
  rawUtilization = next
  return true
}

export function anthropicWindowsRead(): boolean {
  return observedOwner === resolveOwner() && (windowsAtMs !== undefined || Object.keys(rawUtilization).length > 0)
}

export function anthropicWarningWithdrawn(claim: string | undefined, observedAtMs: number | undefined): boolean {
  if (claim === undefined || observedAtMs === undefined) return false
  const omittedAtMs = localOmissions.get(claim)
  return omittedAtMs !== undefined && omittedAtMs > observedAtMs && observedOwner === resolveOwner()
}

function remainingVerdict(limits: AnthropicLimits, at: number): AnthropicLimits {
  if (limits.isUsingOverage) {
    if (limits.overageStatus !== 'allowed_warning' || !anthropicWarningWithdrawn('overage', at)) return limits
    const next = { ...limits }
    delete next.overageStatus
    return next
  }
  return limits.status === 'allowed_warning' && anthropicWarningWithdrawn(limits.rateLimitType, at) ? { ...DEFAULT_LIMITS } : limits
}

export type AnthropicMoney = { amount: number; currency: string; exponent: number }

export type AnthropicExtraUsageRecord = {
  stated: boolean
  enabled: boolean
  used?: AnthropicMoney
  limit?: AnthropicMoney
  balance?: AnthropicMoney
  utilizationPct?: number
  disabledReason?: string
  limitReached?: boolean
  period?: 'month'
  source: UsageFeed
  observedAtMs: number
}

let endpointExtraUsage: AnthropicExtraUsageRecord | null = null

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function moneyOf(value: unknown): AnthropicMoney | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const m = value as { amount_minor?: unknown; currency?: unknown; exponent?: unknown }
  const amount = finiteNumber(m.amount_minor)
  const exponent = finiteNumber(m.exponent)
  if (amount === undefined || exponent === undefined || typeof m.currency !== 'string' || m.currency === '') return undefined
  return { amount, currency: m.currency, exponent }
}

function wordOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function decodeAnthropicExtraUsage(body: unknown, observedAtMs: number): AnthropicExtraUsageRecord {
  const stamp = { source: 'endpoint' as const, observedAtMs }
  const top = typeof body === 'object' && body !== null ? (body as { extra_usage?: unknown; spend?: unknown }) : {}
  const spend = typeof top.spend === 'object' && top.spend !== null ? (top.spend as Record<string, unknown>) : undefined
  const balance = moneyOf(spend?.balance)
  if (typeof top.extra_usage === 'object' && top.extra_usage !== null) {
    const e = top.extra_usage as Record<string, unknown>
    const currency = wordOf(e.currency)
    const exponent = finiteNumber(e.decimal_places) ?? moneyOf(spend?.used)?.exponent ?? 2
    const money = (value: unknown): AnthropicMoney | undefined => {
      const amount = finiteNumber(value)
      return amount === undefined || currency === undefined ? undefined : { amount, currency, exponent }
    }
    const used = money(e.used_credits)
    const limit = money(e.monthly_limit)
    const utilizationPct = finiteNumber(e.utilization)
    const disabledReason = wordOf(e.disabled_reason)
    return {
      stated: true,
      enabled: e.is_enabled === true,
      ...(used !== undefined ? { used } : {}),
      ...(limit !== undefined ? { limit, period: 'month' as const } : {}),
      ...(balance !== undefined ? { balance } : {}),
      ...(utilizationPct !== undefined ? { utilizationPct } : {}),
      ...(disabledReason !== undefined ? { disabledReason } : {}),
      ...(e.spend_limit_reached === true ? { limitReached: true } : {}),
      ...stamp,
    }
  }
  if (spend !== undefined) {
    const used = moneyOf(spend.used)
    const limit = moneyOf(spend.limit)
    const utilizationPct = finiteNumber(spend.percent)
    const disabledReason = wordOf(spend.disabled_reason)
    return {
      stated: true,
      enabled: spend.enabled === true,
      ...(used !== undefined ? { used } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(balance !== undefined ? { balance } : {}),
      ...(utilizationPct !== undefined ? { utilizationPct } : {}),
      ...(disabledReason !== undefined ? { disabledReason } : {}),
      ...stamp,
    }
  }
  return { stated: false, enabled: false, ...stamp }
}

export function getEndpointExtraUsage(): AnthropicExtraUsageRecord | null {
  const ownerStands = observedOwner === null || observedOwner === resolveOwner()
  return ownerStands ? endpointExtraUsage : null
}

function normalizeEndpointWindow(
  w: { utilization: number | null; resets_at: string | null } | null | undefined,
): RawWindow | null {
  if (!w || w.utilization === null || w.resets_at === null) return null
  const utilization = w.utilization / 100
  const resetsAt = Date.parse(w.resets_at) / 1000
  if (!Number.isFinite(utilization) || !Number.isFinite(resetsAt)) return null
  if (utilization < 0 || resetsAt < 0) return null
  return { utilization, resets_at: resetsAt }
}

function scopedWeeklyPools(limits: unknown): Partial<Record<WeeklyPoolClaim, RawWindow>> {
  const pools: Partial<Record<WeeklyPoolClaim, RawWindow>> = {}
  if (!Array.isArray(limits)) return pools
  for (const row of limits) {
    if (typeof row !== 'object' || row === null) continue
    const r = row as { kind?: unknown; percent?: unknown; resets_at?: unknown; scope?: { model?: { display_name?: unknown } | null } | null }
    const name = r.scope?.model?.display_name
    if (r.kind !== 'weekly_scoped' || typeof name !== 'string') continue
    const claim = weeklyPoolClaimForModel(name)
    if (claim === undefined || pools[claim] !== undefined) continue
    const window = normalizeEndpointWindow({
      utilization: typeof r.percent === 'number' ? r.percent : null,
      resets_at: typeof r.resets_at === 'string' ? r.resets_at : null,
    })
    if (window) pools[claim] = window
  }
  return pools
}

export function usagePayloadShapeWords(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return 'no object'
  const body = payload as Record<string, unknown>
  const keys = Object.keys(body).sort()
  const stated = keys.filter(key => body[key] !== null && body[key] !== undefined)
  const empty = keys.filter(key => body[key] === null || body[key] === undefined)
  const scopeName = (scope: unknown): string | undefined => {
    const name = typeof scope === 'object' && scope !== null ? (scope as { display_name?: unknown }).display_name : undefined
    return typeof name === 'string' ? name.slice(0, 40) : undefined
  }
  const rows = Array.isArray(body.limits)
    ? body.limits.map(row => {
        const r = (typeof row === 'object' && row !== null ? row : {}) as { kind?: unknown; group?: unknown; scope?: { model?: unknown; surface?: unknown } | null }
        const model = scopeName(r.scope?.model)
        const surface = scopeName(r.scope?.surface)
        const scope = model !== undefined ? ` model ${model}` : surface !== undefined ? ` surface ${surface}` : ''
        return `${typeof r.kind === 'string' ? r.kind : '?'}/${typeof r.group === 'string' ? r.group : '?'}${scope}`
      })
    : undefined
  return [
    `stated ${stated.length > 0 ? stated.join(', ') : 'nothing'}`,
    ...(empty.length > 0 ? [`null ${empty.join(', ')}`] : []),
    ...(rows !== undefined ? [`limits ${rows.length > 0 ? rows.join(', ') : 'none'}`] : []),
  ].join(' · ')
}

export function foldUtilizationFromEndpoint(
  u: {
    five_hour?: { utilization: number | null; resets_at: string | null } | null
    seven_day?: { utilization: number | null; resets_at: string | null } | null
    limits?: unknown
    extra_usage?: unknown
    spend?: unknown
  } & Partial<Record<WeeklyPoolClaim, { utilization: number | null; resets_at: string | null } | null>>,
  issuedEpoch?: number,
  observedAtMs: number = Date.now(),
): void {
  if (issuedEpoch !== undefined && issuedEpoch !== usageCredentialEpoch) return
  if (!u || typeof u !== 'object' || Array.isArray(u) || !Number.isFinite(observedAtMs)) return
  if (endpointExtraUsage !== null && observedAtMs <= endpointExtraUsage.observedAtMs) return
  const next: RawUtilization = {}
  const stamp = (w: RawWindow): RawWindow => ({ ...w, source: 'endpoint', observedAtMs })
  const fiveHour = normalizeEndpointWindow(u.five_hour)
  const sevenDay = normalizeEndpointWindow(u.seven_day)
  if (fiveHour) next.five_hour = stamp(fiveHour)
  if (sevenDay) next.seven_day = stamp(sevenDay)
  const scoped = scopedWeeklyPools(u.limits)
  for (const claim of WEEKLY_POOL_CLAIMS) {
    const pool = normalizeEndpointWindow(u[claim]) ?? scoped[claim]
    if (pool) next[claim] = stamp(pool)
  }
  if (WINDOW_CLAIMS.some(key => u[key] != null && !next[key] && !(u[key].utilization === null && u[key].resets_at === null))) return
  mergeUsageWindows(next, observedAtMs)
  endpointExtraUsage = decodeAnthropicExtraUsage(u, observedAtMs)
  observedOwner = resolveOwner()
  for (const key of WINDOW_CLAIMS) {
    if (!next[key] && !u[key]) localOmissions.set(key, observedAtMs)
  }
  if (!endpointExtraUsage.stated) localOmissions.set('overage', observedAtMs)
  const remaining = remainingVerdict(currentLimits, verdictObservedAtMs ?? 0)
  if (remaining !== currentLimits) {
    if (!currentLimits.isUsingOverage) stampVerdictOwner(observedAtMs)
    emitStatusChange(remaining)
  }
  noteUsageRecordChanged()
}

export function getRawUtilization(): RawUtilization {
  const ownerStands = observedOwner === null || observedOwner === resolveOwner()
  const live = ownerStands ? rawUtilization : {}
  const seed = flagEnv('MERCURY_USAGE_SEED')
  if (seed === undefined) return live
  const copy = { ...live }
  for (const entry of seed.split(',')) {
    const match = /^\s*(5h|7d)=([0-9.]+)(?:@(\d+))?\s*$/.exec(entry)
    if (!match) continue
    const key = match[1] === '5h' ? 'five_hour' : 'seven_day'
    if (copy[key] !== undefined) continue
    copy[key] = {
      utilization: Number(match[2]),
      resets_at: match[3] !== undefined ? Number(match[3]) : Math.floor(Date.now() / 1000) + SEED_DEFAULT_TTL_SECONDS,
      source: 'seed',
    }
  }
  return copy
}


function headerValue(headers: Headers, name: string): string | undefined {
  const value = headers.get(name)
  return value === null ? undefined : value
}

type EarlyWarning = AnthropicLimits

function detectEarlyWarning(headers: Headers, fallbackAvailable: boolean): EarlyWarning | null {
  const { FIRST_WARNING_PCT } = require('../usageTiers.js') as typeof import('../usageTiers.js')
  let warning: EarlyWarning | null = null
  for (const [abbrev, claim] of [
    ['5h', 'five_hour'],
    ['7d', 'seven_day'],
    ['overage', 'overage'],
  ] as const) {
    const threshold = headers.get(`anthropic-ratelimit-unified-${abbrev}-surpassed-threshold`)
    const raw = headerValue(headers, `anthropic-ratelimit-unified-${abbrev}-utilization`)
    const value = raw !== undefined && raw.trim() !== '' ? raw : claim === 'overage' ? undefined : threshold
    const utilization = value !== null && value !== undefined && value.trim() !== '' ? Number(value) : undefined
    if (claim === 'overage') {
      if (threshold === null || warning !== null) continue
    } else if (utilization === undefined || !Number.isFinite(utilization) || utilization * 100 < FIRST_WARNING_PCT) {
      continue
    }
    const resetRaw = headerValue(headers, `anthropic-ratelimit-unified-${abbrev}-reset`)
    const resetsAt = resetRaw !== undefined && resetRaw !== '' ? Number(resetRaw) : undefined
    if (resetsAt !== undefined && resetsAt * 1000 <= Date.now()) continue
    const next: EarlyWarning = {
      status: 'allowed_warning',
      unifiedRateLimitFallbackAvailable: fallbackAvailable,
      resetsAt,
      rateLimitType: claim,
      utilization,
      isUsingOverage: false,
      ...(threshold !== null ? { surpassedThreshold: threshold === '' ? 0 : Number(threshold) } : {}),
    }
    if (warning === null || (next.utilization ?? 0) > (warning.utilization ?? 0)) warning = next
  }
  return warning
}

function computeNewLimitsFromHeaders(headers: Headers): AnthropicLimits {
  const stated = (name: string): string | undefined => headerValue(headers, `anthropic-ratelimit-unified-${name}`) || undefined
  const status = (stated('status') ?? 'allowed') as QuotaStatus
  const reset = stated('reset')
  const unifiedRateLimitFallbackAvailable = headerValue(headers, 'anthropic-ratelimit-unified-fallback') === 'available'
  const claim = stated('representative-claim')
  const overageStatus = stated('overage-status')
  const overageReset = stated('overage-reset')
  const overageDisabledReason = stated('overage-disabled-reason')
  if (status === 'allowed' || status === 'allowed_warning') {
    const warning = detectEarlyWarning(headers, unifiedRateLimitFallbackAvailable)
    if (warning) return warning
  }
  const overageResetsAt = Number(overageReset)
  return {
    status: status === 'allowed_warning' ? 'allowed' : status,
    unifiedRateLimitFallbackAvailable,
    resetsAt: reset === undefined ? undefined : Number(reset),
    isUsingOverage: status === 'rejected' && (overageStatus === 'allowed' || overageStatus === 'allowed_warning'),
    ...(claim !== undefined ? { rateLimitType: rateLimitTypeOfClaim(claim) } : {}),
    ...(overageStatus !== undefined ? { overageStatus: overageStatus as QuotaStatus } : {}),
    ...(overageDisabledReason !== undefined ? { overageDisabledReason: overageDisabledReason as OverageDisabledReason } : {}),
    ...(overageReset !== undefined && overageResetsAt ? { overageResetsAt } : {}),
  }
}

function limitsEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const aKeys = Object.keys(a as Record<string, unknown>)
  const bKeys = Object.keys(b as Record<string, unknown>)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every(
    key =>
      bKeys.includes(key) &&
      limitsEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  )
}


let usageCredentialEpoch = 0

export function getUsageCredentialEpoch(): number {
  return usageCredentialEpoch
}

let windowObserved = false
let verdictOwner: string | null = null
let verdictObservedAtMs: number | null = null
let lastWindowReadKey: string | null = null

function stampVerdictOwner(observedAtMs: number = Date.now()): void {
  verdictOwner = resolveOwner()
  verdictObservedAtMs = observedAtMs
  logForDebugging(`[limits] window observed · ${currentLimits.status} · owner ${verdictOwner}`)
}
function verdictOwnerStands(): boolean {
  return verdictOwner === null || verdictOwner === resolveOwner()
}

export function anthropicWindowObserved(): boolean {
  const stands = verdictOwnerStands()
  const key = windowObserved ? (stands ? 'observed' : `drift ${verdictOwner} ${resolveOwner()}`) : 'unobserved'
  if (key !== lastWindowReadKey) {
    lastWindowReadKey = key
    logForDebugging(
      windowObserved
        ? stands
          ? `[limits] window read: observed · owner ${verdictOwner}`
          : `[limits] window read: unobserved · the verdict is stamped for ${verdictOwner} and the active slot is ${resolveOwner()}`
        : '[limits] window read: unobserved · no response has spoken since the last credential change',
    )
  }
  return windowObserved && stands
}

export type AnthropicLimitVerdict = {
  status: QuotaStatus | 'unknown'
  observedAtMs?: number
  account?: string
  resetsAtMs?: number
  lapsesAtMs?: number
  claim?: RateLimitType
}

export function windowClaimBindsModel(claim: RateLimitType | undefined, model: string | undefined): boolean {
  if (claim === undefined || model === undefined || !isOneOf(WEEKLY_POOL_CLAIMS, claim)) return true
  return weeklyPoolClaimForModel(model) === claim
}

function statedResetMs(resetsAt: number | undefined): number | undefined {
  return resetsAt !== undefined && Number.isFinite(resetsAt) && resetsAt > 0 ? resetsAt * 1000 : undefined
}

export function anthropicLimitVerdict(nowMs: number = Date.now()): AnthropicLimitVerdict {
  if (!verdictOwnerStands()) return { status: 'unknown' }
  if (verdictObservedAtMs === null) return { status: laneQuotaStatus(currentLimits) }
  const resetsAtMs = statedResetMs(currentLimits.resetsAt)
  const lapsesAtMs = resetsAtMs ?? verdictObservedAtMs + SEED_DEFAULT_TTL_SECONDS * 1000
  if (lapsesAtMs <= nowMs) return { status: 'unknown' }
  return {
    status: laneQuotaStatus(currentLimits),
    observedAtMs: verdictObservedAtMs,
    account: currentAnthropicAccountName(),
    lapsesAtMs,
    ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
    ...(currentLimits.rateLimitType !== undefined ? { claim: currentLimits.rateLimitType } : {}),
  }
}

export function clearAnthropicUsageLimit(startedAtMs: number = Date.now()): void {
  if (!verdictOwnerStands() || currentLimits.status !== 'rejected') return
  if (verdictObservedAtMs !== null && startedAtMs < verdictObservedAtMs) return
  verdictObservedAtMs = startedAtMs
  emitStatusChange({ ...currentLimits, status: 'allowed', resetsAt: undefined })
}

export type AnthropicWindowFact = AnthropicWindowFactV1 & { claim?: RateLimitType }

export function anthropicWindowFact(): AnthropicWindowFact | undefined {
  if (!windowObserved || verdictOwner === null || verdictObservedAtMs === null || !verdictOwnerStands()) return undefined
  const resetsAtMs = statedResetMs(currentLimits.resetsAt)
  return {
    status: currentLimits.status,
    observedAtMs: verdictObservedAtMs,
    owner: verdictOwner,
    ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
    ...(currentLimits.rateLimitType !== undefined ? { claim: currentLimits.rateLimitType } : {}),
    ...(currentLimits.utilization !== undefined ? { utilization: currentLimits.utilization } : {}),
    ...(currentLimits.isUsingOverage ? { onExtraUsage: true } : {}),
    ...(currentLimits.overageStatus !== undefined ? { overageStatus: currentLimits.overageStatus } : {}),
  }
}

export function anthropicWindowClosedUntil(fact: { status: string; observedAtMs: number; resetsAtMs?: number; onExtraUsage?: boolean } | undefined, nowMs: number): number | undefined {
  if (fact === undefined || fact.status !== 'rejected' || fact.onExtraUsage === true) return undefined
  const stated = fact.resetsAtMs !== undefined && Number.isFinite(fact.resetsAtMs) && fact.resetsAtMs > 0 ? fact.resetsAtMs : undefined
  const until = stated ?? fact.observedAtMs + SEED_DEFAULT_TTL_SECONDS * 1000
  return until > nowMs ? until : undefined
}

export function adoptAnthropicWindowFact(fact: unknown): boolean {
  if (typeof fact !== 'object' || fact === null || Array.isArray(fact)) return false
  const f = fact as Partial<AnthropicWindowFactV1>
  if (f.status !== 'allowed' && f.status !== 'allowed_warning' && f.status !== 'rejected') return false
  if (typeof f.observedAtMs !== 'number' || !Number.isFinite(f.observedAtMs) || f.observedAtMs <= 0) return false
  if (typeof f.owner !== 'string' || f.owner === '' || f.owner === 'none') return false
  if (f.owner !== resolveOwner()) return false
  if (verdictObservedAtMs !== null && f.observedAtMs <= verdictObservedAtMs) return false
  const resetsAtMs = typeof f.resetsAtMs === 'number' && Number.isFinite(f.resetsAtMs) && f.resetsAtMs > 0 ? f.resetsAtMs : undefined
  if (f.overageStatus !== undefined && !isOneOf(['allowed', 'allowed_warning', 'rejected'], f.overageStatus)) return false
  if (f.utilization !== undefined && (!Number.isFinite(f.utilization) || f.utilization < 0)) return false
  const next: AnthropicLimits = {
    status: f.status,
    unifiedRateLimitFallbackAvailable: false,
    resetsAt: resetsAtMs !== undefined ? resetsAtMs / 1000 : undefined,
    isUsingOverage: f.onExtraUsage === true,
    ...(f.overageStatus !== undefined ? { overageStatus: f.overageStatus } : {}),
    ...(f.utilization !== undefined ? { utilization: f.utilization } : {}),
  }
  if (typeof f.claim === 'string' && f.claim !== '') next.rateLimitType = rateLimitTypeOfClaim(f.claim)
  windowObserved = true
  verdictOwner = f.owner
  verdictObservedAtMs = f.observedAtMs
  logForDebugging(`[limits] window observed · ${next.status} · owner ${verdictOwner} · relayed from the session's runner`)
  const remaining = remainingVerdict(next, f.observedAtMs)
  if (!limitsEqual(remaining, currentLimits)) emitStatusChange(remaining)
  return true
}

function observedWindowOf(window: unknown): RawWindow | undefined {
  if (typeof window !== 'object' || window === null) return undefined
  const w = window as Record<string, unknown>
  const utilization = w.utilization
  const resetsAt = w.resetsAt
  const observedAtMs = w.observedAtMs
  if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0) return undefined
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt) || resetsAt < 0) return undefined
  if (typeof observedAtMs !== 'number' || !Number.isFinite(observedAtMs) || observedAtMs <= 0) return undefined
  const source = w.source
  if (source !== undefined && source !== 'headers' && source !== 'endpoint') return undefined
  return { utilization, resets_at: resetsAt, observedAtMs, ...(source !== undefined ? { source } : {}) }
}

export function anthropicObservedUsage(): AnthropicObservedUsageV1 | undefined {
  if (observedOwner === null || observedOwner !== resolveOwner()) return undefined
  const fact: AnthropicObservedUsageV1 = { owner: observedOwner, ...(windowsAtMs !== undefined ? { windowsAtMs } : {}) }
  let stated = windowsAtMs !== undefined
  for (const key of WINDOW_CLAIMS) {
    const window = rawUtilization[key]
    if (window?.observedAtMs === undefined) continue
    fact[WINDOW_FIELDS[key]] = {
      utilization: window.utilization, resetsAt: window.resets_at, observedAtMs: window.observedAtMs,
      ...(window.source === 'headers' || window.source === 'endpoint' ? { source: window.source } : {}),
    }
    stated = true
  }
  return stated ? fact : undefined
}

export function adoptAnthropicObservedUsage(fact: unknown): boolean {
  if (typeof fact !== 'object' || fact === null || Array.isArray(fact)) return false
  const f = fact as Partial<AnthropicObservedUsageV1>
  if (typeof f.owner !== 'string' || f.owner === '' || f.owner === 'none') return false
  if (f.owner !== resolveOwner()) return false
  const stamp = f.windowsAtMs
  if (stamp !== undefined && (!Number.isFinite(stamp) || stamp <= 0)) return false
  const next: RawUtilization = {}
  for (const key of WINDOW_CLAIMS) {
    const raw = f[WINDOW_FIELDS[key]]
    if (raw === undefined) continue
    const window = observedWindowOf(raw)
    if (window === undefined) return false
    next[key] = window
  }
  if (!mergeUsageWindows(next, stamp)) return false
  observedOwner = f.owner
  logForDebugging(`[limits] window usage adopted from the session's runner · owner ${f.owner}`)
  noteUsageRecordChanged()
  return true
}

function handleGateClosed(): void {
  logForDebugging(`[limits] gate closed · the subscriber gate read false · the window record clears (${windowObserved ? `it was observed · owner ${verdictOwner}` : 'it was unobserved'})`)
  usageCredentialEpoch++
  localOmissions.clear()
  windowsAtMs = undefined
  rawUtilization = {}
  endpointExtraUsage = null
  observedOwner = null
  verdictOwner = null
  verdictObservedAtMs = null
  windowObserved = false
  noteUsageRecordChanged()
  if (currentLimits.status !== 'allowed' || currentLimits.resetsAt !== undefined) {
    emitStatusChange({ ...DEFAULT_LIMITS })
  }
}

export function extractQuotaStatusFromHeaders(headers: Headers, startedAtMs: number = Date.now()): void {
  if (!isClaudeAISubscriber()) {
    handleGateClosed()
    return
  }
  if (verdictObservedAtMs !== null && startedAtMs < verdictObservedAtMs) {
    logForDebugging(`[limits] a reply that began at ${new Date(startedAtMs).toISOString()} folds nothing: the standing verdict (${currentLimits.status}) was observed later, at ${new Date(verdictObservedAtMs).toISOString()}`)
    return
  }
  const stated = recomputeRawUtilization(headers)
  const next = computeNewLimitsFromHeaders(headers)
  const claim = currentLimits.rateLimitType
  if (next.status === 'allowed' && currentLimits.status === 'allowed_warning' && claim && claim !== 'overage' && !stated?.[claim]) return
  windowObserved = true
  stampVerdictOwner(startedAtMs)
  if (!limitsEqual(next, currentLimits)) {
    emitStatusChange(next)
  }
}

function refusedVerdictOf(error: unknown): AnthropicLimits {
  const headers = (error as { headers?: Headers } | null)?.headers
  if (!headers) return { ...DEFAULT_LIMITS }
  if (headers.has('anthropic-ratelimit-unified-5h-utilization') || headers.has('anthropic-ratelimit-unified-7d-utilization')) {
    recomputeRawUtilization(headers)
  }
  const verdictStated = ['status', 'reset', 'representative-claim', 'overage-status'].some(name => headerValue(headers, `anthropic-ratelimit-unified-${name}`))
  return verdictStated ? computeNewLimitsFromHeaders(headers) : { ...DEFAULT_LIMITS }
}

export function extractQuotaStatusFromError(error: unknown): void {
  try {
    if (!isClaudeAISubscriber()) return
    const kind = classifyAnthropicRefusal(anthropicRefusalFactsOf(error))
    const askedWaitMs = providerAskedWaitMs(error)
    if (kind !== 'window' && !(kind === 'rate-limit' && providerWaitIsWindow(askedWaitMs))) return
    const verdict = refusedVerdictOf(error)
    verdict.status = 'rejected'
    if (verdict.resetsAt === undefined && askedWaitMs !== undefined) verdict.resetsAt = Math.ceil((Date.now() + askedWaitMs) / 1000)
    windowObserved = true
    stampVerdictOwner()
    if (!limitsEqual(verdict, currentLimits)) emitStatusChange(verdict)
  } catch (failure) {
    logError(failure)
  }
}


export function resetLimitsForCredentialSwitch(): void {
  usageCredentialEpoch++
  localOmissions.clear()
  windowsAtMs = undefined
  rawUtilization = {}
  observedOwner = null
  verdictOwner = null
  verdictObservedAtMs = null
  endpointExtraUsage = null
  windowObserved = false
  noteUsageRecordChanged()
  if (!limitsEqual(currentLimits, DEFAULT_LIMITS)) {
    emitStatusChange({ ...DEFAULT_LIMITS })
  }
}

export { getRateLimitErrorMessage } from './rateLimitMessages.js'
