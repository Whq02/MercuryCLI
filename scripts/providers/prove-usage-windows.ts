#!/usr/bin/env bun
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'usage-windows-'))
const base = 'http://127.0.0.1:9'
delete process.env.MERCURY_HOME
for (const name of Object.keys(process.env)) if (/_API_KEY$|^ANTHROPIC_|^MERCURY_(USAGE_SEED|OAUTH_TOKEN|MOCK_LIMITS)$/.test(name)) delete process.env[name]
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
  writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only', expiresAt: Date.now() + 3600000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }))
  const openai = await import('../../src/models/roads/openai/openaiLimitState.ts')
  const claude = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
  const { openaiObservedWindowViews, anthropicWindowViews, usageForProvider, usageSummaryWords } = await import('../../src/models/roads/providerUsage.ts')
  const { providerLimitWarning, preferSessionLimitWarning } = await import('../../src/models/roads/limitWarning.ts')
  const { sessionFactsFromWire } = await import('../../src/engine/connector/seatWire.ts')
  const { observedFamilyWindow } = await import('../../src/models/roads/capFailover.ts')
  const { resolveProviderUsability } = await import('../../src/models/roads/providerUsability.ts')
  const { usageStaleAfterMs } = await import('../../src/models/roads/usageFreshness.ts')
  const now = Date.now()
  const reset = Math.floor(now / 1000) + 30000
  const band = (pct: number, mins: number) => ({ used_percent: pct, limit_window_seconds: mins * 60, reset_at: reset })
  const headers = (t: number, five?: number, week?: number): void => {
    const h = new Headers()
    for (const [key, used, mins] of [['primary', five, 300], ['secondary', week, 10080]] as const) {
      if (used === undefined) continue
      h.set(`x-codex-${key}-used-percent`, String(used))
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
  const shown = () => openaiObservedWindowViews(reads).map(w => `${w.label}:${w.usedPct}`).join(',')
  const warns = () => providerLimitWarning({ model: 'gpt-6.3-astra', reads }) !== null
  const cap = () => observedFamilyWindow('openai', { openaiActiveSource: () => 'chatgpt-subscription', openaiWall: () => null, openaiBands: () => openaiObservedWindowViews(reads).map(w => ({ ...w, usedPct: w.usedPct!, windowName: w.label })) })
  const usable = () => resolveProviderUsability({ gptSeat: () => ({ state: 'ready' }), anthropicApiKey: () => null, anthropicSubscriber: () => false, anthropicLimitStatus: () => 'unknown', zaiKeyPresent: () => false, openaiLimitWindow: () => openai.openaiLimitWindow('chatgpt-subscription') }).openai
  headers(now, 95, 4)
  check('the high window warns but is not itself a refusal', warns() && cap().state === 'warning' && usable().usable && !usable().limitBlocker, shown())
  const earlier = observed()
  const warning = providerLimitWarning({ model: 'gpt-6.3-astra', reads })
  headers(now + 1, undefined, 5)
  openai.adoptOpenaiObservedUsage(earlier)
  check('a later header set removes a band, its warning and failover weight; replaying the older facts restores none', shown() === 'wk:5' && !warns() && cap().usedPct === 5 && !usable().limitBlocker, shown())
  headers(now + 2)
  check('an ordinary response without usage headers is not an empty set', shown() === 'wk:5', shown())
  headers(now + 3, 0, 6)
  check('a real zero-percent window can come back', shown() === '5h:0,wk:6', shown())
  openai.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '0', 'x-codex-primary-reset-after-seconds': '0' }), () => now + 4)
  const empty = observed()
  check('a zero slot with no length and no future reset leaves no meter or invented zero', shown() === '' && !warns() && usageSummaryWords(usageForProvider('openai', reads)).includes('no windows stated'), shown())
  openai.forgetOpenaiLimitSource('chatgpt-subscription')
  openai.adoptOpenaiObservedUsage(earlier)
  const facts = sessionFactsFromWire({ model: { effective: 'gpt-6.3-astra' }, usage: { total_cost_usd: 0, openai_observed: empty }, skills: [], mcp: [], permission_mode: 'default', workspace: {}, queue: [] })
  openai.adoptOpenaiObservedUsage(facts?.usage.openaiObserved)
  check('an empty set reaches a second reader of session facts', shown() === '', observed())
  openai.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '0', 'x-codex-primary-reset-after-seconds': '300' }), () => now + 5)
  check('a future reset is enough to identify a real zero', shown() === 'win:0', shown())
  headers(now + 6, 1, 7)
  openai.adoptOpenaiObservedUsage({ primary: { usedPct: 2, windowMinutes: 300, observedAtMs: now + 7 } })
  check('an older runner without a set time updates its figure without dropping others', shown() === '5h:2,wk:7', shown())
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: band(3, 300), secondary_window: band(99, 10080) }, credits: { has_credits: true, unlimited: false, balance: '8' } }, now + 8)
  headers(now + 9, 8)
  check('a fresh endpoint sets the membership; headers refresh only the figures they carry', shown() === '5h:8,wk:99' && warns(), shown())
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: band(10, 300), secondary_window: null } }, now + 10)
  headers(now + 11, 11, 99)
  check('an omitted endpoint band stays gone on the next reply, without losing credits', shown() === '5h:11' && !warns() && cap().usedPct === 11 && observed().credits?.balance === '8', observed())
  check('a session warning cannot replace a newer endpoint reading', warning !== null && preferSessionLimitWarning(warning, null) === null, warning)
  openai.recordOpenaiUsageResponse({ rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 0, reset_at: 1 }, secondary_window: band(4, 10080) } }, now + 12)
  check('the endpoint can restore weekly alone beside an empty slot', shown() === 'wk:4', shown())
  check('malformed usage is not a reading', !openai.recordOpenaiUsageResponse({ rate_limit: { secondary_window: { used_percent: -1 } } }, now + 13) && shown() === 'wk:4', shown())
  openai.recordOpenaiUsageResponse({ rate_limit: {} }, now + 14)
  headers(now + 15, 99)
  check('a stated empty endpoint set also governs the next header', shown() === '' && !warns(), shown())
  headers(now + 16 + usageStaleAfterMs(), 2)
  check('after the endpoint freshness horizon a new header can supply the set', shown() === '5h:2', shown())
  openai.recordOpenaiUsageLimit(reset * 1000, 'chatgpt-subscription')
  headers(now + 17 + usageStaleAfterMs(), 3)
  check('a separately observed refusal is still reported', usable().limit === 'rejected', usable())

  const endpoint = (utilization: number) => ({ utilization, resets_at: new Date(reset * 1000).toISOString() })
  const anthropic = () => anthropicWindowViews().map(w => `${w.key}:${Math.round(w.usedPct ?? -1)}`).join(',')
  claude.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-7d-utilization': '0.95', 'anthropic-ratelimit-unified-7d-reset': String(reset) }))
  const fact = claude.anthropicObservedUsage()
  check('Anthropic lists only the stated window', !!fact && anthropic() === '7d:95', { fact, shown: anthropic() })
  const at = Date.now() + 10
  claude.foldUtilizationFromEndpoint({ five_hour: endpoint(7) }, undefined, at)
  check('an endpoint omission also removes the old Anthropic warning', anthropic() === '5h:7' && !providerLimitWarning({ model: 'claude-fable-5-2', reads }), anthropic())
  const fiveHour = { utilization: 0.08, resetsAt: reset, observedAtMs: at + 1 }
  const sevenDay = { utilization: 0.95, resetsAt: reset, observedAtMs: at + 1 }
  const owner = fact?.owner
  claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: at + 1, fiveHour, sevenDay })
  check('Anthropic header updates cannot add a band to the fresh endpoint set', anthropic() === '5h:8', anthropic())
  claude.foldUtilizationFromEndpoint({ five_hour: endpoint(10), seven_day: endpoint(4) }, undefined, at + 2)
  claude.adoptAnthropicObservedUsage({ owner, windowsAtMs: at + 3, fiveHour: { ...fiveHour, observedAtMs: at + 3 } })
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
  rmSync(home, { recursive: true, force: true })
}
console.log(`usage windows: ${checks} checks, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
