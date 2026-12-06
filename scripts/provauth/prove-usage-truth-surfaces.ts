#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(title: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + title + '\n' + '─'.repeat(76))
}

console.log('============================================================')
console.log(' PROVAUTH — usage truth: one answer behind every surface')
console.log('============================================================')

const savedEnv: Record<string, string | undefined> = {}
for (const key of [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'ZAI_API_KEY',
  'OPENROUTER_API_KEY',
  'GOOGLE_API_KEY',
  'GEMINI_API_KEY',
  'MOONSHOT_API_KEY',
  'DEEPSEEK_API_KEY',
  'HF_TOKEN',
  'MERCURY_COMPAT_BASE_URL',
  'MERCURY_COMPAT_API_KEY',
  'MERCURY_COMPAT_LABEL',
  'MERCURY_COMPAT_MODELS',
  'MERCURY_LOCAL_BASE_URL',
  'MERCURY_USAGE_SEED',
  'MERCURY_CONFIG_DIR',
  'MERCURY_AUTH_SCOPE_DIR',
  'MERCURY_MODEL',
]) {
  savedEnv[key] = process.env[key]
  delete process.env[key]
}
const scratchHome = mkdtempSync(join(tmpdir(), 'prove-usage-truth-'))
process.env.MERCURY_CONFIG_DIR = scratchHome
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_OPENAI_AUTH_BASE = 'https://fixture.invalid/oauth'
process.env.MERCURY_OPENAI_CHATGPT_BASE = 'https://fixture.invalid/backend-api/codex'
process.env.MERCURY_OPENAI_API_BASE = 'https://fixture.invalid/v1'
process.env.MERCURY_OPENROUTER_AUTH_BASE = 'https://fixture.invalid/auth'
process.env.MERCURY_OPENROUTER_API_BASE = 'https://fixture.invalid/api/v1'
process.env.MERCURY_GEMINI_API_BASE = 'https://fixture.invalid/v1beta'
process.env.MERCURY_ZAI_API_BASE = 'https://fixture.invalid/zai'

const { enableConfigs } = await import('../../src/platform/settings/config.js')
const { noteCredentialChange } = await import('../../src/models/sign-in/account-ledger/signInLedger.ts')
enableConfigs()

const discovery = await import('../../src/models/roads/providerDiscovery.js')
const providerUsage = await import('../../src/models/roads/providerUsage.js')
const usageTab = await import('../../src/screen/settings/Usage.js')
const usability = await import('../../src/models/roads/providerUsability.js')
const openaiLimits = await import('../../src/models/roads/openai/openaiLimitState.js')
const claudeLimits = await import('../../src/models/roads/anthropic/anthropicLimits.js')
const quota = await import('../../src/screen/cockpit-gauges/quota.js')
import type { ProviderFamilyId } from '../../src/models/roads/providerAdapter.js'

const ROOT = join(import.meta.dir, '..', '..')

function surfaceFacts(family: ProviderFamilyId, model: string) {
  const presences = providerUsage.providerFamilyPresences()
  const row = presences.find(p => p.id === family)
  const plan = usageTab.usageSectionPlan(presences)
  const sectionRow = plan.find(s => s.id === family)
  const asu = providerUsage.activeSourceUsage({ model, reads: {} })
  const use = usability.resolveProviderUsability()[family as keyof ReturnType<typeof usability.resolveProviderUsability>]
  return { row, sectionRow, asu, use }
}

interface FamilyLeg {
  family: ProviderFamilyId
  model: string
  connect: () => void
  disconnect: () => void
  whyNotNames: string
}

