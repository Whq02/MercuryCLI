import { readdirSync } from 'node:fs'
import { basename } from 'node:path'
import { readSessionFacts, sessionFactsDir, sessionFactsPath, type SessionFactsV1 } from '../../engine/connector/seatProjections.js'
import { anthropicUsageOwner, anthropicWindowClosedUntil, rateLimitTypeOfClaim, WEEKLY_POOL_CLAIMS } from '../../models/roads/anthropic/anthropicLimits.js'
import { API_BILLING_TIER, usageWindowLabel } from '../../models/roads/provider-usage/shared.js'
import type { ProviderFamilyId } from '../../models/roads/providerAdapter.js'
import { type ActiveSourceUsage, bindingWindowOf, openaiSubscriptionCredits, type ProviderSessionSpend, usageForProvider, usageObservationAccount, type UsageWindowView } from '../../models/roads/providerUsage.js'
import { type UsageFeed, usageFreshHorizonMs, usageStaleAfterMs } from '../../models/roads/usageFreshness.js'
import { usageObservationAccountOf, usageObservationsKept, type UsageObservation } from '../../models/usage/usageHistory.js'
import { isENOENT } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { accountThatSent, type KeptAccounts } from './accounts.ts'
import type { AccountId, Login, UsageMeter, UsageWindow } from './wire/directory.ts'

const NOTHING_SPENT: ProviderSessionSpend = { inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }
const PLAN_SEEN_BY_ITS_WINDOWS: readonly string[] = ['minimax', 'zen']
const POOLS: readonly string[] = WEEKLY_POOL_CLAIMS
const FEEDS: readonly string[] = ['endpoint', 'headers', 'seed'] satisfies readonly UsageFeed[]
const HISTORY_HELD_MS = 30_000
const LAST_INSTANT_MS = 8.64e15
const WINDOW = 'window:'
const POOL = 'pool:'
const ANTHROPIC_SEEN = [
  ['fiveHour', 'window', '5h'],
  ['sevenDay', 'window', '7d'],
  ['sevenDayFable', 'pool', 'seven_day_fable'],
  ['sevenDayOpus', 'pool', 'seven_day_opus'],
  ['sevenDaySonnet', 'pool', 'seven_day_sonnet'],
] as const

type Seen = { readonly group: 'window' | 'pool'; readonly key: string; readonly usedPct?: number; readonly resetsAtMs?: number; readonly observedAtMs: number; readonly source?: UsageFeed }
type Readings = { readonly meters: readonly UsageMeter[]; readonly limited_until?: string }
type Asked = { readonly family: string; readonly by: Login['by']; readonly source: ActiveSourceUsage | null; readonly accounts: KeptAccounts; readonly account: AccountId | undefined; readonly since: number | undefined }

const iso = (ms: number | undefined): string | undefined => (ms !== undefined && Number.isFinite(ms) && Math.abs(ms) <= LAST_INSTANT_MS ? new Date(ms).toISOString() : undefined)
const counted = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value >= 0

export function sourceOf(family: string): ActiveSourceUsage | null {
  try {
    return usageForProvider(family as ProviderFamilyId, { spend: () => NOTHING_SPENT })
  } catch (error) {
    passedOver(error)
    return null
  }
}

export function billingOf(source: Pick<ActiveSourceUsage, 'provider' | 'shape' | 'tier'>, planWindowsSeen: boolean): Login['billing'] {
  if (source.shape === 'subscription-windows') return 'plan'
  if (source.tier !== API_BILLING_TIER) return undefined
  if (!PLAN_SEEN_BY_ITS_WINDOWS.includes(source.provider)) return 'metered'
  return planWindowsSeen ? 'plan' : undefined
}

type UsageSnapshot = Pick<SessionFactsV1, 'usage'>
let reading: { dir: string; sessions: Map<string, UsageSnapshot> } | undefined

export function notePublishedUsage(facts: Pick<SessionFactsV1, 'sessionId' | 'usage'>, dir: string): void {
  if (reading?.dir !== dir) return
  reading.sessions.set(basename(sessionFactsPath(facts.sessionId, dir)), { usage: facts.usage })
}

