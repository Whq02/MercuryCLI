#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'mock-limits-per-model-home-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'
process.env.MERCURY_MOCK_LIMITS = '1'
delete process.env.MERCURY_MOCK_USAGE_PAYLOAD
delete process.env.MERCURY_USAGE_SEED
delete process.env.MERCURY_MODEL

let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => {
  checks++
  if (!ok) failures++
  const tail = ok ? '' : (detail ? ' — ' + detail : '') + (hint ? ' — ' + hint : '')
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${tail}`)
}
const section = (t: string): void => {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const j = (v: unknown): string => JSON.stringify(v)

const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const mock = await import('../../src/models/roads/anthropic/mockRateLimits.ts')
const limits = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
const armScenario = (scenario: Parameters<typeof mock.setMockRateLimitScenario>[0]): void => {
  mock.setMockRateLimitScenario(scenario)
  limits.extractQuotaStatusFromHeaders(new globalThis.Headers())
}
const tiers = await import('../../src/models/roads/usageTiers.ts')
const usage = await import('../../src/models/roads/providerUsage.ts')
const { rateLimitWindowName } = await import('../../src/models/roads/anthropic/rateLimitMessages.ts')
const { providerLimitWarningFacts } = await import('../../src/models/roads/limitWarning.ts')
type Reads = Parameters<typeof providerLimitWarningFacts>[0] extends { reads?: infer R } | undefined ? R : never

const RED = 'RED WHERE THE PER-MODEL SCENARIO SPEAKS A HEADER THE WIRE NEVER CARRIES'
const FIRST = tiers.FIRST_WARNING_PCT
const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5'
const OTHERS = ['claude-fable-5-1', 'claude-haiku-4-5']
const nowS = Math.floor(Date.now() / 1000)
const weekAhead = nowS + 7 * 24 * 3600
const entry = { id: 'fixture', provider: 'anthropic', kind: 'subscription-oauth', label: 'fixture', custodian: 'anthropic-slots' } as const
const reads = (): Reads => ({
  route: () => 'anthropic',
  activeEntry: () => entry,
  spend: () => ({ inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }),
  anthropicPlan: () => 'max',
  anthropicLimits: () => limits.currentLimits,
  anthropicWindows: () => ({
    fiveHour: { key: '5h', state: 'live', usedPct: 12, resetsAtMs: weekAhead * 1000 },
    sevenDay: { key: '7d', state: 'live', usedPct: 36, resetsAtMs: weekAhead * 1000 },
  }),
}) as unknown as Reads
const warns = (model: string): ReturnType<typeof providerLimitWarningFacts> => providerLimitWarningFacts({ model, reads: reads() })
const pools = (): string[] => usage.anthropicPoolWindowViews().map(w => `${w.key}=${Math.round(w.usedPct ?? -1)}`)
const grammar = (pct: number, name: string): RegExp => new RegExp(`^Anthropic: ${pct}% of the ${name} used · resets `)
const speaks = (model: string, name: string): boolean => {
  const facts = warns(model)
  return facts !== null && grammar(FIRST, name).test(facts.view.text) && facts.tier === FIRST && facts.pct === FIRST
}

section('§1 the Opus scenario through the seam road: opus-warning speaks the Opus pool, and only to an Opus seat')
const versionBefore = limits.getUsageRecordVersion()
armScenario('opus-warning')
check('the E9 read still names the scenario from its headers', mock.getCurrentMockScenario() === 'opus-warning', j(mock.getCurrentMockScenario()), 'getCurrentMockScenario in src/models/roads/anthropic/mockRateLimits.ts must name the armed scenario after extractQuotaStatusFromHeaders in src/models/roads/anthropic/anthropicLimits.ts reads the headers')
const opus = warns(OPUS)
check(`${RED}: an Opus seat reads the Opus pool at the first tier — "… of the Opus limit used"`, opus !== null && grammar(FIRST, 'Opus limit').test(opus.view.text) && opus.windowKey === 'seven_day_opus' && opus.tier === FIRST && opus.pct === FIRST, j(opus), 'the opus-warning scenario in src/models/roads/anthropic/mockRateLimits.ts must land the Opus pool in the record that providerLimitWarningFacts in src/models/roads/limitWarning.ts reads for an Opus seat')
check(`${RED}: the pool rides the record the strip reads — the live pool view holds the Opus week at the first tier and no other pool`, j(pools()) === j([`seven_day_opus=${FIRST}`]), j(pools()), 'anthropicPoolWindowViews in src/models/roads/providerUsage.ts must list the Opus week at the first tier and no other pool while opus-warning is armed')
check("the record moved at the arming, so the strip re-reads on the record's change signal instead of waiting for a poll", limits.getUsageRecordVersion() > versionBefore, `${versionBefore} → ${limits.getUsageRecordVersion()}`, 'arming a scenario in src/models/roads/anthropic/mockRateLimits.ts must bump the usage record version in src/models/roads/anthropic/anthropicLimits.ts')
check('the Opus pool binds only an Opus model: a Sonnet, a Fable and a Haiku seat read nothing', [SONNET, ...OTHERS].every(m => warns(m) === null), j([SONNET, ...OTHERS].map(m => warns(m)?.view.text ?? null)), 'providerLimitWarningFacts in src/models/roads/limitWarning.ts must bind the Opus pool to an Opus model only')
check('the header latch keeps its shape — allowed, the Opus claim, no utilization (a header never states a pool on the real wire)', limits.currentLimits.status === 'allowed' && limits.currentLimits.rateLimitType === 'seven_day_opus' && limits.currentLimits.utilization === undefined, j(limits.currentLimits), 'the header latch built from the scenario in src/models/roads/anthropic/mockRateLimits.ts must carry status allowed and the seven_day_opus claim with no utilization')
const payloadOpus = mock.mockUtilizationPayload()
check("the mock's usage payload states the armed pool and nothing else in a home with no env payload", payloadOpus !== null && j(Object.keys(payloadOpus)) === j(['seven_day_opus']) && payloadOpus.seven_day_opus?.utilization === FIRST && Date.parse(payloadOpus.seven_day_opus?.resets_at ?? '') / 1000 > nowS, j(payloadOpus), 'mockUtilizationPayload in src/models/roads/anthropic/mockRateLimits.ts must state only the armed pool, at the first tier, with a reset in the future')

section('§2 the Sonnet scenario: sonnet-warning speaks the Sonnet pool, and the Opus pool leaves with its scenario')
armScenario('sonnet-warning')
check('the Sonnet word in this home: no plan word, so the pool is the "Sonnet limit" (a pro or enterprise plan would say "weekly limit")', rateLimitWindowName('seven_day_sonnet') === 'Sonnet limit', rateLimitWindowName('seven_day_sonnet'), 'rateLimitWindowName in src/models/roads/anthropic/rateLimitMessages.ts must say Sonnet limit when no plan word is set; check the home the proof sets up does not carry a plan')
check(`${RED}: a Sonnet seat reads the Sonnet pool at the first tier — "… of the Sonnet limit used"`, speaks(SONNET, 'Sonnet limit'), j(warns(SONNET)), 'the sonnet-warning scenario in src/models/roads/anthropic/mockRateLimits.ts must land the Sonnet pool so providerLimitWarningFacts in src/models/roads/limitWarning.ts words it for a Sonnet seat')
check('the Opus pool is gone with its scenario: the Opus seat reads nothing and the live pool view holds only the Sonnet week', warns(OPUS) === null && j(pools()) === j([`seven_day_sonnet=${FIRST}`]), j({ opus: warns(OPUS)?.view.text ?? null, pools: pools() }), 'switching scenario in src/models/roads/anthropic/mockRateLimits.ts must drop the Opus pool from the record when the Sonnet scenario is armed')
check('E9 names the Sonnet scenario', mock.getCurrentMockScenario() === 'sonnet-warning', j(mock.getCurrentMockScenario()), 'getCurrentMockScenario in src/models/roads/anthropic/mockRateLimits.ts must name sonnet-warning once it is armed')
check('a Fable and a Haiku seat read nothing', OTHERS.every(m => warns(m) === null), j(OTHERS.map(m => warns(m)?.view.text ?? null)), 'providerLimitWarningFacts in src/models/roads/limitWarning.ts must return nothing for a model that is neither Opus nor Sonnet on a per-model scenario')

section('§3 the runner road and the leaving: a direct scenario set speaks too; normal and clear drop the pool')
mock.setMockRateLimitScenario('opus-warning')
check('a direct set on the runner (no header ingestion) lands the pool the same way', speaks(OPUS, 'Opus limit') && j(pools()) === j([`seven_day_opus=${FIRST}`]), j({ opus: warns(OPUS)?.view.text ?? null, pools: pools() }), 'setMockRateLimitScenario in src/models/roads/anthropic/mockRateLimits.ts must land the pool in the usage record itself, without header ingestion')
armScenario('normal')
check("'normal' leaves the per-model scenario: no pool remains and both seats read nothing", pools().length === 0 && warns(OPUS) === null && warns(SONNET) === null, j({ pools: pools(), opus: warns(OPUS)?.view.text ?? null, sonnet: warns(SONNET)?.view.text ?? null }), 'setting the normal scenario in src/models/roads/anthropic/mockRateLimits.ts must remove the per-model pool from the usage record')
armScenario('opus-warning')
mock.setMockRateLimitScenario('clear')
check("'clear' drops the pool with the headers: nothing remains in the record or the payload", pools().length === 0 && warns(OPUS) === null && mock.mockUtilizationPayload() === null, j({ pools: pools(), payload: mock.mockUtilizationPayload() }), 'setting the clear scenario in src/models/roads/anthropic/mockRateLimits.ts must drop the pool from the record and make mockUtilizationPayload return null')

section('§4 the control: the shared weekly warning still speaks on every seat from the header latch, and states no pool')
armScenario('approaching-weekly-limit')
check('approaching-weekly-limit warns every seat in the weekly words', [OPUS, SONNET, ...OTHERS].every(m => grammar(FIRST, 'weekly limit').test(warns(m)?.view.text ?? '')), j([OPUS, SONNET, ...OTHERS].map(m => warns(m)?.view.text ?? null)), 'the approaching-weekly-limit scenario in src/models/roads/anthropic/mockRateLimits.ts must still warn every seat from the header latch (providerLimitWarningFacts in src/models/roads/limitWarning.ts)')
check('…and states no pool', pools().length === 0, j(pools()), 'the approaching-weekly-limit scenario in src/models/roads/anthropic/mockRateLimits.ts must not write any per-model pool into the record')

section('§5 the env payload: byte-identical with no per-model scenario armed; the armed pool lays over it; leaving re-folds it')
const iso = new Date(weekAhead * 1000).toISOString()
const payload = {
  five_hour: { utilization: 36, resets_at: iso },
  seven_day: { utilization: 44, resets_at: iso },
  seven_day_fable: { utilization: 61, resets_at: iso },
}
process.env.MERCURY_MOCK_USAGE_PAYLOAD = j(payload)
armScenario('normal')
check('with no per-model scenario armed the mock payload is the env payload, byte for byte', j(mock.mockUtilizationPayload()) === j(payload), j(mock.mockUtilizationPayload()), 'mockUtilizationPayload in src/models/roads/anthropic/mockRateLimits.ts must return the MERCURY_MOCK_USAGE_PAYLOAD env payload unchanged when no per-model scenario is armed')
armScenario('opus-warning')
const overlaid = mock.mockUtilizationPayload()
check("a per-model scenario lays its pool over the env payload and keeps every window the payload states", overlaid?.five_hour?.utilization === 36 && overlaid?.seven_day?.utilization === 44 && overlaid?.seven_day_fable?.utilization === 61 && overlaid?.seven_day_opus?.utilization === FIRST, j(overlaid), 'mockUtilizationPayload in src/models/roads/anthropic/mockRateLimits.ts must add the armed pool to the env payload and keep every window the payload states')
const raw = limits.getRawUtilization()
check("the record carries the payload's windows and pools beside the scenario's pool: 7d 44 · Fable 61 · Opus at the first tier", Math.round((raw.seven_day?.utilization ?? 0) * 100) === 44 && j(pools()) === j(['seven_day_fable=61', `seven_day_opus=${FIRST}`]), j({ sevenDay: raw.seven_day, pools: pools() }), 'the usage record in src/models/roads/anthropic/anthropicLimits.ts must hold the env payload windows beside the scenario pool (getRawUtilization, anthropicPoolWindowViews in src/models/roads/providerUsage.ts)')
check('the Fable seat reads nothing on the Opus scenario (its own pool sits under the tier; the Opus pool is not its own)', warns('claude-fable-5-1') === null && speaks(OPUS, 'Opus limit'), j({ fable: warns('claude-fable-5-1')?.view.text ?? null, opus: warns(OPUS)?.view.text ?? null }), 'providerLimitWarningFacts in src/models/roads/limitWarning.ts must return nothing for a Fable seat on the Opus scenario')
armScenario('normal')
const rawAfter = limits.getRawUtilization()
check("leaving the per-model scenario re-folds the env payload: the Opus pool is gone, the payload's windows and Fable pool stand, the payload is the env's again", j(pools()) === j(['seven_day_fable=61']) && Math.round((rawAfter.seven_day?.utilization ?? 0) * 100) === 44 && j(mock.mockUtilizationPayload()) === j(payload), j({ pools: pools(), sevenDay: rawAfter.seven_day }), 'leaving a per-model scenario in src/models/roads/anthropic/mockRateLimits.ts must re-fold the env payload into the record in src/models/roads/anthropic/anthropicLimits.ts and drop the scenario pool')
delete process.env.MERCURY_MOCK_USAGE_PAYLOAD
mock.setMockRateLimitScenario('clear')

const SCENARIO_HINT = 'fix the scenario headers and setters in src/models/roads/anthropic/mockRateLimits.ts (setMockRateLimitScenario, setMockUsagePercent, getMockHeaders), the decoding in extractQuotaStatusFromHeaders (src/models/roads/anthropic/anthropicLimits.ts), the tier percents in src/models/roads/usageTiers.ts, observedFamilyWindow (src/models/roads/capFailover.ts) or providerLimitWarningFacts (src/models/roads/limitWarning.ts), whichever this label names'
const { observedFamilyWindow, decideCapAction } = await import('../../src/models/roads/capFailover.ts')
delete process.env.ANTHROPIC_BASE_URL
{
  const SCENARIO = 'approaching-weekly-limit'
  const LATCH_RED = 'RED WHERE THE SCENARIO SETS A BARE LATCH THE DECODER DEMOTES'
  const quietReads = (): Reads => ({
    route: () => 'anthropic',
    activeEntry: () => entry,
    spend: () => ({ inputTokens: 0, outputTokens: 0, costUSD: 0, models: 0 }),
    anthropicPlan: () => 'max',
    anthropicLimits: () => limits.currentLimits,
    anthropicWindows: () => ({
      fiveHour: { key: '5h', state: 'live', usedPct: 12, resetsAtMs: weekAhead * 1000 },
      sevenDay: { key: '7d', state: 'live', usedPct: 36, resetsAtMs: weekAhead * 1000 },
    }),
    anthropicPoolWindows: () => [],
  }) as unknown as Reads

  section('§6 the seam road: approaching-weekly-limit through the real ingestion')
  armScenario(SCENARIO)
  check('the E9 read still names the scenario from its headers', mock.getCurrentMockScenario() === SCENARIO, j(mock.getCurrentMockScenario()), SCENARIO_HINT)
  const headers = mock.getMockHeaders() ?? {}
  check(`${LATCH_RED}: the scenario speaks the 7d utilization at the first tier, the percent the tiers speak at`, Number(headers['anthropic-ratelimit-unified-7d-utilization']) * 100 === tiers.FIRST_WARNING_PCT && Number(headers['anthropic-ratelimit-unified-7d-reset']) > Math.floor(Date.now() / 1000), j(headers), SCENARIO_HINT)
  const latch = limits.currentLimits
  check(`${LATCH_RED}: the decoder keeps the latch — allowed_warning on the weekly window with its utilization`, latch.status === 'allowed_warning' && latch.rateLimitType === 'seven_day' && latch.utilization !== undefined && Math.round(latch.utilization * 100) === tiers.FIRST_WARNING_PCT, j(latch), SCENARIO_HINT)
  check('the tier owner reads the first tier off it', tiers.usageWarningTier((latch.utilization ?? 0) * 100) === tiers.FIRST_WARNING_PCT && tiers.usageWindowState((latch.utilization ?? 0) * 100) === 'warning', j({ utilization: latch.utilization }), SCENARIO_HINT)

  section('§7 the tier owner\'s road: the resolver, the strip and the card read the scenario as the first warning')
  const fact = observedFamilyWindow('anthropic', { now: Date.now, anthropicWindows: () => [], anthropicPools: () => [] }, { model: 'fable' })
  check(`${LATCH_RED}: the resolver reads 'warning' at the first tier on the weekly limit`, fact.state === 'warning' && fact.warningTier === tiers.FIRST_WARNING_PCT && fact.usedPct === tiers.FIRST_WARNING_PCT && fact.windowName === limits.getRateLimitDisplayName('seven_day'), j(fact), SCENARIO_HINT)
  check('a warning never offers a handoff, on any posture', (['off', 'offer', 'auto'] as const).every(p => decideCapAction(p, fact.state).kind === 'none'), '', SCENARIO_HINT)
  const facts = providerLimitWarningFacts({ model: 'fable', reads: quietReads() })
  check(`${LATCH_RED}: the strip warns in the one grammar at the first tier, the header's percent beating the quiet meters`, facts !== null && facts.tier === tiers.FIRST_WARNING_PCT && facts.pct === tiers.FIRST_WARNING_PCT && new RegExp(`^Anthropic: ${tiers.FIRST_WARNING_PCT}% of the weekly limit used · resets `).test(facts.view.text), j(facts), SCENARIO_HINT)

  section('§8 the controls: the other scenarios and the 7d setter keep their shapes')
  mock.setMockRateLimitScenario('normal')
  limits.extractQuotaStatusFromHeaders(new globalThis.Headers())
  check("'normal' reads allowed with no utilization", limits.currentLimits.status === 'allowed' && limits.currentLimits.utilization === undefined, j(limits.currentLimits), SCENARIO_HINT)
  mock.setMockRateLimitScenario('weekly-limit-reached')
  limits.extractQuotaStatusFromHeaders(new globalThis.Headers())
  check("'weekly-limit-reached' still reads rejected on the weekly window", limits.currentLimits.status === 'rejected' && limits.currentLimits.rateLimitType === 'seven_day', j(limits.currentLimits), SCENARIO_HINT)
  mock.setMockUsagePercent('7d', tiers.SECOND_WARNING_PCT)
  limits.extractQuotaStatusFromHeaders(new globalThis.Headers())
  check('the 7d usage setter speaks the second tier through the same ingestion', limits.currentLimits.status === 'allowed_warning' && Math.round((limits.currentLimits.utilization ?? 0) * 100) === tiers.SECOND_WARNING_PCT, j(limits.currentLimits), SCENARIO_HINT)
  armScenario(SCENARIO)
  check('the scenario re-arms after the 7d setter, byte for byte the first tier again', limits.currentLimits.status === 'allowed_warning' && Math.round((limits.currentLimits.utilization ?? 0) * 100) === tiers.FIRST_WARNING_PCT && mock.getCurrentMockScenario() === SCENARIO, j(limits.currentLimits), SCENARIO_HINT)
  mock.setMockRateLimitScenario('clear')
  check('clear disarms', mock.getMockHeaders() === null || mock.shouldProcessMockLimits() === false, '', SCENARIO_HINT)
}

rmSync(HOME, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '✅' : '❌'} the per-model warning scenarios speak: ${checks - failures}/${checks} checks passed`)
process.exit(failures === 0 ? 0 : 1)