const LEGS: FamilyLeg[] = [
  {
    family: 'anthropic',
    model: 'claude-sonnet-5',
    connect: () => void (process.env.ANTHROPIC_API_KEY = 'sk-ant-fixture000'),
    disconnect: () => void delete process.env.ANTHROPIC_API_KEY,
    whyNotNames: '/logins',
  },
  {
    family: 'openai',
    model: 'gpt-5.6-sol',
    connect: () => void (process.env.OPENAI_API_KEY = 'sk-fixture000'),
    disconnect: () => void delete process.env.OPENAI_API_KEY,
    whyNotNames: '/logins',
  },
  {
    family: 'zai',
    model: 'glm-4.7',
    connect: () => void (process.env.ZAI_API_KEY = 'zai-fixture000'),
    disconnect: () => void delete process.env.ZAI_API_KEY,
    whyNotNames: '/logins zai',
  },
  {
    family: 'openrouter',
    model: 'openrouter/qwen/qwen3-coder',
    connect: () => void (process.env.OPENROUTER_API_KEY = 'sk-or-fixture000'),
    disconnect: () => void delete process.env.OPENROUTER_API_KEY,
    whyNotNames: '/logins',
  },
  {
    family: 'gemini',
    model: 'gemini-2.5-pro',
    connect: () => void (process.env.GEMINI_API_KEY = 'AIza-fixture000'),
    disconnect: () => void delete process.env.GEMINI_API_KEY,
    whyNotNames: '/logins',
  },
  {
    family: 'moonshot',
    model: 'kimi-k2-0905-preview',
    connect: () => void (process.env.MOONSHOT_API_KEY = 'sk-moonshot-fixture000'),
    disconnect: () => void delete process.env.MOONSHOT_API_KEY,
    whyNotNames: '/logins moonshot',
  },
  {
    family: 'deepseek',
    model: 'deepseek-chat',
    connect: () => void (process.env.DEEPSEEK_API_KEY = 'sk-deepseek-fixture000'),
    disconnect: () => void delete process.env.DEEPSEEK_API_KEY,
    whyNotNames: '/logins deepseek',
  },
  {
    family: 'openai-compat',
    model: 'compat/fixture-model',
    connect: () => void (process.env.MERCURY_COMPAT_BASE_URL = 'https://fixture.invalid/compat/v1'),
    disconnect: () => void delete process.env.MERCURY_COMPAT_BASE_URL,
    whyNotNames: 'MERCURY_COMPAT_BASE_URL',
  },
  {
    family: 'huggingface',
    model: 'huggingface/fixture/model',
    connect: () => void (process.env.HF_TOKEN = 'hf_fixture000'),
    disconnect: () => void delete process.env.HF_TOKEN,
    whyNotNames: '/logins',
  },
]

function assertState(
  name: string,
  facts: ReturnType<typeof surfaceFacts>,
  connected: boolean,
  whyNotNames: string,
): void {
  const { row, sectionRow, asu, use } = facts
  check(`${name}: family row exists in the presence enumeration`, row !== undefined, 'add the family to providerFamilyPresences in src/models/roads/providerUsage.ts')
  check(`${name}: a /usage section mounts for the family`, sectionRow !== undefined, 'usageSectionPlan in src/screen/settings/usage/plan.ts returned no section for this family; mount one')
  if (!row || !sectionRow) return
  check(
    `${name}: tab gate (presences.credentialed) reads ${connected}`,
    row.credentialed === connected,
    `credentialed=${row.credentialed}; fix providerFamilyPresences in src/models/roads/providerUsage.ts so the family reads credentialed only while signed in`,
  )
  check(
    `${name}: rail/deck source (activeSourceUsage) agrees`,
    (asu.sourceKind !== 'none') === connected,
    `sourceKind=${asu.sourceKind}; fix activeSourceUsage in src/models/roads/providerUsage.ts so it agrees with the presence gate`,
  )
  check(
    `${name}: usability credential axis agrees`,
    (use.credential !== 'none') === connected,
    `credential=${use.credential}; fix resolveProviderUsability in src/models/roads/providerUsability.ts so its credential axis agrees with the presence gate`,
  )
  if (connected) {
    check(`${name}: a connected lane carries NO why-not`, asu.whyNot === undefined, `whyNot=${asu.whyNot}; activeSourceUsage in src/models/roads/providerUsage.ts must leave whyNot unset for a connected family`)
  } else {
    check(
      `${name}: the signed-out why-not names the family's connect home`,
      typeof asu.whyNot === 'string' && asu.whyNot.includes(whyNotNames),
      `whyNot=${asu.whyNot}; activeSourceUsage in src/models/roads/providerUsage.ts must name ${whyNotNames} when the family is signed out`,
    )
    check(`${name}: a signed-out lane renders NO windows`, asu.windows.length === 0, 'activeSourceUsage in src/models/roads/providerUsage.ts must return no windows for a signed-out family')
  }
}

section('§1 the consistency equation — ten families × {signed-out, signed-in, signed-out}')
for (const leg of LEGS) {
  leg.disconnect()
  discovery.__resetProviderDiscoveryForTest()
  assertState(`${leg.family} pre`, surfaceFacts(leg.family, leg.model), false, leg.whyNotNames)
  leg.connect()
  discovery.__resetProviderDiscoveryForTest()
  assertState(`${leg.family} in`, surfaceFacts(leg.family, leg.model), true, leg.whyNotNames)
  leg.disconnect()
  discovery.__resetProviderDiscoveryForTest()
  assertState(`${leg.family} out`, surfaceFacts(leg.family, leg.model), false, leg.whyNotNames)
}