export function forgetPublishedUsage(): void {
  reading = undefined
}

export function factsOfThisHome(daemonDir: string): readonly UsageSnapshot[] {
  if (reading?.dir !== daemonDir) reading = { dir: daemonDir, sessions: new Map() }
  const { sessions } = reading
  let names: Set<string>
  try {
    names = new Set(readdirSync(sessionFactsDir(daemonDir)).filter(name => name.endsWith('.json')))
  } catch (error) {
    if (!isENOENT(error)) passedOver(error)
    return []
  }
  for (const name of sessions.keys()) if (!names.has(name)) sessions.delete(name)
  for (const name of names) {
    if (sessions.has(name)) continue
    const facts = readSessionFacts(name.slice(0, -'.json'.length), daemonDir)
    if (facts !== null) sessions.set(name, { usage: facts.usage })
  }
  return [...sessions.values()]
}

let history: { readonly at: number; readonly rows: readonly UsageObservation[] } | null = null

function observationsKept(now: number): readonly UsageObservation[] {
  if (history === null || now - history.at >= HISTORY_HELD_MS || now < history.at) history = { at: now, rows: usageObservationsKept() }
  return history.rows
}

function seenInHistory(asked: Asked, now: number): Seen[] {
  if (asked.source === null) return []
  let account: string
  try {
    account = usageObservationAccountOf(asked.family, usageObservationAccount(asked.family as ProviderFamilyId, asked.source.sourceKind))
  } catch (error) {
    passedOver(error)
    return []
  }
  return observationsKept(now)
    .filter(row => row.provider === asked.family && row.account === account)
    .map(row => ({
      group: POOLS.includes(row.window) ? ('pool' as const) : ('window' as const),
      key: row.window,
      ...(row.state === 'live' && counted(row.usedPct) ? { usedPct: row.usedPct } : {}),
      ...(counted(row.resetsAtMs) ? { resetsAtMs: row.resetsAtMs } : {}),
      observedAtMs: row.observedAtMs,
      ...(row.source !== undefined && FEEDS.includes(row.source) ? { source: row.source as UsageFeed } : {}),
    }))
}

function seenByAnthropic(facts: UsageSnapshot, owner: string, since: number | undefined): Seen[] {
  const observed = facts.usage.anthropicObserved
  if (observed === undefined || observed.owner !== owner) return []
  return ANTHROPIC_SEEN.flatMap(([field, group, key]): Seen[] => {
    const window = observed[field]
    if (window === undefined || !counted(window.utilization) || !counted(window.resetsAt) || !counted(window.observedAtMs) || (since !== undefined && window.observedAtMs < since)) return []
    return [{ group, key, usedPct: window.utilization * 100, resetsAtMs: window.resetsAt * 1000, observedAtMs: window.observedAtMs, ...(window.source === undefined ? {} : { source: window.source }) }]
  })
}

function seenByOpenai(facts: UsageSnapshot): Seen[] {
  const observed = facts.usage.openaiObserved
  return [observed?.primary, observed?.secondary].flatMap((band): Seen[] =>
    band === undefined || !counted(band.usedPct) || !counted(band.observedAtMs)
      ? []
      : [{ group: 'window', key: usageWindowLabel(band.windowMinutes), usedPct: band.usedPct, ...(counted(band.resetsAtMs) ? { resetsAtMs: band.resetsAtMs } : {}), observedAtMs: band.observedAtMs, source: band.source ?? 'headers' }],
  )
}

