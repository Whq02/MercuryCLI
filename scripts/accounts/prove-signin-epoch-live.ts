#!/usr/bin/env bun
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'signin-epoch-home-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.NODE_ENV = 'test'
process.env.MERCURY_CREDENTIAL_STORE = 'file'
delete process.env.OPENAI_API_KEY
delete process.env.ANTHROPIC_API_KEY

const ROOT = join(import.meta.dir, '..', '..')
process.chdir(ROOT)

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}${!ok ? ` — change ${WHERE[current.slice(0, 2)] ?? 'the code this section exercises'} so this holds` : ''}`)
  if (!ok) failures++
}
let current = ''
const WHERE: Record<string, string> = {
  E1: 'noteCredentialChange, recordSignIn and subscribeSignInEpoch in src/models/sign-in/account-ledger/signInLedger.ts',
  E2: 'executeSlotRemoval and signOutEveryEngineCredential in src/models/roads/account-slots/removal.ts (and the limit-state files under src/models/roads/*/)',
  E3: 'forgetOpenaiLimitSource in src/models/roads/openai/openaiLimitState.ts or disconnectOpenaiSubscription in src/models/roads/openai/openaiAccounts.ts',
  E4: 'dropCredentialMemos in src/models/sign-in/lifecycle/oauthLifecycle.ts or getApiKeyFromConfigOrMacOSKeychain in src/models/sign-in/credentials/auth.ts',
}
const section = (t: string): void => { current = t; console.log('\n' + '─'.repeat(72) + '\n' + t) }

const ledger = await import('../../src/models/sign-in/account-ledger/signInLedger.ts')
const slots = await import('../../src/models/roads/accountSlots.ts')
const openaiLimits = await import('../../src/models/roads/openai/openaiLimitState.ts')
const openrouterLimits = await import('../../src/models/roads/openrouter/openrouterUsageState.ts')
const geminiLimits = await import('../../src/models/roads/gemini/geminiUsageState.ts')
const hfLimits = await import('../../src/models/roads/huggingface/huggingfaceUsageState.ts')
const accounts = await import('../../src/models/roads/openai/openaiAccounts.ts')
const cap = await import('../../src/models/roads/capFailover.ts')
const auth = { ...(await import('../../src/models/sign-in/credentials/auth.ts')), ...(await import('../../src/models/sign-in/lifecycle/oauthLifecycle.ts')) }

section('E1 the epoch moves on sign-ins AND removals, and subscribers hear it')
{
  const before = ledger.signInLedgerEpoch()
  let heard = 0
  const unsubscribe = ledger.subscribeSignInEpoch(() => {
    heard += 1
  })
  const landed = ledger.recordSignIn('openai', 'subscription', { home: HOME })
  check('a landed record bumps the epoch at once, and the subscriber has not yet woken', landed && ledger.signInLedgerEpoch() === before + 1 && heard === 0)
  await Promise.resolve()
  check('…the subscriber wakes one microtask later', heard === 1)
  ledger.noteCredentialChange()
  await Promise.resolve()
  check('a removal bumps the SAME epoch and wakes the subscriber', ledger.signInLedgerEpoch() === before + 2 && heard === 2)
  const throwing = ledger.subscribeSignInEpoch(() => {
    throw new Error('a subscriber down')
  })
  ledger.noteCredentialChange()
  await Promise.resolve()
  check('a throwing subscriber never fails the move, and the others still hear it', ledger.signInLedgerEpoch() === before + 3 && heard === 3)
  ledger.noteCredentialChange()
  ledger.noteCredentialChange()
  await Promise.resolve()
  check('a burst of moves is one wake (the number counts every move)', ledger.signInLedgerEpoch() === before + 5 && heard === 4)
  throwing()
  unsubscribe()
  ledger.noteCredentialChange()
  await Promise.resolve()
  check('an unsubscribed listener hears nothing more', heard === 4 && ledger.signInLedgerEpoch() === before + 6)
  check('the ledger keeps its records across a removal (a sign-out is not a sign-in)', ledger.readSignInRecord('openai', { home: HOME })?.kind === 'subscription')
}

section('E2 the per-slot removal owner: the move is announced, the observations leave with the credential')
{
  const now = Date.now()
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'chatgpt-subscription')
  openaiLimits.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '88', 'x-codex-primary-window-minutes': '10080' }))
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'api-key')
  const epochBefore = ledger.signInLedgerEpoch()
  let woke = 0
  const off = ledger.subscribeSignInEpoch(() => {
    woke += 1
  })
  const subscriptionSlot = {
    family: 'openai',
    id: 'openai:subscription',
    name: 'chatgpt',
    kind: 'subscription',
    kindLabel: 'prolite subscription',
    identity: 'gpt-operator@example.com',
    active: true,
    envPinned: false,
    signedIn: true,
    removal: { route: 'openai-subscription' },
  }
  const out = slots.executeSlotRemoval(subscriptionSlot as never, { disconnectOpenaiSubscription: () => ledger.noteCredentialChange(), openaiApiKeyAfter: () => undefined })
  check('the removal mutated through its owner', out.mutated === true)
  check('…and the move was announced ONCE (the owner raised the epoch; the orchestrator did not raise it again)', ledger.signInLedgerEpoch() === epochBefore + 1 && woke === 0)
  await Promise.resolve()
  check('…and the subscriber woke after the teardown', woke === 1)
  check("…and the subscription source's observations left with it — the wall AND the bands", openaiLimits.openaiObservedWall('chatgpt-subscription') === null && Object.keys(openaiLimits.openaiObservedUsage()).length === 0)
  check("…while the OTHER source's wall stands (a separate pool)", openaiLimits.openaiObservedWall('api-key') !== null)
  const keySlot = { ...subscriptionSlot, id: 'openai:stored-key', name: 'api-key', kind: 'api-key', kindLabel: 'API key', removal: { route: 'openai-stored-key' } }
  slots.executeSlotRemoval(keySlot as never, { clearStoredOpenaiKey: () => {} })
  check("the key slot's removal forgets the key source's wall", openaiLimits.openaiObservedWall('api-key') === null)
  const guidance = { ...subscriptionSlot, envPinned: true, removal: { route: 'env', envVar: 'OPENAI_API_KEY' } }
  const woken = woke
  const refused = slots.executeSlotRemoval(guidance as never)
  await Promise.resolve()
  check('a refused removal (an env pin) announces nothing', refused.mutated === false && woke === woken)
  const { switchDefaultProvider } = await import('../../src/models/facts/defaultProviderRung.ts')
  const restoreSwitch = ledger.signInRecordRestorer('openai')
  switchDefaultProvider('openai')
  await Promise.resolve()
  const wokenAfterSwitch = woke
  const epochAfterSwitch = ledger.signInLedgerEpoch()
  const pinnedAfterSwitch = slots.executeSlotRemoval(guidance as never)
  await Promise.resolve()
  check('…and after a /defaultprovider openai too: no variable other tools read holds an OpenAI key, so nothing is withdrawn and nothing is announced, as in 1.1.2', pinnedAfterSwitch.mutated === false && woke === wokenAfterSwitch && ledger.signInLedgerEpoch() === epochAfterSwitch, `the epoch moved ${ledger.signInLedgerEpoch() - epochAfterSwitch} and the subscriber woke ${woke - wokenAfterSwitch} times; recordSignOut in src/models/sign-in/account-ledger/signInLedger.ts withdraws only a family whose key can sit in a variable other tools read`)
  restoreSwitch()
  cap.noteCapHandoff('gpt-5.6-sol', 'openai')
  slots.executeSlotRemoval(subscriptionSlot as never, { disconnectOpenaiSubscription: () => {}, openaiApiKeyAfter: () => undefined })
  check('a removal of the HOME family clears the failover handoff note', cap.capHandoffState() === null)
  cap.noteCapHandoff('claude-fable-5', 'anthropic')
  slots.executeSlotRemoval(subscriptionSlot as never, { disconnectOpenaiSubscription: () => {}, openaiApiKeyAfter: () => undefined })
  check("a removal of ANOTHER family leaves the note standing", cap.capHandoffState()?.homeFamily === 'anthropic')
  cap.noteCapReturn()
  off()

  openrouterLimits.recordOpenrouterRateHeaders(new Headers({ 'retry-after': '120' }))
  geminiLimits.recordGeminiUsageLimit(now + 60_000)
  hfLimits.recordHuggingfaceRateHeaders(new Headers({ 'retry-after': '90' }), 429)
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'chatgpt-subscription')
  slots.signOutEveryEngineCredential({
    disconnectOpenaiSubscription: () => {},
    clearStoredOpenaiKey: () => {},
    clearStoredZaiKey: () => {},
    disconnectOpenrouterOauthKey: () => {},
    clearStoredOpenrouterKey: () => {},
    disconnectGeminiOauth: () => {},
    clearStoredGeminiKey: () => {},
    clearStoredMoonshotKey: () => {},
    disconnectMoonshotOauth: () => {},
    clearStoredDeepseekKey: () => {},
    clearStoredCompatKey: () => {},
    disconnectHuggingfaceOauth: () => {},
    clearStoredHuggingfaceKey: () => {},
    clearStoredLocalKey: () => {},
  })
  check('/logout\'s engine half forgets every family\'s observed wall', openaiLimits.openaiObservedWall('chatgpt-subscription') === null && openrouterLimits.openrouterObservedWall() === null && geminiLimits.geminiObservedWall() === null && hfLimits.huggingfaceObservedWall() === null)
}

section('E3 a fresh ChatGPT sign-in and a disconnect both forget the subscription source')
{
  const now = Date.now()
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'chatgpt-subscription')
  openaiLimits.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '95' }))
  openaiLimits.forgetOpenaiLimitSource('chatgpt-subscription')
  check('forgetOpenaiLimitSource clears the wall and the bands for the subscription', openaiLimits.openaiObservedWall('chatgpt-subscription') === null && openaiLimits.openaiObservedUsage().primary === undefined)
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'api-key')
  openaiLimits.recordOpenaiRateHeaders(new Headers({ 'x-codex-primary-used-percent': '95' }))
  openaiLimits.forgetOpenaiLimitSource('api-key')
  check('…the key source forgets its wall and keeps the subscription\'s bands (they are the sign-in\'s)', openaiLimits.openaiObservedWall('api-key') === null && openaiLimits.openaiObservedUsage().primary?.usedPct === 95)
  openaiLimits.__resetOpenaiLimitStateForTest()
  openaiLimits.recordOpenaiUsageLimit(now + 3_600_000, 'chatgpt-subscription')
  accounts.disconnectOpenaiSubscription()
  check('the disconnect owner forgets the subscription source', openaiLimits.openaiObservedWall('chatgpt-subscription') === null)
}

section('E4 the readers re-derive on the epoch; the warm claim reads the disk')
{
  const { saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
  const beforeKey = auth.getApiKeyFromConfigOrMacOSKeychain()
  saveGlobalConfig(current => ({ ...current, primaryApiKey: 'fixture-managed-key-000000000000' }))
  auth.dropCredentialMemos()
  const afterKey = auth.getApiKeyFromConfigOrMacOSKeychain()
  check('dropCredentialMemos: the managed-key memo re-reads the disk (null before the landing, the key after the drop)', beforeKey === null && afterKey === 'fixture-managed-key-000000000000', `${String(beforeKey)} → ${String(afterKey)}`)
  saveGlobalConfig(current => ({ ...current, primaryApiKey: undefined }))
  auth.dropCredentialMemos()
  check('…and the removal the same way', auth.getApiKeyFromConfigOrMacOSKeychain() === null)
}

console.log('\n' + '═'.repeat(60))
if (failures === 0) console.log('SIGN-IN EPOCH LIVE: ALL GREEN')
else console.log(`❌ ${failures} EPOCH LAW(S) BROKEN`)
console.log('═'.repeat(60))
process.exit(failures === 0 ? 0 : 1)