{
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === '/api/version') return Response.json({ version: '0.0-fixture' })
      if (path === '/api/tags') return Response.json({ models: [{ name: 'fixture-llama', digest: 'f1x7ure0d1ge5' }] })
      return new Response('not found', { status: 404 })
    },
  })
  const base = `http://127.0.0.1:${server.port}`
  discovery.__resetProviderDiscoveryForTest()
  await discovery.refreshProviderDiscovery('local', { force: true })
  assertState('local pre', surfaceFacts('local', 'local/fixture-llama'), false, 'local server')
  process.env.MERCURY_LOCAL_BASE_URL = base
  discovery.__resetProviderDiscoveryForTest()
  await discovery.refreshProviderDiscovery('local', { force: true })
  assertState('local in', surfaceFacts('local', 'local/fixture-llama'), true, 'local server')
  delete process.env.MERCURY_LOCAL_BASE_URL
  discovery.__resetProviderDiscoveryForTest()
  await discovery.refreshProviderDiscovery('local', { force: true })
  assertState('local out', surfaceFacts('local', 'local/fixture-llama'), false, 'local server')
  server.stop(true)
}

section('§2 the operator frame cannot recur — sign-in lands after the boot prime; bands observed')
{
  discovery.__resetProviderDiscoveryForTest()
  openaiLimits.__resetOpenaiLimitStateForTest()
  const boot = surfaceFacts('openai', 'gpt-5.6-sol')
  check('frame: boot state reads not-connected everywhere', boot.row?.credentialed === false && boot.asu.sourceKind === 'none', 'with no credential the presence gate and activeSourceUsage (src/models/roads/providerUsage.ts) must both read not-connected')

  writeFileSync(
    join(scratchHome, '.openai-auth.json'),
    JSON.stringify({
      version: 1,
      tokens: {
        idToken: '',
        accessToken: 'fixture-access',
        refreshToken: 'fixture-refresh',
        accountId: 'acct_fixture',
        planType: 'plus',
      },
    }),
  )
  noteCredentialChange()
  openaiLimits.recordOpenaiRateHeaders(
    new Headers({
      'x-codex-primary-used-percent': '0',
      'x-codex-primary-window-minutes': '10080',
      'x-codex-primary-reset-after-seconds': '601140',
    }),
    () => 1_756_000_000_000,
  )

  const after = surfaceFacts('openai', 'gpt-5.6-sol')
  check(
    'frame: the tab gate reads the sign-in with NO discovery reset (the stale-cache class is dead)',
    after.row?.credentialed === true,
    `credentialed=${after.row?.credentialed}; the sign-in must reach providerFamilyPresences (src/models/roads/providerUsage.ts) through noteCredentialChange without a discovery reset`,
  )
  check('frame: the rail source is the subscription lane', after.asu.sourceKind === 'subscription-oauth', `sourceKind=${after.asu.sourceKind}; fix activeSourceUsage in src/models/roads/providerUsage.ts`)
  check(
    'frame: the rail renders the observed weekly band',
    after.asu.windows.some(w => w.key === 'wk' && w.usedPct === 0),
    `windows=${JSON.stringify(after.asu.windows)}; fix openaiObservedWindowViews in src/models/roads/providerUsage.ts or recordOpenaiRateHeaders in src/models/roads/openai/openaiLimitState.ts`,
  )
  check(
    'frame: the tab reads the SAME bands through the same view fn',
    JSON.stringify(providerUsage.openaiObservedWindowViews()) === JSON.stringify(after.asu.windows),
    'activeSourceUsage and openaiObservedWindowViews in src/models/roads/providerUsage.ts must serve the same windows',
  )
  check(
    'frame: the INVARIANT — no surface says not-connected while windows render',
    after.row?.credentialed === true && after.use.credential !== 'none' && after.asu.windows.length > 0,
    `credentialed=${after.row?.credentialed} credential=${after.use.credential} windows=${after.asu.windows.length}; the presence gate (providerUsage.ts), resolveProviderUsability (providerUsability.ts) and activeSourceUsage must agree`,
  )
  check('frame: the tier fact names the ChatGPT plan', after.asu.tier === 'ChatGPT Plus', `tier=${after.asu.tier}; activeSourceUsage in src/models/roads/providerUsage.ts must name the ChatGPT plan from the stored planType`)

  rmSync(join(scratchHome, '.openai-auth.json'))
  noteCredentialChange()
  const out = surfaceFacts('openai', 'gpt-5.6-sol')
  check('frame: sign-out empties the tab gate', out.row?.credentialed === false, 'after noteCredentialChange the presence gate in providerFamilyPresences (src/models/roads/providerUsage.ts) must re-read the removed sign-in')
  check('frame: sign-out empties the rail windows', out.asu.sourceKind === 'none' && out.asu.windows.length === 0, 'activeSourceUsage in src/models/roads/providerUsage.ts must drop observed windows once signed out')
  check('frame: sign-out restores the honest why-not', typeof out.asu.whyNot === 'string', 'activeSourceUsage in src/models/roads/providerUsage.ts must set whyNot once signed out')
  openaiLimits.__resetOpenaiLimitStateForTest()
}

