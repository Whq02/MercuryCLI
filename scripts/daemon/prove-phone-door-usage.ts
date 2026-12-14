#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileProtection, ownerOnlyFile, readWriteFile } from '../lib/ownerOnly.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'
import type { Chat, Crewmate, Directory, Login } from '../../src/daemon/phone-door/wire/directory.ts'

const HINT =
  'what a phone is told of usage and of a chat’s crew: a crewmate’s published row is written by src/engine/connector/workRoster.ts from the ledger of src/engine/tasks/local-agent/crewmateTask.ts, and each reply is stamped with the credential it was sent on by src/models/usage/spendCredential.ts; a profile’s logins are made by src/daemon/phone-door/logins.ts, the id of an account by src/daemon/phone-door/accounts.ts under a secret kept in that profile’s own daemon folder, and its billing by src/daemon/phone-door/usage.ts from the terminal’s own view of the source'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-usage-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { projectWorkRoster } = await import('../../src/engine/connector/workRoster.ts')
const { contextFillView } = await import('../../src/engine/context-window/contextFill.ts')
const { createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createProgressTracker, getProgressUpdate, updateProgressFromMessage } = await import('../../src/engine/tasks/local-agent/crewmateTask.ts')
const { loginsNow, readingsOfThisHome } = await import('../../src/daemon/phone-door/usage.ts')
const { anthropicUsageOwner } = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
const { concourseWorkersPath } = await import('../../src/daemon/concourse-workers/store.ts')
const { daemonDir } = await import('../../src/daemon/control/controlSocket.ts')
const { doorDirectory } = await import('../../src/daemon/phone-door/directory.ts')
const { familyDoorLock, familyRevs } = await import('../../src/daemon/phone-door/record.ts')
const { loginsOf } = await import('../../src/daemon/phone-door/logins.ts')
const { directory: readDirectory } = await import('../../src/daemon/phone-door/wire/directory.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}

const MODEL = 'claude-sonnet-5-5'
const KEY = 'key:0123456789ab'
const LOGINS = resolve(import.meta.dir, '../../src/daemon/phone-door/logins.ts')
const OFFERED = `;(globalThis).MACRO = { VERSION: '1.0.0' }
const { loginsOf } = await import(process.argv[1])
console.log(JSON.stringify(loginsOf({ own: true, daemonDir: process.argv[2] })))`

const ACCOUNTED = `;(globalThis).MACRO = { VERSION: '1.0.0' }
const { addToTotalSessionCost, restoreCostStateForSession } = await import(process.argv[1])
const { sessionModelSpendRows } = await import(process.argv[2])
const { enableConfigs } = await import(process.argv[3])
enableConfigs()
const { model, usage, before } = JSON.parse(process.argv[4])
const earlier = { ...usage, request_started_at_ms: before }
const book = reading => {
  addToTotalSessionCost(0.01, reading, model)
  return { modelSpend: sessionModelSpendRows() }
}
const late = book(earlier)
book(usage)
const live = book(earlier)
const restore = async (id, path) => {
  if (!await restoreCostStateForSession(id, path)) throw new Error('the recorded reply was not restored')
  return { modelSpend: sessionModelSpendRows() }
}
const resumed = await restore('resumed', process.argv[5])
const old = await restore('old', process.argv[6])
console.log(JSON.stringify({ live, late, resumed, old }))`

const KEPT = `;(globalThis).MACRO = { VERSION: '1.0.0' }
const { keepLoginsOfThisHome } = await import(process.argv[1])
keepLoginsOfThisHome(process.argv[2])
console.log('null')`

const NAMED = `;(globalThis).MACRO = { VERSION: '1.0.0' }
const { anthropicUsageOwner } = await import(process.argv[1])
const { usageObservationAccount } = await import(process.argv[2])
const { usageObservationAccountOf } = await import(process.argv[3])
const kept = family => { try { return usageObservationAccountOf(family, usageObservationAccount(family, 'api-key')) } catch { return null } }
console.log(JSON.stringify({ owner: typeof anthropicUsageOwner === 'function' ? anthropicUsageOwner() : null, zai: kept('zai') }))`
const SOURCES = ['models/roads/anthropic/anthropicLimits.ts', 'models/roads/providerUsage.ts', 'models/usage/usageHistory.ts'].map(path => resolve(import.meta.dir, '../../src', path))

const daemonDirOf = (home: string): string => join(home, 'daemon')
const inHome = <T>(home: string, keys: Record<string, string>, script: string, args: readonly string[]): T => {
  mkdirSync(daemonDirOf(home), { recursive: true })
  const ran = spawnSync(process.execPath, ['-e', script, ...args], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, MERCURY_CONFIG_DIR: home, MERCURY_CREDENTIAL_STORE: 'file', MERCURY_LOCAL_PROBE_TARGETS: 'none', ...keys },
    encoding: 'utf8',
    timeout: 120_000,
  })
  if (ran.status !== 0) throw new Error(`the child in ${home} failed: ${ran.stderr.slice(-800)}`)
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? 'null') as T
}
const offeredBy = (home: string, keys: Record<string, string>): Login[] => inHome<Login[]>(home, keys, OFFERED, [LOGINS, daemonDirOf(home)])
const keptBy = (home: string, keys: Record<string, string>): void => void inHome<null>(home, keys, KEPT, [LOGINS, daemonDirOf(home)])
const namedIn = (home: string, keys: Record<string, string>): { owner: string | null; zai: string | null } => inHome(home, keys, NAMED, SOURCES)
const signedInAs = (home: string, email: string, uuid: string): void => {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'proof-subscriber-not-a-real-token', refreshToken: null, expiresAt: Date.now() + 3_600_000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', tokenAccount: { uuid, emailAddress: email } } }))
}
const factsSaid = (home: string, session: string, usage: Record<string, unknown>): void => {
  const dir = join(daemonDirOf(home), 'session-facts')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${session}.json`), JSON.stringify({ schema: 1, sessionId: session, atMs: Date.now(), model: { effective: 'claude-opus-5-5', setting: null }, usage, queue: [], pendingModel: null, busy: false }))
}
const meterOf = (login: Login | undefined, key: string) => login?.meters?.find(meter => meter.key === key)
const directorySaid = async (home: string, logins: readonly Login[]): Promise<Directory | undefined> => {
  let said: Directory | undefined
  const held = await familyDoorLock(join(home, 'door'))
  if (held === null) throw new Error('the family’s lock was not taken')
  const directory = doorDirectory({
    profiles: () => [{ id: 1, name: 'Proof', home, daemonDir: daemonDirOf(home), own: true, rpc: undefined as never }],
    folder: join(home, 'door'),
    revs: familyRevs(held),
    logins: () => logins,
    tell: frame => {
      if (frame.kind === 'directory') said = frame.directory
    },
    onLook: () => undefined,
  })
  directory.start()
  await held.release()
  directory.look()
  for (const until = Date.now() + 10_000; said === undefined && Date.now() < until; ) await new Promise(resolve => setTimeout(resolve, 10))
  directory.stop()
  return said
}
const everyFileUnder = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? everyFileUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
const fingerprintOf = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 12)

try {
  console.log('§1 what a crewmate’s published row says of the credential that served it and of its window')
  const reply = (id: string, context: number, sentOn?: string) => {
    const made = createAssistantMessage({ content: 'ok' })
    return { ...made, ...(sentOn === undefined ? {} : { sentOn }), message: { ...made.message, id, model: MODEL, usage: { ...made.message.usage, input_tokens: context, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } } as typeof made
  }
  const rowAfter = (...replies: ReturnType<typeof reply>[]) => {
    const tracker = createProgressTracker()
    for (const each of replies) updateProgressFromMessage(tracker, each)
    const task = { id: 'crew-1', type: 'local_agent', status: 'running', startTime: 1, description: 'sorts the photos', agentId: 'agent-1', agentType: 'general', prompt: '', isBackgrounded: true, progress: getProgressUpdate(tracker) }
    return projectWorkRoster({ [task.id]: task } as never)[0]
  }
  const onAKey = rowAfter(reply('msg_1', 4000, KEY))
  const thenTheSignIn = rowAfter(reply('msg_1', 4000, KEY), reply('msg_2', 9000, 'sign-in'))
  const unstamped = rowAfter(reply('msg_1', 4000))
  const mainWindow = contextFillView([], MODEL).window
  check(
    'the row names the credential its last reply was sent on, a key by its fingerprint and a sign-in as a sign-in, and carries the window of the model that served it, the same window the main chat reads for that model; a reply that carries no stamp leaves the row without one',
    onAKey?.sentOn === KEY && thenTheSignIn?.sentOn === 'sign-in' && unstamped !== undefined && !('sentOn' in unstamped) && mainWindow > 0 && onAKey.contextWindow === mainWindow && thenTheSignIn.contextTokens === 9020 && thenTheSignIn.contextWindow === mainWindow,
    JSON.stringify({ onAKey, thenTheSignIn, unstamped, mainWindow }),
  )
  const { crewmateFactsOf, crewTokensSummary } = await import('../../src/engine/connector/crewFacts.ts')
  const missing = reply('missing', 400, KEY)
  missing.message.usage.cache_read_input_tokens = null
  const unstated = rowAfter(missing)!
  const charged = reply('priced', 0, KEY)
  charged.message.usage = { ...charged.message.usage, output_tokens: 0, stated_cost_usd: 0.12 }
  const priceOnly = rowAfter(charged)!
  check('missing cache or token counters stay unknown even when the model reports its charge',
    unstated.cacheReadTokens === undefined && priceOnly.costUSD === 0.12 && priceOnly.totalTokens === undefined && priceOnly.contextTokens === undefined && crewTokensSummary(crewmateFactsOf(priceOnly, null)!) === 'usage not reported',
    JSON.stringify({ unstated, priceOnly }))
  const last = reply('last', 300, KEY)
  last.message.usage = { ...last.message.usage, output_tokens: 60, cache_read_input_tokens: 100, cache_creation_input_tokens: 40 }
  const opening = reply('first', 400, KEY)
  opening.message.usage = { ...opening.message.usage, output_tokens: 40, cache_read_input_tokens: 200, cache_creation_input_tokens: 80 }
  const meter = rowAfter(opening, opening, last)!
  check('a crew row shows the last context with cache writes, and cumulative input, output and reads, once per response',
    crewTokensSummary(crewmateFactsOf(meter, null)!) === '500 context · 700 in · 100 out · 300 cached' && meter.totalTokens === 800,
    JSON.stringify(meter))

  console.log('§2 the id of an account, and how it is billed')
  const FIRST_KEY = 'proof-key-of-the-first-account'
  const SECOND_KEY = 'proof-key-of-the-account-that-replaced-it'
  const one = join(scratch, 'one')
  const other = join(scratch, 'other')
  const loginOf = (logins: readonly Login[]): Login | undefined => logins.find(login => login.id === 'anthropic')
  const first = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const again = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const replaced = loginOf(offeredBy(one, { ANTHROPIC_API_KEY: SECOND_KEY }))
  const elsewhere = loginOf(offeredBy(other, { ANTHROPIC_API_KEY: FIRST_KEY }))
  const secretPath = join(daemonDirOf(one), 'phone-account.key')
  const secret = existsSync(secretPath) ? readFileSync(secretPath, 'utf8').trim() : ''
  const protection = fileProtection(daemonDirOf(one))
  const rights = protection === 'no-acls' ? 'readable and writable on a volume that reports no persistent ACLs' : 'readable by its owner alone'
  const rightsHold = secret !== '' && (protection === 'no-acls' ? readWriteFile(secretPath) : ownerOnlyFile(secretPath))
  const holdingTheSecret = secret === '' ? [] : everyFileUnder(one).filter(path => path !== secretPath && readFileSync(path).includes(secret))
  const said = JSON.stringify([first, again, replaced, elsewhere])
  check(
    `a login held by a key carries an id that stays while the key stays, is another once another key replaces it, and is another again for the same key in another profile; the id is 20 hex made under a secret that only that profile’s own daemon folder holds, ${rights}, and neither the key nor its fingerprint is in what the phone is told; a key is said to be metered, and no account label is given for it`,
    first?.account_id !== undefined && /^[0-9a-f]{20}$/.test(first.account_id) && again?.account_id === first.account_id && replaced?.account_id !== undefined && replaced.account_id !== first.account_id && elsewhere?.account_id !== undefined && elsewhere.account_id !== first.account_id &&
      /^[0-9a-f]{64}$/.test(secret) && rightsHold && holdingTheSecret.length === 0 && ![FIRST_KEY, SECOND_KEY, fingerprintOf(FIRST_KEY), fingerprintOf(SECOND_KEY), secret].some(held => said.includes(held)) &&
      first.billing === 'metered' && first.by === 'api_key' && first.account === undefined && first.local === undefined,
    JSON.stringify({ first, again, replaced, elsewhere, protection, rightsHold, holdingTheSecret }),
  )

  console.log('§3 the usage a login carries, read from what its own home holds')
  const NOW = Date.now()
  const at = NOW - 20_000
  const window = (utilization: number, resetsInS: number) => ({ utilization, resetsAt: Math.floor(NOW / 1000) + resetsInS, observedAtMs: at, source: 'headers' })
  const subscriber = join(scratch, 'subscriber')
  signedInAs(subscriber, 'one@example.test', '11111111-1111-4111-8111-111111111111')
  const ownerOne = namedIn(subscriber, {}).owner
  factsSaid(subscriber, 'aaaaaaaa-0000-4000-8000-000000000001', { anthropicObserved: { owner: ownerOne, fiveHour: window(0.125, 9000), sevenDay: window(0.5, 400_000), sevenDayOpus: window(0.75, 400_000), sevenDaySonnet: window(0.25, 400_000) } })
  factsSaid(subscriber, 'aaaaaaaa-0000-4000-8000-000000000002', { anthropicObserved: { owner: 'another-account', fiveHour: { ...window(0.99, 9000), observedAtMs: NOW - 1000 } } })
  const subscribed = loginOf(offeredBy(subscriber, {}))
  const pools = ['pool:seven_day_opus', 'pool:seven_day_sonnet'].map(key => meterOf(subscribed, key))
  check(
    'a sign-in to a plan carries its two windows and each model pool as its own meter, with what is used, the reset, when it was read and until when the reading is fresh, taken from the session’s own published facts; one login carries the pool of Opus and the pool of Sonnet side by side; a reading published under another account’s name is not taken, however new',
    subscribed?.by === 'oauth' && subscribed.billing === 'plan' && subscribed.account === 'one@example.test' && subscribed.account_id !== undefined &&
      JSON.stringify(subscribed.meters?.map(meter => [meter.key, meter.label, meter.value])) === JSON.stringify([['window:5h', '5 hours', { kind: 'percent', used_pct: 12.5 }], ['window:7d', 'Weekly', { kind: 'percent', used_pct: 50 }], ['pool:seven_day_opus', 'Opus weekly', { kind: 'percent', used_pct: 75 }], ['pool:seven_day_sonnet', 'Sonnet weekly', { kind: 'percent', used_pct: 25 }]]) &&
      (subscribed.meters ?? []).every(meter => meter.as_of === new Date(at).toISOString() && meter.fresh_until === new Date(at + 120_000).toISOString() && meter.resets !== undefined && meter.stale === undefined) && pools.every(pool => pool !== undefined) && subscribed.limited_until === undefined,
    JSON.stringify({ ownerOne, subscribed }),
  )
  signedInAs(subscriber, 'two@example.test', '22222222-2222-4222-8222-222222222222')
  const replacedBy = loginOf(offeredBy(subscriber, {}))
  writeFileSync(join(subscriber, 'settings.json'), JSON.stringify({ view: { accountIdentity: false } }))
  const unnamed = loginOf(offeredBy(subscriber, {}))
  check(
    'once another account is signed in where that one was, the login has another id and carries none of the usage read under the account before; and where the terminal is set to show no account identity, the login carries no account label',
    replacedBy?.account_id !== undefined && replacedBy.account_id !== subscribed?.account_id && replacedBy.account === 'two@example.test' && replacedBy.meters === undefined && replacedBy.billing === 'plan' && unnamed !== undefined && unnamed.account === undefined && unnamed.account_id === replacedBy.account_id,
    JSON.stringify({ replacedBy, unnamed }),
  )

  const planByKey = join(scratch, 'plan-by-key')
  const CODING = { ZAI_API_KEY: 'proof-key-of-a-coding-plan', ZAI_KEY_PLAN: 'coding' }
  const keptAs = namedIn(planByKey, CODING).zai
  const observation = (account: string | null, usedPct: number) => ({ hour: new Date(Math.floor(at / 3_600_000) * 3_600_000).toISOString(), provider: 'zai', account, window: '5h', observedAtMs: at, usedPct, resetsAtMs: NOW + 9_000_000, source: 'endpoint', state: 'live' })
  writeFileSync(join(planByKey, 'usage-history.json'), JSON.stringify({ revision: 1, files: {}, observations: [observation(keptAs, 40), { ...observation('0000000000000000', 90), window: 'wk' }] }))
  const coding = offeredBy(planByKey, CODING).find(login => login.id === 'zai')
  const otherKey = offeredBy(planByKey, { ...CODING, ZAI_API_KEY: 'proof-key-of-another-coding-plan' }).find(login => login.id === 'zai')
  check(
    'a plan held through an API key is said to be a plan by a key, and carries the window the terminal last read for that key, from the home’s own record of readings; a reading kept under another account is not taken, and the same home under another key carries none of it',
    keptAs !== null && coding?.by === 'api_key' && coding.billing === 'plan' && JSON.stringify(coding.meters) === JSON.stringify([{ key: 'window:5h', label: '5 hours', value: { kind: 'percent', used_pct: 40 }, resets: new Date(NOW + 9_000_000).toISOString(), fresh_until: new Date(at + 120_000).toISOString(), as_of: new Date(at).toISOString() }]) &&
      otherKey?.billing === 'plan' && otherKey.meters === undefined && otherKey.account_id !== coding.account_id,
    JSON.stringify({ keptAs, coding, otherKey }),
  )

  const byCredits = join(scratch, 'by-credits')
  mkdirSync(byCredits, { recursive: true })
  writeFileSync(join(byCredits, '.nous-auth.json'), JSON.stringify({ version: 1, tokens: { accessToken: 'proof-not-a-real-token', refreshToken: 'proof-not-a-real-refresh-token' } }))
  const byCreditsLogin = offeredBy(byCredits, {}).find(login => login.id === 'nous')
  check(
    'a sign-in that spends credits is said to be a sign-in and is not said to be a plan: how one signed in does not decide how one is billed, and where the terminal’s view of the source states neither a plan nor API billing, the login states no billing',
    byCreditsLogin?.by === 'oauth' && byCreditsLogin.billing === undefined && byCreditsLogin.meters === undefined,
    JSON.stringify({ byCreditsLogin }),
  )

  const sentAt = (now: number): Login | undefined => (subscribed === undefined || typeof loginsNow !== 'function' ? undefined : loginsNow([subscribed], now)[0])
  const fresh = sentAt(at + 60_000)
  const later = sentAt(at + 121_000)
  const afterTheReset = sentAt(NOW + 9_001_000)
  check(
    'when the door sends a login, a reading still fresh fills the two windows of the earlier shape; one past its freshness is marked stale and leaves those windows; and one whose reset has passed says nothing is known of it, never the percent it had',
    JSON.stringify(fresh?.windows.map(each => [each.minutes, each.used_pct])) === JSON.stringify([[300, 12.5], [10_080, 50]]) && (fresh?.meters ?? []).every(meter => meter.stale === undefined) &&
      (later?.meters ?? []).length === 4 && (later?.meters ?? []).every(meter => meter.stale === true && meter.value.kind === 'percent') && later?.windows.length === 0 &&
      meterOf(afterTheReset, 'window:5h')?.value.kind === 'unknown' && meterOf(afterTheReset, 'window:5h')?.resets === undefined && meterOf(afterTheReset, 'pool:seven_day_opus')?.value.kind === 'percent',
    JSON.stringify({ fresh, later, afterTheReset }),
  )

  const CHATGPT = 'account-of-chatgpt'
  const signedInAt = NOW - 3_600_000
  const keptIdsOf = { openai: { 'sign-in': { account_id: CHATGPT, since: signedInAt } } } as never
  const sessionSaid = (session: string, usage: Record<string, unknown>) => ({ schema: 1, sessionId: session, atMs: NOW, model: { effective: 'gpt-5.2', setting: null }, usage, queue: [], pendingModel: null, busy: false }) as never
  const sentOnChatgpt = (lastUsedAtMs: number) => ({ model: 'gpt-5.2', sentOn: 'sign-in', inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0, unpricedTurns: 0, lastUsedAtMs })
  const band = (usedPct: number, windowMinutes: number, observedAtMs: number) => ({ usedPct, windowMinutes, resetsAtMs: NOW + 9_000_000, observedAtMs, source: 'headers' })
  const chatgpt = readingsOfThisHome(
    { family: 'openai', by: 'oauth', source: null, accounts: keptIdsOf, account: CHATGPT as never, since: signedInAt },
    [
      sessionSaid('sent-under-this-sign-in', { modelSpend: [sentOnChatgpt(at)], openaiObserved: { primary: band(30, 300, at), secondary: band(70, 10_080, at), credits: { hasCredits: true, unlimited: false, balance: '1234.5', observedAtMs: at, source: 'headers' } }, openaiWindow: { source: 'chatgpt-subscription', resetsAtMs: NOW + 600_000, observedAtMs: at } }),
      sessionSaid('sent-under-the-sign-in-before', { modelSpend: [sentOnChatgpt(signedInAt - 1000)], openaiObserved: { primary: band(99, 300, NOW - 1000) }, openaiWindow: { source: 'chatgpt-subscription', resetsAtMs: NOW + 9_000_000, observedAtMs: NOW - 1000 } }),
    ],
    NOW,
  )
  const closed = (claim: string) => readingsOfThisHome({ family: 'anthropic', by: 'oauth', source: null, accounts: {}, account: undefined, since: undefined }, [sessionSaid('closed', { anthropicWindow: { status: 'rejected', observedAtMs: at, owner: anthropicUsageOwner(), resetsAtMs: NOW + 600_000, claim } })], NOW)
  check(
    'a ChatGPT sign-in carries its two bands and its credits as meters and the instant until which it is limited, from the facts of a session whose last send was under this sign-in; a session that last sent under the sign-in before gives nothing, however new its reading; and Claude is said to be limited until an instant when the window that closed is the whole login’s, and not when it is one model pool’s',
    JSON.stringify(chatgpt.meters.map(meter => [meter.key, meter.label, meter.value])) === JSON.stringify([['window:5h', '5 hours', { kind: 'percent', used_pct: 30 }], ['window:wk', 'Weekly', { kind: 'percent', used_pct: 70 }], ['credits', 'Credits', { kind: 'figure', display: '1,234.5' }]]) &&
      chatgpt.meters.every(meter => meter.as_of === new Date(at).toISOString() && meter.fresh_until === new Date(at + 300_000).toISOString()) && chatgpt.limited_until === new Date(NOW + 600_000).toISOString() &&
      closed('five_hour').limited_until === new Date(NOW + 600_000).toISOString() && closed('seven_day_opus').limited_until === undefined,
    JSON.stringify({ chatgpt, wholeLogin: closed('five_hour'), onePool: closed('seven_day_opus') }),
  )

  console.log('§4 the account that served a chat, and the meter that binds its model')
  const dir = daemonDir()
  const SENT_AT = NOW - 60_000
  const percent = (key: string, label: string, used: number) => ({ key, label, value: { kind: 'percent' as const, used_pct: used } })
  const claude = { id: 'anthropic', provider: 'Anthropic', by: 'oauth', account_id: 'account-of-the-sign-in', billing: 'plan', meters: [percent('window:5h', '5 hours', 10), percent('window:7d', 'Weekly', 60), percent('pool:seven_day_opus', 'Opus weekly', 80), percent('pool:seven_day_sonnet', 'Sonnet weekly', 90)], windows: [], models: [] } as unknown as Login
  const spent = (model: string, sentOn: string, lastUsedAtMs: number) => ({ model, sentOn, inputTokens: 10, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01, unpricedTurns: 0, lastUsedAtMs })
  signedInAs(scratch, 'sonnet@example.test', '33333333-3333-4333-8333-333333333333')
  const before = SENT_AT - 600_000
  const transcript = (sessionId: string, times: number[]): string => {
    const path = join(scratch, `${sessionId}.jsonl`)
    const rows = times.map((time, i) => ({ ...reply(`msg_${i}`, 10, 'sign-in'), sessionId, timestamp: new Date(time).toISOString() }))
    writeFileSync(path, encodeSeedTranscript(rows, sessionId))
    return path
  }
  const { live, late, resumed, old } = inHome<Record<'live' | 'late' | 'resumed' | 'old', Record<string, unknown>>>(scratch, {}, ACCOUNTED, [
    resolve(import.meta.dir, '../../src/models/usage/sessionCost.ts'),
    resolve(import.meta.dir, '../../src/engine/connector/modelSpendFacts.ts'),
    resolve(import.meta.dir, '../../src/platform/config/globalConfig.ts'),
    JSON.stringify({ ...reply('live-sonnet', 10).message, before }),
    transcript('resumed', [SENT_AT, before]),
    transcript('old', [before]),
  ])
  const sessions: Array<[string, string, Record<string, unknown>]> = [
    ['on-opus', 'claude-opus-5-5', { totalCostUSD: 0.75, modelSpend: [spent('claude-opus-5-5', 'sign-in', SENT_AT)] }],
    ['on-sonnet', MODEL, live],
    ['resumed', MODEL, resumed],
    ['settled-late', MODEL, late],
    ['resumed-before', MODEL, old],
    ['before-the-sign-in', 'claude-opus-5-5', { modelSpend: [spent('claude-opus-5-5', 'sign-in', SENT_AT - 600_000)] }],
    ['on-another-key', 'claude-opus-5-5', { totalCostUSD: 0.25, modelSpend: [spent('claude-opus-5-5', 'sign-in', SENT_AT - 5000), spent('claude-opus-5-5', 'key:0123456789ab', SENT_AT)] }],
    ['on-a-key-not-kept', 'claude-opus-5-5', { totalCostUSD: 0.5, modelSpend: [spent('claude-opus-5-5', 'key:ffffffffffff', SENT_AT)] }],
    ['never-sent', 'claude-opus-5-5', {}],
    ['with-a-crew', 'claude-opus-5-5', { modelSpend: [spent('claude-opus-5-5', 'sign-in', SENT_AT)] }],
  ]
  const mate = (id: string, over: Record<string, unknown>) => ({ id, kind: 'agent', name: id, status: 'running', startTime: SENT_AT, model: 'claude-sonnet-5-5', inputTokens: 4000, outputTokens: 20, totalTokens: 4020, contextTokens: 4020, contextWindow: 200_000, costUSD: 0.0082, ...over })
  const work = [
    { ...meter, name: 'meter', startTime: SENT_AT },
    mate('on-the-sign-in', { sentOn: 'sign-in' }),
    mate('on-the-key', { sentOn: 'key:0123456789ab' }),
    mate('on-the-key-unpriced', { sentOn: 'key:0123456789ab', unpricedTurns: 1 }),
    mate('began-before-the-sign-in', { sentOn: 'sign-in', startTime: SENT_AT - 600_000 }),
    { id: 'no-reply-yet', kind: 'agent', name: 'no-reply-yet', status: 'running', startTime: SENT_AT },
    { id: 'a-shell', kind: 'shell', name: 'a-shell', status: 'running', startTime: SENT_AT, command: 'true', outputFile: '' },
  ]
  mkdirSync(dir, { recursive: true })
  writeFileSync(concourseWorkersPath(dir), JSON.stringify({ version: 1, workers: Object.fromEntries(sessions.map(([session, model], at) => [`runner-${at}`, { schema: 1, runnerId: `runner-${at}`, sessionId: session, workspaceId: join(scratch, 'work'), title: session, modelKey: model, spawnedAt: at + 1, lastLiveAt: at + 1, pid: process.pid }])) }))
  for (const [session, model, usage] of sessions) {
    mkdirSync(join(dir, 'session-facts'), { recursive: true })
    writeFileSync(join(dir, 'session-facts', `${session}.json`), JSON.stringify({ schema: 1, sessionId: session, atMs: NOW, model: { effective: model, setting: null }, usage: { totalCostUSD: 0, hasUnknownModelCost: false, ...usage }, queue: [], pendingModel: null, busy: false, ...(session === 'with-a-crew' ? { work } : {}) }))
  }
  writeFileSync(join(dir, 'phone-accounts.json'), JSON.stringify({ anthropic: { 'sign-in': { account_id: 'account-of-the-sign-in', since: SENT_AT - 60_000 }, 'key:0123456789ab': { account_id: 'account-of-the-key' } } }))
  const told = await directorySaid(scratch, [claude])
  const chats = new Map((told?.profiles[0]?.folders ?? []).flatMap(folder => folder.chats).map((chat): [string, Chat] => [chat.title, chat]))
  const servedBy = (title: string): [string | undefined, string | undefined] => [chats.get(title)?.account_id, chats.get(title)?.binding]
  check(
    'live and resumed chats keep the latest send for the Sonnet pool even if an earlier reply comes last; a recorded start before the sign-in names no account even when settled or resumed later',
    ['on-sonnet', 'resumed'].every(title => chats.get(title)?.account_id === claude.account_id && chats.get(title)?.binding === 'pool:seven_day_sonnet') &&
      ['settled-late', 'resumed-before'].every(title => chats.has(title) && chats.get(title)?.account_id === undefined && chats.get(title)?.binding === undefined),
    JSON.stringify({ live: servedBy('on-sonnet'), resumed: servedBy('resumed'), late: servedBy('settled-late'), old: servedBy('resumed-before') }),
  )
  check(
    'a chat names the account its model’s family was last sent on, read from the session’s own spend by credential and the profile’s own kept ids, and the meter that binds its model on that login: under one login the chat on Opus is bound by the pool of Opus and the chat on Sonnet by the pool of Sonnet; a chat that last sent before the present sign-in was made, or on a key the profile does not keep, or that never sent, names no account; and a chat sent on another account of the profile names that account and no meter of this login',
    chats.size === sessions.length &&
      JSON.stringify(servedBy('on-opus')) === JSON.stringify(['account-of-the-sign-in', 'pool:seven_day_opus']) &&
      JSON.stringify(servedBy('on-another-key')) === JSON.stringify(['account-of-the-key', undefined]) &&
      ['before-the-sign-in', 'on-a-key-not-kept', 'never-sent'].every(title => chats.has(title) && chats.get(title)?.account_id === undefined && chats.get(title)?.binding === undefined),
    JSON.stringify({ chats: [...chats].map(([title, chat]) => [title, chat.model, chat.login, chat.account_id, chat.binding]) }),
  )

  console.log('§5 what a crewmate carries of its own')
  const claudeByKey = { id: 'anthropic', provider: 'Anthropic', by: 'api_key', account_id: 'account-of-the-key', billing: 'metered', windows: [], models: [] } as unknown as Login
  const crewUnder = async (logins: readonly Login[]): Promise<Map<string, Crewmate>> =>
    new Map(((await directorySaid(scratch, logins))?.profiles[0]?.folders ?? []).flatMap(folder => folder.chats).flatMap(chat => chat.crew).map((each): [string, Crewmate] => [each.name, each]))
  const underThePlan = await crewUnder([claude])
  const underTheKey = await crewUnder([claudeByKey])
  const own = (crew: Map<string, Crewmate>, name: string) => {
    const each = crew.get(name)
    return each === undefined ? null : [each.login, each.account_id, each.binding, each.context, each.spent_usd, each.tokens]
  }
  check(
    'a crewmate carries the family and the account its last reply was sent on, the meter that binds its own model there, its own context and its own tokens; its spend goes out only under a login that is metered and only when every turn was priced, never under a plan; one that began before the present sign-in was made names its family and no account; one that has had no reply carries none of it; and a shell is no crewmate',
    underThePlan.size === 6 && underTheKey.size === 6 &&
      JSON.stringify(own(underTheKey, 'meter')) === JSON.stringify(['anthropic', 'account-of-the-key', undefined, { used: 500, window: mainWindow }, meter.costUSD, 800]) &&
      JSON.stringify(own(underThePlan, 'on-the-sign-in')) === JSON.stringify(['anthropic', 'account-of-the-sign-in', 'pool:seven_day_sonnet', { used: 4020, window: 200_000 }, undefined, 4020]) &&
      JSON.stringify(own(underThePlan, 'on-the-key')) === JSON.stringify(['anthropic', 'account-of-the-key', undefined, { used: 4020, window: 200_000 }, undefined, 4020]) &&
      JSON.stringify(own(underTheKey, 'on-the-key')) === JSON.stringify(['anthropic', 'account-of-the-key', undefined, { used: 4020, window: 200_000 }, 0.0082, 4020]) &&
      JSON.stringify(own(underTheKey, 'on-the-key-unpriced')) === JSON.stringify(['anthropic', 'account-of-the-key', undefined, { used: 4020, window: 200_000 }, undefined, 4020]) &&
      JSON.stringify(own(underThePlan, 'began-before-the-sign-in')) === JSON.stringify(['anthropic', undefined, undefined, { used: 4020, window: 200_000 }, undefined, 4020]) &&
      JSON.stringify(own(underThePlan, 'no-reply-yet')) === JSON.stringify([undefined, undefined, undefined, undefined, undefined, undefined]),
    JSON.stringify({ underThePlan: [...underThePlan.values()], underTheKey: [...underTheKey.values()] }),
  )

  console.log('§6 a faulty reading is left out, and nothing else is lost with it')
  const whole = { id: 'whole', provider: 'Whole', by: 'api_key', account_id: 'kept-whole', billing: 'metered', meters: [percent('window:5h', '5 hours', 10)], windows: [], models: [] }
  const keptElsewhere = join(scratch, 'kept-elsewhere', 'daemon')
  mkdirSync(keptElsewhere, { recursive: true })
  writeFileSync(
    join(keptElsewhere, 'phone-logins.json'),
    JSON.stringify([
      { ...whole, id: 'named-twice', meters: [percent('window:5h', '5 hours', 10), percent('window:5h', '5 hours', 20)] },
      { ...whole, id: 'limited-until-nonsense', limited_until: 'next Tuesday' },
      { ...whole, id: 'by-nothing-known', by: 'magic' },
      whole,
    ]),
  )
  const readElsewhere = loginsOf({ own: false, daemonDir: keptElsewhere })
  const negative = { ...claude, meters: [{ key: 'window:5h', label: '5 hours', value: { kind: 'percent', used_pct: -1 } }] } as unknown as Login
  const sentWithAFault = await directorySaid(scratch, [negative])
  const sentLogin = sentWithAFault?.profiles[0]?.logins[0]
  check(
    'a profile’s kept logins are read one by one: a login whose meters name a key twice is read without its meters, one whose limit is no instant is read without that limit and with its meters, one that is no login at all is left out, and the others are whole; and a login the door is about to send with a percent below zero is sent without its meters, with every chat of the profile and a frame the app’s own decoder reads',
    JSON.stringify(readElsewhere.map(login => [login.id, login.meters?.length, login.limited_until, login.account_id])) === JSON.stringify([['named-twice', undefined, undefined, 'kept-whole'], ['limited-until-nonsense', 1, undefined, 'kept-whole'], ['whole', 1, undefined, 'kept-whole']]) &&
      sentLogin !== undefined && sentLogin.id === 'anthropic' && sentLogin.meters === undefined && sentLogin.account_id === 'account-of-the-sign-in' && (sentWithAFault?.profiles[0]?.folders ?? []).flatMap(folder => folder.chats).length === sessions.length && sentWithAFault !== undefined && readDirectory(sentWithAFault, 'sent').ok,
    JSON.stringify({ readElsewhere, sentLogin }),
  )

  console.log('§7 what a chat is said to have spent')
  const spentUnder = async (logins: readonly Login[]): Promise<Record<string, number | null | undefined>> =>
    Object.fromEntries(((await directorySaid(scratch, logins))?.profiles[0]?.folders ?? []).flatMap(folder => folder.chats).map(chat => [chat.title, chat.spent_usd]))
  const spentUnderThePlan = await spentUnder([claude])
  const spentUnderTheKey = await spentUnder([claudeByKey])
  check(
    'a chat’s spend is sent only where the login that served it is metered: the chat sent on the key carries its sum under the metered login; the chat on the plan carries none, though its session priced its tokens; and a chat whose account is not known carries none',
    spentUnderTheKey['on-another-key'] === 0.25 && spentUnderThePlan['on-another-key'] === null && spentUnderThePlan['on-opus'] === null && spentUnderTheKey['on-opus'] === null && spentUnderTheKey['on-a-key-not-kept'] === null && spentUnderThePlan['never-sent'] === null,
    JSON.stringify({ spentUnderThePlan, spentUnderTheKey }),
  )

  keptBy(planByKey, CODING)
  const keptPath = join(daemonDirOf(planByKey), 'phone-accounts.json')
  const keptIds = existsSync(keptPath) ? readFileSync(keptPath, 'utf8') : ''
  const keptLogins = JSON.parse(readFileSync(join(daemonDirOf(planByKey), 'phone-logins.json'), 'utf8')) as Login[]
  check(
    'a profile’s daemon keeps, in its own daemon folder beside its logins, which credential is which account id: a key by its fingerprint, with the id its login carries, and nothing of the key itself',
    coding?.account_id !== undefined && keptIds === `${JSON.stringify({ zai: { [`key:${fingerprintOf(CODING.ZAI_API_KEY)}`]: { account_id: coding.account_id } } })}\n` && keptLogins.find(login => login.id === 'zai')?.account_id === coding.account_id && !keptIds.includes(CODING.ZAI_API_KEY),
    JSON.stringify({ keptIds, coding }),
  )
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-usage: ALL LAWS HOLD' : `\nprove-phone-door-usage: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
