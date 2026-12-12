#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const runner = process.argv[2] === '--runner'
const home = runner ? process.env.MERCURY_CONFIG_DIR! : mkdtempSync(join(tmpdir(), 'usage-windows-'))
const base = 'http://127.0.0.1:9'
delete process.env.MERCURY_HOME
for (const name of Object.keys(process.env)) if (/_API_KEY$|^ANTHROPIC_|^MERCURY_(USAGE_SEED|USAGE_POLL_MS|OAUTH_TOKEN|MOCK_LIMITS)$/.test(name)) delete process.env[name]
Object.assign(process.env, { HOME: home, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', MERCURY_OPENAI_CHATGPT_BASE: base, MERCURY_META_API_BASE: base, ANTHROPIC_BASE_URL: base, MERCURY_ANTHROPIC_OAUTH_BASE: base })
;(globalThis as Record<string, unknown>).MACRO ??= { VERSION: '1.0.0' }
let failed = 0
let checks = 0
function check(label: string, ok: boolean, detail: unknown): void {
  checks++
  if (!ok) failed++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`)
}

try {
  if (!runner) writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only', expiresAt: Date.now() + 3600000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }))
  const openai = await import('../../src/models/roads/openai/openaiLimitState.ts')
  const claude = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
  const { openaiObservedWindowViews, anthropicWindowViews, anthropicPoolWindowViews, usageForProvider, usageSummaryWords } = await import('../../src/models/roads/providerUsage.ts')
  const { providerLimitWarning, preferSessionLimitWarning } = await import('../../src/models/roads/limitWarning.ts')
  const { sessionFactsFromWire, sessionFactsToWire } = await import('../../src/engine/connector/seatWire.ts')
  const { observedFamilyWindow } = await import('../../src/models/roads/capFailover.ts')
  const { resolveProviderUsability } = await import('../../src/models/roads/providerUsability.ts')
  const { usageAgeTail } = await import('../../src/models/roads/usageFreshness.ts')
  const now = Date.now()
  const reset = Math.floor(now / 1000) + 30000
  const band = (pct: number, mins: number) => ({ used_percent: pct, limit_window_seconds: mins * 60, reset_at: reset })
  const headers = (t: number, five?: number | null, week?: number | null): void => {
    const h = new Headers()
    for (const [key, used, mins] of [['primary', five, 300], ['secondary', week, 10080]] as const) {
      if (used === undefined) continue
      h.set(`x-codex-${key}-used-percent`, String(used ?? 0))
      if (used === null) {
        h.set(`x-codex-${key}-reset-after-seconds`, '0')
        continue
      }
      h.set(`x-codex-${key}-window-minutes`, String(mins))
      h.set(`x-codex-${key}-reset-at`, String(reset))
    }
    openai.recordOpenaiRateHeaders(h, () => t)
  }
  const observed = openai.openaiObservedUsage
  const reads = {
    activeEntry: (provider: 'openai' | 'anthropic') => ({ id: 'sample', kind: 'subscription-oauth' as const, provider, label: 'subscription', custodian: 'openai-accounts' as const }),
    spend: () => ({ inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }), openaiObserved: observed,
  }
  const endpoint = (utilization: number) => ({ utilization, resets_at: new Date(reset * 1000).toISOString() })
  const cases = [
    ['overage', 'claude-fable-5-2', 'extra usage spending limit'],
    ['five_hour', 'claude-fable-5-2', 'session limit'],
    ['seven_day_opus', 'claude-opus-4-1', 'Opus limit'],
    ['seven_day_sonnet', 'claude-sonnet-4-5', 'Sonnet limit'],
  ] as const
  if (runner) {
    const sent = cases.map(([claim, model]) => {
      claude.resetLimitsForCredentialSwitch()
      if (claim === 'overage' || claim === 'five_hour') {
        claude.extractQuotaStatusFromHeaders(new Headers({
          'anthropic-ratelimit-unified-status': claim === 'overage' ? 'rejected' : 'allowed_warning',
          'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          'anthropic-ratelimit-unified-reset': String(reset),
          ...(claim === 'overage' ? { 'anthropic-ratelimit-unified-overage-status': 'allowed_warning' } : {}),
          'anthropic-ratelimit-unified-5h-utilization': claim === 'overage' ? '1' : '0.92',
          'anthropic-ratelimit-unified-5h-reset': String(reset),
          'anthropic-ratelimit-unified-7d-utilization': '0.3',
          'anthropic-ratelimit-unified-7d-reset': String(reset),
        }))
      } else {
        claude.foldUtilizationFromEndpoint({ five_hour: endpoint(10), seven_day: endpoint(20), [claim]: endpoint(92) }, undefined, now)
      }
      const session = sessionFactsFromWire({ model: { effective: model }, usage: { total_cost_usd: 0 }, skills: [], mcp: [], permission_mode: 'default', workspace: {}, queue: [] })!
      session.usage.limitWarning = providerLimitWarning({ model, reads })
      session.usage.anthropicWindow = claude.anthropicWindowFact()
      session.usage.anthropicObserved = claude.anthropicObservedUsage()
      return sessionFactsToWire(session)
    })
    process.stdout.write(JSON.stringify(sent))
    process.exit(0)
  }
  const shown = () => openaiObservedWindowViews(reads).map(w => `${w.label}:${w.usedPct}`).join(',')
  const warns = () => providerLimitWarning({ model: 'gpt-6.3-astra', reads }) !== null
  const cap = () => observedFamilyWindow('openai', { openaiActiveSource: () => 'chatgpt-subscription', openaiWall: () => null, openaiBands: () => openaiObservedWindowViews(reads).map(w => ({ ...w, usedPct: w.usedPct!, windowName: w.label })) })
  const usable = () => resolveProviderUsability({ gptSeat: () => ({ state: 'ready' }), anthropicApiKey: () => null, anthropicSubscriber: () => false, anthropicLimitStatus: () => 'unknown', zaiKeyPresent: () => false, openaiLimitWindow: () => openai.openaiLimitWindow('chatgpt-subscription') }).openai
  headers(now - 3, 98)
  const earlyWarning = providerLimitWarning({ model: 'gpt-6.3-astra', reads })
  headers(now - 2, null)
  check('an empty partial slot before any full reading also retires its warning', observed().windowsAtMs === undefined && earlyWarning !== null && !preferSessionLimitWarning(earlyWarning, null) && usageSummaryWords(usageForProvider('openai', reads)).includes('no windows stated'), observed())
  openai.forgetOpenaiLimitSource('chatgpt-subscription')
  headers(now - 1, null, 4)
  check('the first reply alone states the week beside an empty primary slot', shown() === 'wk:4', shown())
  headers(now, 95, 4)
  check('the high window warns but is not itself a refusal', warns() && cap().state === 'warning' && usable().usable && !usable().limitBlocker, shown())
  const earlier = observed()
  const warning = providerLimitWarning({ model: 'gpt-6.3-astra', reads })
  headers(now + 1, null, 5)
  openai.adoptOpenaiObservedUsage(earlier)
  check('a later header set removes a band, its warning and failover weight; replaying the older facts restores none', shown() === 'wk:5' && !warns() && cap().usedPct === 5 && !usable().limitBlocker, shown())
  headers(now + 2)
  check('an ordinary response without usage headers is not an empty set', shown() === 'wk:5', shown())
  headers(now + 3, 0, 6)
  check('a real zero-percent window can come back', shown() === '5h:0,wk:6', shown())
  headers(now + 4, null)
  const partial = observed()
  check('one explicit empty slot withdraws only itself and keeps the full reading time', shown() === 'wk:6' && partial.windowsAtMs === now + 3, partial)
  openai.forgetOpenaiLimitSource('chatgpt-subscription')
  headers(now + 3, 55, 6)
  openai.adoptOpenaiObservedUsage(partial)
  headers(now + 3, 55)
  check('a partial withdrawal crosses to the window and an older reply cannot undo it', shown() === 'wk:6', observed())
  headers(now + 5, null, null)
  const empty = observed()
  check('a zero slot with no length and no future reset leaves no meter or invented zero', shown() === '' && !warns() && usageSummaryWords(usageForProvider('openai', reads)).includes('no windows stated'), shown())
  openai.forgetOpenaiLimitSource('chatgpt-subscription')
  openai.adoptOpenaiObservedUsage(earlier)
  const facts = sessionFactsFromWire({ model: { effective: 'gpt-6.3-astra' }, usage: { total_cost_usd: 0, openai_observed: empty }, skills: [], mcp: [], permission_mode: 'default', workspace: {}, queue: [] })
  openai.adoptOpenaiObservedUsage(facts?.usage.openaiObserved)
  check('an empty set reaches a second reader of session facts', shown() === '', observed())
  openai.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '0', 'x-codex-primary-reset-after-seconds': '300' }), () => now + 6)
  check('a future reset is enough to identify a real zero', shown() === 'win:0', shown())
  headers(now + 7, 1, 7)
  openai.adoptOpenaiObservedUsage({ primary: { usedPct: 2, windowMinutes: 300, observedAtMs: now + 8 } })
  check('an older runner without a set time updates its figure without dropping others', shown() === '5h:2,wk:7', shown())
  const credited = openai.recordOpenaiUsageResponse({ credits: { has_credits: true, unlimited: false, balance: '9' } }, now + 9)
  check('a credits-only response updates the balance without changing either window or the full reading time', credited && observed().credits?.balance === '9' && shown() === '5h:2,wk:7' && observed().windowsAtMs === now + 7, observed())
  const poll = now + 10
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: band(3, 300), secondary_window: band(99, 10080) }, credits: { has_credits: true, unlimited: false, balance: '8' } }, poll)
  headers(poll + 1, 8)
  check('one header updates its number without removing the other window', shown() === '5h:8,wk:99' && warns(), shown())
  const late = poll + 600_000
  headers(late, 9)
  check('ten minutes later one header still leaves the other row at its original age', shown() === '5h:9,wk:99' && observed().secondary?.observedAtMs === poll && observed().windowsAtMs === poll, observed())
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: band(10, 300) } }, late + 1)
  check('a full endpoint reading drops an absent band without losing credits', shown() === '5h:10' && !warns() && cap().usedPct === 10 && observed().credits?.balance === '8', observed())
  check('a session warning cannot replace a newer endpoint reading', warning !== null && preferSessionLimitWarning(warning, null) === null, warning)
  headers(late + 2, undefined, 99)
  check('the next partial reply can restore a window without waiting for another poll', shown() === '5h:10,wk:99' && warns(), shown())
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 0, reset_at: 1 }, secondary_window: band(4, 10080) } }, late + 3)
  check('the endpoint can restore weekly alone beside an empty slot', shown() === 'wk:4', shown())
  check('malformed usage is not a reading', !openai.recordOpenaiUsageResponse({ rate_limit: { secondary_window: { used_percent: -1 } } }, late + 4) && shown() === 'wk:4', shown())
  openai.recordOpenaiUsageResponse({ rate_limit: {} }, late + 5)
  check('a stated empty endpoint set removes both windows', shown() === '' && !warns(), shown())
  headers(late + 7, 2)
  openai.recordOpenaiUsageResponse({ rate_limit: {} }, late + 6)
  check('a delayed endpoint observation cannot withdraw a newer header figure', shown() === '5h:2', shown())
  openai.recordOpenaiUsageLimit(reset * 1000, 'chatgpt-subscription')
  headers(late + 8, 3)
  check('a separately observed refusal is still reported', usable().limit === 'rejected', usable())
  openai.recordOpenaiUsageResponse({ rate_limit: null }, late + 9)
  check('an explicit null rate limit states an empty set', shown() === '' && observed().windowsAtMs === late + 9, observed())

  const anthropic = () => anthropicWindowViews().map(w => `${w.key}:${Math.round(w.usedPct ?? -1)}`).join(',')
  claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-7d-utilization': '0.95', 'anthropic-ratelimit-unified-7d-reset': String(reset) }))
  const fact = claude.anthropicObservedUsage()
  check('Anthropic lists only the stated window', !!fact && anthropic() === '7d:95', { fact, shown: anthropic() })
  const at = Date.now() + 10
  const notices: string[] = []
  const note = (limits: typeof claude.currentLimits): void => { notices.push(limits.status) }
  claude.statusListeners.add(note)
  const warningStatus = claude.currentLimits
  claude.foldUtilizationFromEndpoint({ seven_day: endpoint(95) }, undefined, at - 2)
  check('a poll confirming the warned week leaves its verdict and listeners alone', warningStatus.status === 'allowed_warning' && claude.currentLimits === warningStatus && notices.length === 0, notices)
  claude.foldUtilizationFromEndpoint({ seven_day: { utilization: null, resets_at: null } }, undefined, at - 1)
  check('an unstarted but stated week does not withdraw the warning', notices.length === 0 && claude.currentLimits === warningStatus, notices)
  notices.length = 0
  claude.foldUtilizationFromEndpoint({ five_hour: endpoint(7) }, undefined, at)
  claude.statusListeners.delete(note)
  check('an endpoint dropping the warned claim clears it exactly once', notices.join() === 'allowed' && claude.currentLimits.status === 'allowed', notices)
  check('an endpoint omission also removes the old Anthropic warning', anthropic() === '5h:7' && !providerLimitWarning({ model: 'claude-fable-5-2', reads }), anthropic())
  const fiveHour = { utilization: 0.08, resetsAt: reset, observedAtMs: at + 1 }
  const sevenDay = { utilization: 0.95, resetsAt: reset, observedAtMs: at + 1 }
  const owner = fact?.owner
  claude.adoptAnthropicObservedUsage({ owner, fiveHour, sevenDay })
  check('the next Anthropic header can state a new week', anthropic() === '5h:8,7d:95', anthropic())
  claude.foldUtilizationFromEndpoint({ five_hour: endpoint(10), seven_day: endpoint(4) }, undefined, at + 2)
  claude.adoptAnthropicObservedUsage({ owner, fiveHour: { ...fiveHour, observedAtMs: at + 3 } })
  check('Anthropic headers can update one of two endpoint windows', anthropic() === '5h:8,7d:4', anthropic())
  claude.foldUtilizationFromEndpoint({ five_hour: null, seven_day: null }, undefined, at + 4)
  check('Anthropic explicitly empty means no fixed pair', anthropic() === '', anthropic())
  const cleared = claude.anthropicObservedUsage()
  check('the runner exports the empty set instead of the earlier header', cleared?.windowsAtMs === at + 4 && !cleared.fiveHour && !cleared.sevenDay, cleared)
  claude.resetLimitsForCredentialSwitch()
  claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: at, fiveHour })
  claude.adoptAnthropicObservedUsage({ owner, sevenDay })
  check('Anthropic facts from an older runner cannot remove a window', anthropic() === '5h:8,7d:95', anthropic())
  claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: at + 2, fiveHour: { ...fiveHour, observedAtMs: at + 2 } })
  check('a stamped Anthropic reading replaces the whole set in the next window', anthropic() === '5h:8', anthropic())
  claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: at + 3 })
  check('a stamped empty Anthropic reading removes the last window', anthropic() === '', anthropic())

  claude.resetLimitsForCredentialSwitch()
  const polled = Date.now() - 301_000
  claude.foldUtilizationFromEndpoint({ seven_day: endpoint(4), seven_day_fable: endpoint(20), seven_day_opus: endpoint(30), seven_day_sonnet: endpoint(40) }, undefined, polled)
  for (let minute = 1; minute <= 5; minute++) {
    const time = polled + minute * 60_000
    claude.adoptAnthropicObservedUsage({ owner, sevenDay: { utilization: 0.1, resetsAt: reset, observedAtMs: time } })
  }
  const later = polled + 300_000
  const pools = anthropicPoolWindowViews()
  check('five minutes of reply headers leave the last scoped pools visible and stale', pools.length === 3 && pools.every(pool => pool.observedAtMs === polled && usageAgeTail(pool, later) === 'stale ↻5m') && anthropic() === '7d:10', pools)
  claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-7d_oi-utilization': '0.5', 'anthropic-ratelimit-unified-7d_oi-reset': String(reset) }))
  check('a Fable header refreshes that pool alone', anthropicPoolWindowViews().map(w => w.usedPct).join() === '50,30,40' && claude.anthropicObservedUsage()?.windowsAtMs === polled, claude.getRawUtilization())
  const mixed = claude.anthropicObservedUsage()
  claude.foldUtilizationFromEndpoint({ seven_day: endpoint(12) }, undefined, Date.now() + 1)
  check('the next endpoint reading can withdraw all scoped pools', anthropicPoolWindowViews().length === 0 && anthropic() === '7d:12', claude.getRawUtilization())
  const withdrawn = claude.anthropicObservedUsage()
  claude.resetLimitsForCredentialSwitch()
  claude.adoptAnthropicObservedUsage(mixed)
  const adopted = anthropicPoolWindowViews()
  check('one relayed set keeps a Fable reply beside the older Opus and Sonnet endpoint figures', adopted.map(w => `${w.source}:${w.usedPct}`).join() === 'headers:50,endpoint:30,endpoint:40' && adopted.slice(1).every(w => w.observedAtMs === polled), adopted)
  claude.adoptAnthropicObservedUsage(withdrawn)
  claude.adoptAnthropicObservedUsage(mixed)
  check('a full reading from the runner also withdraws the pools, even on a delayed replay', anthropicPoolWindowViews().length === 0 && anthropic() === '7d:12', claude.getRawUtilization())

  claude.resetLimitsForCredentialSwitch()
  const sentAt = Date.now()
  claude.foldUtilizationFromEndpoint({ seven_day: { utilization: null, resets_at: null } }, undefined, sentAt - 30_000)
  notices.length = 0
  claude.statusListeners.add(note)
  claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-7d-utilization': '0.95', 'anthropic-ratelimit-unified-7d-reset': String(reset) }), sentAt)
  claude.statusListeners.delete(note)
  check('a new warning after a poll with no week stands and fires once', notices.join() === 'allowed_warning' && claude.currentLimits.status === 'allowed_warning', notices)
  claude.statusListeners.add(note)
  claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-5h-utilization': '0.05', 'anthropic-ratelimit-unified-5h-reset': String(reset) }), sentAt + 1)
  claude.statusListeners.delete(note)
  check('a reply about five hours alone cannot clear the weekly warning', notices.join() === 'allowed_warning' && claude.currentLimits.rateLimitType === 'seven_day', notices)

  const sent = JSON.parse(execFileSync(process.execPath, [process.argv[1]!, '--runner'], { encoding: 'utf8', timeout: 30_000 })) as unknown[]
  for (const [i, [claim, model, label]] of cases.entries()) {
    const usage = sessionFactsFromWire(sent[i])!.usage
    const session = usage.limitWarning
    const adopt = (): void => {
      claude.adoptAnthropicWindowFact(usage.anthropicWindow)
      claude.adoptAnthropicObservedUsage(usage.anthropicObserved)
    }
    const local = () => providerLimitWarning({ model, reads: { ...reads, anthropicLimits: () => claude.currentLimits } })
    const visible = () => preferSessionLimitWarning(session, local())
    claude.resetLimitsForCredentialSwitch()
    adopt()
    check(`${label}: the window shows the runner's warning`, !!session?.text.includes(label) && visible()?.text === session.text, { session, shown: visible() })
    check(`${label}: the same warning is computed from the relayed reading`, !!session && local()?.text === session.text, { session, local: local() })
    const source = claim === 'overage' || claim === 'five_hour' ? 'headers' : 'endpoint'
    const rows = [...anthropicWindowViews(), ...anthropicPoolWindowViews()]
    check(`${label}: the window keeps the ${source} source of each figure`, rows.length === (source === 'headers' ? 2 : 3) && rows.every(w => w.source === source), rows)
    const later = Date.now() + 1000
    claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: later })
    check(`${label}: a full reading adopted from the runner is not the window's own`, !!session && preferSessionLimitWarning(session, null)?.text === session.text, session)
    const other = { seven_day: endpoint(15) }
    claude.foldUtilizationFromEndpoint(other, undefined, later)
    check(`${label}: the window's own omission counts even in the same millisecond as the adopted set`, visible() === null, visible())
    claude.resetLimitsForCredentialSwitch()
    claude.foldUtilizationFromEndpoint(other, undefined, now - 1000)
    adopt()
    check(`${label}: an older local reading leaves the runner's warning standing`, !!session && preferSessionLimitWarning(session, null)?.text === session.text, session)
    const confirms = claim === 'overage' ? { extra_usage: { is_enabled: true } } : { [claim]: { utilization: null, resets_at: null } }
    claude.foldUtilizationFromEndpoint(confirms, undefined, later)
    check(`${label}: a newer local reading that states the claim keeps the warning`, !!session && visible()?.text === session.text, visible())
    notices.length = 0
    claude.statusListeners.add(note)
    let changes = 0
    const unsubscribe = claude.subscribeUsageRecord(() => { changes++ })
    claude.foldUtilizationFromEndpoint(other, undefined, later + 1)
    claude.foldUtilizationFromEndpoint(other, undefined, later + 1)
    adopt()
    unsubscribe()
    claude.statusListeners.delete(note)
    check(`${label}: a newer local omission retires the warning once, including on replay`, visible() === null && changes === 1 && (claim !== 'five_hour' || notices.join() === 'allowed'), { shown: visible(), changes, notices })
    claude.foldUtilizationFromEndpoint(confirms, undefined, later + 2)
    check(`${label}: stating the claim again does not revive an earlier warning`, visible() === null, visible())
    claude.resetLimitsForCredentialSwitch()
    claude.foldUtilizationFromEndpoint(other, undefined, later + 1)
    adopt()
    check(`${label}: a delayed warning cannot overtake a newer local omission`, visible() === null, visible())
  }

  for (const status of ['allowed', 'rejected'] as const) {
    claude.resetLimitsForCredentialSwitch()
    claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-overage-status': status }))
    const verdict = claude.anthropicWindowFact()
    claude.resetLimitsForCredentialSwitch()
    claude.adoptAnthropicWindowFact(verdict)
    check(`the runner reports extra usage ${status} and whether it is in use`, claude.currentLimits.overageStatus === status && claude.currentLimits.isUsingOverage === (status === 'allowed'), claude.currentLimits)
  }
  claude.resetLimitsForCredentialSwitch()
  claude.adoptAnthropicWindowFact({ owner, status: 'rejected', onExtraUsage: true, observedAtMs: now })
  check('an older runner can report using extra usage without stating its status', claude.currentLimits.isUsingOverage && claude.currentLimits.overageStatus === undefined, claude.currentLimits)

  const { fetchKimiManagedUsage, kimiObservedManagedUsage } = await import('../../src/models/roads/moonshot/moonshotUsageState.ts')
  const response = (body: unknown): typeof fetch => Object.assign(async () => Response.json(body), { preconnect: fetch.preconnect })
  const kimi = (limits: unknown[]) => fetchKimiManagedUsage('fixture', 'global', { fetchImpl: response({ limits }) })
  await kimi([{ window: { duration: 7, timeUnit: 'TIME_UNIT_DAY' }, detail: { used: 8, limit: 10 } }])
  const before = kimiObservedManagedUsage()
  await kimi([])
  check('Kimi can report an empty list of limits', before?.windows.length === 1 && kimiObservedManagedUsage()?.windows.length === 0, kimiObservedManagedUsage())

  const meta = await import('../../src/models/roads/meta/metaUsageState.ts')
  const { writeMetaMuseCodeGrant } = await import('../../src/models/roads/meta/metaAccounts.ts')
  writeMetaMuseCodeGrant({ accessToken: 'fixture-only', apiKey: 'fixture-key', observedAtMs: now, usage: { weekly: { usedPercent: 95 } } })
  const sample = async (subs_usage: unknown) => {
    const reading = await meta.refreshMetaMuseCodeUsage({ fetchImpl: response({ is_subs_active: true, subs_usage }), force: true })
    return meta.metaMuseCodeWindowViews(reading.usage).map(w => w.usedPct)
  }
  const none = await sample({})
  check('an empty Meta reading replaces the stored usage', none.length === 0, none)
  const back = await sample({ weekly: { used_percent: 6 } })
  check('the next Meta reading can restore the window', back.join() === '6', back)
  const malformed = await sample('invalid')
  check('a malformed Meta payload does not clear the last reading', malformed.join() === '6', malformed)
} finally {
  if (!runner) rmSync(home, { recursive: true, force: true })
}
console.log(`usage windows: ${checks} checks, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