section('§3 one window decode per family — shared view fns + the anthropic endpoint fold')
{

  const resetIso = new Date(1_756_000_000_000 + 3_600_000).toISOString()
  claudeLimits.foldUtilizationFromEndpoint({
    five_hour: { utilization: 37, resets_at: resetIso },
    seven_day: { utilization: 62, resets_at: resetIso },
  })
  const windows = quota.quotaWindows()
  check('fold: 5h round-trips to 37%', windows.fiveHour.state === 'live' && windows.fiveHour.usedPct === 37, `${JSON.stringify(windows.fiveHour)}; fix foldUtilizationFromEndpoint in src/models/roads/anthropic/anthropicLimits.ts or quotaWindows in src/screen/cockpit-gauges/quota.ts`)
  check('fold: 7d round-trips to 62%', windows.sevenDay.state === 'live' && windows.sevenDay.usedPct === 62, `${JSON.stringify(windows.sevenDay)}; fix foldUtilizationFromEndpoint in src/models/roads/anthropic/anthropicLimits.ts or quotaWindows in src/screen/cockpit-gauges/quota.ts`)
  check('fold: resets round-trip to the ISO instant (ms)', windows.fiveHour.resetsAtMs === Date.parse(resetIso), `resetsAtMs=${windows.fiveHour.resetsAtMs}; foldUtilizationFromEndpoint in src/models/roads/anthropic/anthropicLimits.ts must keep the ISO reset instant in ms`)
  const anthView = providerUsage.anthropicWindowViews()
  check(
    'fold: the owner view (rail read) serves the folded windows',
    anthView.some(w => w.key === '5h' && w.usedPct === 37) && anthView.some(w => w.key === '7d' && w.usedPct === 62),
    'anthropicWindowViews in src/models/roads/providerUsage.ts must serve the windows folded from the endpoint',
  )

  claudeLimits.__setRawUtilizationForTest({
    five_hour: { utilization: 0.5, resets_at: Math.floor(Date.parse(resetIso) / 1000) },
  })
  const merged = quota.quotaWindows()
  check('fold: a live header wins its window (5h=50%)', merged.fiveHour.usedPct === 50, `got ${merged.fiveHour.usedPct}; quotaWindows in src/screen/cockpit-gauges/quota.ts must prefer a live header window over the endpoint record`)
  check('fold: the endpoint still fills the absent window (7d=62%)', merged.sevenDay.usedPct === 62, `got ${merged.sevenDay.usedPct}; quotaWindows in src/screen/cockpit-gauges/quota.ts must fill an absent window from the endpoint record`)

  process.env.MERCURY_USAGE_SEED = '7d=90'
  const withSeed = quota.quotaWindows()
  check('fold: the endpoint observation beats the render seed (7d stays 62%)', withSeed.sevenDay.usedPct === 62, `got ${withSeed.sevenDay.usedPct}; quotaWindows in src/screen/cockpit-gauges/quota.ts must rank the endpoint record above the MERCURY_USAGE_SEED seed`)
  delete process.env.MERCURY_USAGE_SEED

  claudeLimits.__setRawUtilizationForTest({})
  claudeLimits.foldUtilizationFromEndpoint({
    five_hour: { utilization: null, resets_at: resetIso },
    seven_day: { utilization: Number.NaN, resets_at: resetIso },
  })
  const cleared = quota.quotaWindows()
  check('fold: an unusable observation clears its endpoint record (nothing fabricated)', cleared.sevenDay.state === 'unavailable' && cleared.fiveHour.state === 'unavailable', `five=${cleared.fiveHour.state} seven=${cleared.sevenDay.state}; foldUtilizationFromEndpoint in src/models/roads/anthropic/anthropicLimits.ts must clear the record for a null or NaN utilization`)

  const recorded = JSON.parse(readFileSync(join(ROOT, 'scripts/providers/fixtures/anthropic-oauth-usage.json'), 'utf8')) as { body: Record<string, unknown> }
  claudeLimits.foldUtilizationFromEndpoint({ ...recorded.body, five_hour: { utilization: 12, resets_at: resetIso } } as never)
  const extra = claudeLimits.getEndpointExtraUsage()
  check('fold: the recorded answer lands its extra-usage block in the same record (stated, turned off, endpoint-fed)', extra !== null && extra.stated && !extra.enabled && extra.source === 'endpoint', `${JSON.stringify(extra)}; foldUtilizationFromEndpoint in src/models/roads/anthropic/anthropicLimits.ts must store the extra-usage block of the recorded answer`)
  check('fold: the owner reads it as the subscription credits line', providerUsage.anthropicExtraUsageCredits().reason === 'extra usage off', `reason=${providerUsage.anthropicExtraUsageCredits().reason}; fix anthropicExtraUsageCredits in src/models/roads/providerUsage.ts`)
  claudeLimits.resetLimitsForCredentialSwitch()
  const afterSwitch = quota.quotaWindows()
  check(
    'fold: a credential switch empties header AND endpoint records',
    afterSwitch.fiveHour.state === 'unavailable' && afterSwitch.sevenDay.state === 'unavailable',
    'resetLimitsForCredentialSwitch in src/models/roads/anthropic/anthropicLimits.ts must clear the header and endpoint records',
  )
  check('fold: …and the extra-usage record with them', claudeLimits.getEndpointExtraUsage() === null, 'resetLimitsForCredentialSwitch in src/models/roads/anthropic/anthropicLimits.ts must also clear the extra-usage record')

  claudeLimits.foldUtilizationFromEndpoint({ ...recorded.body, five_hour: { utilization: 44, resets_at: resetIso } } as never)
  claudeLimits.extractQuotaStatusFromHeaders(new Headers({}))
  const afterGate = quota.quotaWindows()
  check(
    'fold: a closed subscriber gate empties the endpoint record with the header record (C8)',
    afterGate.fiveHour.state === 'unavailable',
    'extractQuotaStatusFromHeaders in src/models/roads/anthropic/anthropicLimits.ts must clear the endpoint record when the subscriber gate closes',
  )
  check('fold: …and the extra-usage record with them (C8)', claudeLimits.getEndpointExtraUsage() === null, 'extractQuotaStatusFromHeaders in src/models/roads/anthropic/anthropicLimits.ts must also clear the extra-usage record when the gate closes')
}