function labelOf(seen: Pick<Seen, 'key'>): string {
  const [named = '', model] = seen.key.split(':', 2)
  const [name = '', nth] = named.split('#', 2)
  const pool = /^seven_day_([a-z]+)$/.exec(name)?.[1]
  const span = /^([1-9][0-9]*)([mhd])$/.exec(name)
  const many = span === null ? 0 : Number(span[1])
  const unit = span === null ? '' : { m: 'minute', h: 'hour', d: 'day' }[span[2] as 'm' | 'h' | 'd']
  const said =
    pool !== undefined
      ? `${pool.charAt(0).toUpperCase()}${pool.slice(1)} weekly`
      : name === 'wk' || name === '7d'
        ? 'Weekly'
        : name === 'mo'
          ? 'Monthly'
          : span !== null
            ? `${many} ${unit}${many === 1 ? '' : 's'}`
            : name === 'cap'
              ? 'Credit cap'
              : name === 'quota'
                ? 'Quota'
                : name === 'win'
                  ? 'Usage window'
                  : name
  return [model, said, nth === undefined ? undefined : `(${nth})`].filter(part => part !== undefined && part !== '').join(' ')
}

function minutesOf(key: string): number | undefined {
  if (key === 'wk') return 7 * 24 * 60
  const span = /^([1-9][0-9]*)([mhd])$/.exec(key)
  return span === null ? undefined : Number(span[1]) * { m: 1, h: 60, d: 24 * 60 }[span[2] as 'm' | 'h' | 'd']
}

function freshUntil(family: string, at: number, source: UsageFeed | undefined, resetsAtMs: number | undefined): string | undefined {
  const horizon = family === 'anthropic' && source !== undefined ? usageStaleAfterMs() : usageFreshHorizonMs(source)
  const freshFor = resetsAtMs === undefined ? horizon : Math.min(horizon, resetsAtMs - at - 1)
  return Number.isFinite(freshFor) ? iso(at + Math.max(0, freshFor)) : undefined
}

function meterOf(family: string, seen: Seen): UsageMeter {
  const resets = iso(seen.resetsAtMs)
  const until = freshUntil(family, seen.observedAtMs, seen.source, seen.resetsAtMs)
  const asOf = iso(seen.observedAtMs)
  return {
    key: `${seen.group === 'pool' ? POOL : WINDOW}${seen.key}`,
    label: labelOf(seen),
    value: seen.usedPct === undefined ? { kind: 'unknown' } : { kind: 'percent', used_pct: seen.usedPct },
    ...(resets === undefined ? {} : { resets }),
    ...(until === undefined ? {} : { fresh_until: until }),
    ...(asOf === undefined ? {} : { as_of: asOf }),
  }
}

function creditsOf(counting: readonly UsageSnapshot[]): UsageMeter[] {
  const stated = counting.flatMap(facts => (facts.usage.openaiObserved?.credits === undefined ? [] : [facts.usage.openaiObserved.credits])).sort((one, other) => other.observedAtMs - one.observedAtMs)[0]
  if (stated === undefined) return []
  const credits = openaiSubscriptionCredits({ openaiObserved: () => ({ credits: stated }) })
  if (credits.state !== 'reported' || credits.display === undefined || credits.observedAtMs === undefined) return []
  const until = credits.freshForMs === undefined || !Number.isFinite(credits.freshForMs) ? undefined : iso(credits.observedAtMs + credits.freshForMs)
  const asOf = iso(credits.observedAtMs)
  return [{ key: 'credits', label: 'Credits', value: { kind: 'figure', display: credits.display }, ...(until === undefined ? {} : { fresh_until: until }), ...(asOf === undefined ? {} : { as_of: asOf }) }]
}

function limitedUntil(asked: Asked, counting: readonly UsageSnapshot[], owner: string, now: number): string | undefined {
  if (asked.family === 'anthropic') {
    const fact = counting.flatMap(facts => (facts.usage.anthropicWindow?.owner === owner ? [facts.usage.anthropicWindow] : [])).sort((one, other) => other.observedAtMs - one.observedAtMs)[0]
    if (fact === undefined || (asked.since !== undefined && fact.observedAtMs < asked.since)) return undefined
    return fact.claim !== undefined && POOLS.includes(rateLimitTypeOfClaim(fact.claim)) ? undefined : iso(anthropicWindowClosedUntil(fact, now))
  }
  if (asked.family !== 'openai' || asked.by !== 'oauth') return undefined
  const fact = counting.flatMap(facts => (facts.usage.openaiWindow?.source === 'chatgpt-subscription' ? [facts.usage.openaiWindow] : [])).sort((one, other) => other.observedAtMs - one.observedAtMs)[0]
  return fact === undefined || fact.state === 'clear' || fact.resetsAtMs <= now ? undefined : iso(fact.resetsAtMs)
}

