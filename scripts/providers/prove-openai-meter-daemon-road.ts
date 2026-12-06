#!/usr/bin/env bun
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  __resetOpenaiLimitStateForTest,
  adoptOpenaiObservedUsage,
  forgetOpenaiLimitSource,
  openaiObservedUsage,
  recordOpenaiRateHeaders,
} from '../../src/models/roads/openai/openaiLimitState.ts'
import { openaiObservedWindowViews } from '../../src/models/roads/providerUsage.ts'

let failures = 0
const meterHint = 'change adoptOpenaiObservedUsage, recordOpenaiRateHeaders or forgetOpenaiLimitSource in src/models/roads/openai/openaiLimitState.ts (the window views are openaiObservedWindowViews in src/models/roads/providerUsage.ts)'
const t = (name: string, ok: boolean, detail = '', hint = meterHint): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` — ${detail}` : ''}${!ok ? ` — ${hint}` : ''}`)
  if (!ok) failures = 1
}

{
  ;(globalThis as Record<string, unknown>).MACRO ??= { VERSION: '1.0.0' }
  const { publishSessionFacts } = await import('../../src/engine/connector/seatProjections.ts')
  const { DaemonSessionConnector } = await import('../../src/engine/connector/daemonConnector.ts')
  __resetOpenaiLimitStateForTest()
  const plane = mkdtempSync(join(tmpdir(), 'openai-meter-road-'))
  const planeBefore = process.env.MERCURY_DAEMON_DIR
  process.env.MERCURY_DAEMON_DIR = plane
  const now = Date.now()
  publishSessionFacts({ schema: 1, sessionId: 'meter-road', atMs: now, busy: false, pendingModel: null, model: { effective: 'gpt-5.2', setting: null }, usage: { openaiObserved: { primary: { usedPct: 23, windowMinutes: 10_080, resetsAtMs: now + 600_000_000, observedAtMs: now - 5_000 } } }, queue: [] } as never)
  const hosted = new DaemonSessionConnector({ sessionId: 'meter-road', runnerId: 'runner-1', title: 'meter road', projectLabel: 'proof', workspaceId: plane, home: plane } as never, { rpc: async () => ({ ok: true }), armTranscriptWatcher: () => {}, armTranscriptTimer: () => {} })
  await hosted.attach()
  hosted.detach()
  if (planeBefore === undefined) delete process.env.MERCURY_DAEMON_DIR
  else process.env.MERCURY_DAEMON_DIR = planeBefore
  rmSync(plane, { recursive: true, force: true })
  t(
    '§2 the facts read adopts the projection through the one fold',
    openaiObservedUsage().primary?.usedPct === 23,
    `a hosted connector attached over facts whose usage.openaiObserved states 23% leaves the record at ${JSON.stringify(openaiObservedUsage())}: its facts read hands usage.openaiObserved to adoptOpenaiObservedUsage`,
  )
  __resetOpenaiLimitStateForTest()
}

{
  __resetOpenaiLimitStateForTest()
  const now = Date.now()

  adoptOpenaiObservedUsage(undefined)
  t('§3 absent record adopts nothing', openaiObservedUsage().primary === undefined)

  adoptOpenaiObservedUsage({
    primary: { usedPct: 37, windowMinutes: 10_080, resetsAtMs: now + 600_000_000, observedAtMs: now - 5_000 },
  })
  const landed = openaiObservedUsage().primary
  t('§3 a stated band lands whole', landed?.usedPct === 37 && landed.windowMinutes === 10_080)
  const views = openaiObservedWindowViews()
  t(
    '§3 …and lights the window views (the rail/tab derivation)',
    views.some(v => v.state === 'live' && Math.round(v.usedPct ?? -1) === 37),
    JSON.stringify(views),
  )

  adoptOpenaiObservedUsage({ primary: { usedPct: 11, observedAtMs: now - 60_000 } })
  t('§3 a stale band is ignored (recency fold)', openaiObservedUsage().primary?.usedPct === 37)

  adoptOpenaiObservedUsage({ primary: { usedPct: 41, observedAtMs: now - 1_000 } })
  t('§3 a newer band wins', openaiObservedUsage().primary?.usedPct === 41)

  adoptOpenaiObservedUsage({ secondary: { usedPct: 9, observedAtMs: now } })
  const after = openaiObservedUsage()
  t('§3 bands fold independently (absent ≠ zero)', after.primary?.usedPct === 41 && after.secondary?.usedPct === 9)

  adoptOpenaiObservedUsage({ primary: { usedPct: 400, observedAtMs: now + 1 } })
  adoptOpenaiObservedUsage({ primary: { usedPct: 50, observedAtMs: Number.NaN } })
  adoptOpenaiObservedUsage('garbage' as never)
  t('§3 malformed input changes nothing', openaiObservedUsage().primary?.usedPct === 41)

  const headers = new Headers({
    'x-codex-primary-used-percent': '55',
    'x-codex-primary-window-minutes': '10080',
    'x-codex-primary-reset-after-seconds': '600',
  })
  recordOpenaiRateHeaders(headers, () => now + 10_000)
  t('§3 the header feeder shares the record', openaiObservedUsage().primary?.usedPct === 55)
  adoptOpenaiObservedUsage({ primary: { usedPct: 60, observedAtMs: now + 5_000 } })
  t('§3 …and a projection older than the headers stays out', openaiObservedUsage().primary?.usedPct === 55)

  __resetOpenaiLimitStateForTest()
}


{
  __resetOpenaiLimitStateForTest()
  const now = Date.now()
  adoptOpenaiObservedUsage({ credits: { hasCredits: true, unlimited: false, balance: '62500', source: 'endpoint', observedAtMs: now } })
  t('credits cross the daemon facts boundary without a usage band', openaiObservedUsage().credits?.balance === '62500')
  adoptOpenaiObservedUsage({ credits: { hasCredits: true, unlimited: false, balance: '1', source: 'headers', observedAtMs: now - 1 } })
  t('a stale daemon balance never regresses a newer endpoint balance', openaiObservedUsage().credits?.balance === '62500')
  adoptOpenaiObservedUsage({ primary: { usedPct: 40, observedAtMs: now + 1 } })
  t('a bands-only projection does not erase or restamp credits', openaiObservedUsage().credits?.observedAtMs === now)
  adoptOpenaiObservedUsage({ credits: { hasCredits: false, unlimited: true, observedAtMs: now + 2 } })
  t('a newer unlimited statement replaces the previous balance', openaiObservedUsage().credits?.unlimited === true && openaiObservedUsage().credits?.balance === undefined)
  forgetOpenaiLimitSource('chatgpt-subscription')
  t('the source forget drops credits with the bands', Object.keys(openaiObservedUsage()).length === 0)
}

{
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const state = await import('../../src/models/roads/openai/openaiLimitState.ts')
  const { openaiWindowFact } = await import('../../src/models/roads/openai/openaiWindowFact.ts')
  const { sessionFactsToWire, sessionFactsFromWire } = await import('../../src/engine/connector/seatWire.ts')
  const { observedFamilyWindow, decideCapAction } = await import('../../src/models/roads/capFailover.ts')
  const now = Date.now()
  const reset = now + 3600000
  state.__resetOpenaiLimitStateForTest()
  state.recordOpenaiUsageLimit(reset, 'chatgpt-subscription', () => now)
  const fact = openaiWindowFact({ activeSource: () => 'chatgpt-subscription', window: source => state.openaiLimitWindow(source, () => now) })
  const decoded = sessionFactsFromWire(sessionFactsToWire({ model: { effective: 'fixture' }, usage: { totalCostUSD: 0, openaiWindow: fact }, skills: [], mcp: [], permissionMode: 'flow', workspace: {}, queue: [] } as never))
  t('the openaiWindow fact survives the wire round trip', isDeepStrictEqual(decoded?.usage.openaiWindow, fact), '', 'the openaiWindow fact did not survive the wire round trip; change sessionFactsToWire and sessionFactsFromWire in src/engine/connector/seatWire.ts')
  state.__resetOpenaiLimitStateForTest()
  const reads = {
    now: () => now,
    openaiActiveSource: () => 'chatgpt-subscription' as const,
    openaiWall: (source: 'chatgpt-subscription' | 'api-key') => state.openaiObservedWall(source),
    openaiBands: () => [{ usedPct: 100, resetsAtMs: reset, windowName: '5h window' }],
    laneBilling: () => ({ state: 'clear' as const }),
  }
  t('a 100 percent band with no observed wall reads warning', observedFamilyWindow('openai', reads).state === 'warning', '', 'a 100 percent band with no observed wall should read warning; change observedFamilyWindow in src/models/roads/capFailover.ts')
  t('a warning window offers nothing', decideCapAction('offer', observedFamilyWindow('openai', reads).state).kind === 'none', '', 'a warning window should offer nothing; change decideCapAction in src/models/roads/capFailover.ts')
  console.log('RED before adoption: the runner wall crosses the wire but the screen holds only a percentage')
  t('adoptOpenaiWindowFact exists', typeof state.adoptOpenaiWindowFact === 'function', '', 'adoptOpenaiWindowFact is missing; add it to src/models/roads/openai/openaiLimitState.ts')
  let notices = 0
  const unsubscribe = state.subscribeOpenaiObserved(() => { notices++ })
  t('a relayed wall newer than any held is adopted', state.adoptOpenaiWindowFact(decoded?.usage.openaiWindow) === true, '', 'a relayed wall that is newer than any held was not adopted; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('adopting a wall notifies subscribeOpenaiObserved listeners once', notices === 1, '', 'adopting a wall must notify subscribeOpenaiObserved listeners once; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('after the wall is adopted the openai window reads rejected', observedFamilyWindow('openai', reads).state === 'rejected', '', 'after the wall is adopted the openai window should read rejected; change observedFamilyWindow in src/models/roads/capFailover.ts or the wall read openaiObservedWall in src/models/roads/openai/openaiLimitState.ts')
  t('a rejected window offers a failover', decideCapAction('offer', observedFamilyWindow('openai', reads).state).kind === 'offer', '', 'a rejected window should offer a failover; change decideCapAction in src/models/roads/capFailover.ts')
  t('a wall for the subscription source does not close the api-key source', state.openaiLimitWindow('api-key', () => now).state === 'clear', '', 'a wall for the subscription source must not close the api-key source; change the per-source state in src/models/roads/openai/openaiLimitState.ts')
  const malformed: unknown[] = [undefined, null, [], {}, { ...fact, source: 'other' }, { ...fact, observedAtMs: 'now' }, { ...fact, resetsAtMs: NaN }]
  const adoptedAt = malformed.findIndex(invalid => state.adoptOpenaiWindowFact(invalid as never) !== false)
  t('a malformed relayed fact is refused', adoptedAt === -1, '', 'a malformed relayed fact must be refused; change the validation in adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts: ' + JSON.stringify(malformed[adoptedAt]))
  t('a fact no newer than the held wall is refused', state.adoptOpenaiWindowFact(fact) === false, '', 'a fact no newer than the held wall must be refused; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('an older relayed fact is refused', state.adoptOpenaiWindowFact({ ...fact, observedAtMs: now - 1, resetsAtMs: reset + 5000 }) === false, '', 'an older relayed fact must be refused; change the recency test in adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('a refused fact notifies no listener', notices === 1, '', 'a refused fact must not notify listeners; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('a newer fact for the api-key source is adopted', state.adoptOpenaiWindowFact({ source: 'api-key', observedAtMs: now + 1, resetsAtMs: reset + 5000 }) === true, '', 'a newer fact for the api-key source was not adopted; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('adopting an api-key wall leaves the subscription wall', state.openaiObservedWall('chatgpt-subscription')?.resetsAtMs === reset, '', 'adopting an api-key wall changed the subscription wall; keep walls per source in src/models/roads/openai/openaiLimitState.ts')
  state.recordOpenaiUsageLimit(reset + 10000, 'chatgpt-subscription', () => now + 10)
  t('a fact older than a wall recorded locally is refused', state.adoptOpenaiWindowFact({ ...fact, observedAtMs: now + 5 }) === false, '', 'a fact older than a wall recorded locally must be refused; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('the locally recorded wall stands over an older relayed fact', state.openaiObservedWall('chatgpt-subscription')?.resetsAtMs === reset + 10000, '', 'the locally recorded wall was overwritten by an older relayed fact; change src/models/roads/openai/openaiLimitState.ts')
  t('a newer fact whose reset has passed is adopted as clear', state.adoptOpenaiWindowFact({ ...fact, observedAtMs: now + 20, resetsAtMs: now - 1 }) === true, '', 'a newer fact whose reset has passed should be adopted as clear; change adoptOpenaiWindowFact in src/models/roads/openai/openaiLimitState.ts')
  t('an expired wall reads allowed', observedFamilyWindow('openai', reads).state === 'allowed', '', 'an expired wall should read allowed; change observedFamilyWindow in src/models/roads/capFailover.ts or openaiObservedWall in src/models/roads/openai/openaiLimitState.ts')
  state.__resetOpenaiLimitStateForTest()
  const { publishSessionFacts } = await import('../../src/engine/connector/seatProjections.ts')
  const { DaemonSessionConnector } = await import('../../src/engine/connector/daemonConnector.ts')
  const plane = mkdtempSync(join(tmpdir(), 'openai-window-relay-'))
  const planeBefore = process.env.MERCURY_DAEMON_DIR
  process.env.MERCURY_DAEMON_DIR = plane
  publishSessionFacts({ schema: 1, sessionId: 'window-relay', atMs: now, busy: false, pendingModel: null, model: { effective: 'fixture', setting: null }, usage: { totalCostUSD: 0, openaiWindow: fact }, queue: [] } as never)
  const hosted = new DaemonSessionConnector({ sessionId: 'window-relay', runnerId: 'runner-1', title: 'window relay', projectLabel: 'proof', workspaceId: plane, home: plane } as never, { rpc: async () => ({ ok: true }), armTranscriptWatcher: () => {}, armTranscriptTimer: () => {} })
  await hosted.attach()
  hosted.detach()
  if (planeBefore === undefined) delete process.env.MERCURY_DAEMON_DIR
  else process.env.MERCURY_DAEMON_DIR = planeBefore
  rmSync(plane, { recursive: true, force: true })
  t('a hosted connector attached over facts carrying the runner\'s wall holds that wall', state.openaiObservedWall('chatgpt-subscription')?.resetsAtMs === reset, '', "a hosted connector attached over facts whose usage.openaiWindow is the runner's wall holds no wall: its facts read hands usage.openaiWindow to adoptOpenaiWindowFact")
  unsubscribe()
  state.__resetOpenaiLimitStateForTest()
}

console.log(failures === 0 ? 'OPENAI METER DAEMON ROAD: ALL PASS' : 'FAILURES')
process.exit(failures)