section('§4 unrecognised session model: before any sign-in reads Usage / not signed in; once signed in keeps Unrecognised model usage')
{
  const beforeSignIn = providerUsage.activeSourceUsage({ model: 'choose-a-model' })
  check(
    'unrecognised before any sign-in: label is Usage and whyNot is not signed in — /logins signs in',
    beforeSignIn.provider === 'unrecognised' &&
      beforeSignIn.sourceKind === 'none' &&
      beforeSignIn.label === 'Usage' &&
      beforeSignIn.whyNot === 'not signed in — /logins signs in',
    `${JSON.stringify({ label: beforeSignIn.label, whyNot: beforeSignIn.whyNot })}; fix deriveUsageForProvider in src/models/roads/providerUsage.ts`,
  )

  process.env.ANTHROPIC_API_KEY = 'sk-ant-fixture000'
  noteCredentialChange()
  discovery.__resetProviderDiscoveryForTest()
  try {
    const afterSignIn = providerUsage.activeSourceUsage({ model: 'no-such-vendor-model' })
    check(
      'unrecognised with one account signed in: keeps Unrecognised model usage and its existing whyNot',
      afterSignIn.provider === 'unrecognised' &&
        afterSignIn.sourceKind === 'none' &&
        afterSignIn.label === 'Unrecognised model usage' &&
        afterSignIn.whyNot === 'no provider family declares the session model — /model picks a listed row',
      `${JSON.stringify({ label: afterSignIn.label, whyNot: afterSignIn.whyNot })}; fix deriveUsageForProvider in src/models/roads/providerUsage.ts`,
    )
  } finally {
    delete process.env.ANTHROPIC_API_KEY
    noteCredentialChange()
    discovery.__resetProviderDiscoveryForTest()
  }
}



for (const [key, value] of Object.entries(savedEnv)) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

console.log('')
if (failures > 0) {
  console.log(`❌ prove-usage-truth-surfaces: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ prove-usage-truth-surfaces: every surface derives the one answer')