export function readingsOfThisHome(asked: Asked, facts: readonly UsageSnapshot[], now: number): Readings {
  const owner = asked.family === 'anthropic' ? anthropicUsageOwner() : ''
  const counting = asked.family === 'anthropic' ? facts : asked.account === undefined ? [] : facts.filter(each => accountThatSent(asked.accounts, each.usage.modelSpend, asked.family) === asked.account)
  const seen = [...seenInHistory(asked, now), ...counting.flatMap(each => (asked.family === 'anthropic' ? seenByAnthropic(each, owner, asked.since) : asked.family === 'openai' ? seenByOpenai(each) : []))]
  const newest = new Map<string, Seen>()
  for (const each of seen) {
    const at = `${each.group}:${each.key}`
    if ((newest.get(at)?.observedAtMs ?? -Infinity) < each.observedAtMs) newest.set(at, each)
  }
  const limited = limitedUntil(asked, counting, owner, now)
  return {
    meters: [...[...newest.values()].sort((one, other) => (one.group === other.group ? 0 : one.group === 'window' ? -1 : 1)).map(each => meterOf(asked.family, each)), ...(asked.family === 'openai' ? creditsOf(counting) : [])],
    ...(limited === undefined ? {} : { limited_until: limited }),
  }
}

export function bindingOf(login: Login, model: string): string | undefined {
  const percents = (prefix: string): UsageWindowView[] =>
    (login.meters ?? []).flatMap((meter): UsageWindowView[] => (meter.key.startsWith(prefix) && meter.value.kind === 'percent' ? [{ key: meter.key.slice(prefix.length), label: meter.label, state: 'live', usedPct: meter.value.used_pct }] : []))
  const windows = percents(WINDOW)
  const pools = percents(POOL)
  const bound = bindingWindowOf({ provider: login.id as string as ProviderFamilyId, shape: login.billing === 'plan' ? 'subscription-windows' : 'api-spend', windows, pools }, model)?.window
  return bound === undefined ? undefined : `${pools.includes(bound) ? POOL : WINDOW}${bound.key}`
}

function meterNow(meter: UsageMeter, now: number): UsageMeter {
  const over = meter.resets !== undefined && Date.parse(meter.resets) <= now
  const stale = meter.fresh_until !== undefined && Date.parse(meter.fresh_until) < now
  return {
    key: meter.key,
    label: meter.label,
    value: over ? { kind: 'unknown' } : meter.value,
    ...(over || meter.resets === undefined ? {} : { resets: meter.resets }),
    ...(meter.fresh_until === undefined ? {} : { fresh_until: meter.fresh_until }),
    ...(stale ? { stale: true } : {}),
    ...(meter.as_of === undefined ? {} : { as_of: meter.as_of }),
  }
}

function windowsOf(meters: readonly UsageMeter[]): UsageWindow[] {
  return meters.flatMap((meter): UsageWindow[] => {
    const minutes = meter.key.startsWith(WINDOW) ? minutesOf(meter.key.slice(WINDOW.length)) : undefined
    return minutes === undefined || meter.value.kind !== 'percent' || meter.stale === true ? [] : [{ minutes, used_pct: meter.value.used_pct, resets: meter.resets ?? null }]
  })
}

export function loginsNow(logins: readonly Login[], now: number): readonly Login[] {
  return logins.map(login => {
    if (login.meters === undefined && login.limited_until === undefined) return login
    const { limited_until: limited, meters: kept, ...rest } = login
    const meters = kept?.map(meter => meterNow(meter, now))
    return {
      ...rest,
      ...(limited !== undefined && Date.parse(limited) > now ? { limited_until: limited } : {}),
      ...(meters === undefined ? {} : { meters, windows: windowsOf(meters) }),
    }
  })
}
