#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mountOffscreen, pinScratchHome, pinSourceRef, releaseScratchHome, waitFor, type Mounted } from '../lib/settingsPopupHarness.ts'

pinSourceRef()
const HOME = pinScratchHome('gemini-plan-rail-meter')
writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ credentials: { googleSignInAtOwnRisk: true } }))
for (const name of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|CLAUDE_|OPENAI_|ZAI_|OPENROUTER_|GOOGLE_|GEMINI_|MOONSHOT_|KIMI_|DEEPSEEK_|HF_|HUGGINGFACE_)/.test(name)) delete process.env[name]
}
for (const name of ['MERCURY_HOME', 'MERCURY_MODEL', 'MERCURY_EFFORT_LEVEL', 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'MERCURY_USAGE_POLL_MS', 'NODE_ENV']) delete process.env[name]
Object.assign(process.env, {
  MERCURY_FULLSCREEN: '1', MERCURY_HELM_HOME: '1', MERCURY_BOOT_PREFLIGHT: '0', MERCURY_REDUCED_MOTION: '1', MERCURY_LOCAL_PROBE_TARGETS: 'none',
  MERCURY_HEALTH_STATE_DIR: join(HOME, 'health-state'), MERCURY_EVOLUTION_LEDGER: '0', BROWSER: '/usr/bin/true',
})

const arg = (key: string): string | undefined => (process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : undefined)
const frameDir = arg('--frames')
if (frameDir) mkdirSync(frameDir, { recursive: true })

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const j = (value: unknown): string => JSON.stringify(value)
const RAIL_HINT = 'the Gemini rows of the usage card are built in buildVitalsModel (src/screen/cockpit-gauges/helmVitalsModel.ts) from geminiPlanSessionWindows (src/models/roads/gemini/geminiPlanQuota.ts)'
const FIT_HINT = 'buildVitalsModel (src/screen/cockpit-gauges/helmVitalsModel.ts) must drop the least recently used model pairs until the usage section fits its ceiling, and paint the spend row when not one pair fits'
const WAKE_HINT = 'refreshGeminiPlanQuota (src/models/roads/gemini/geminiPlanQuota.ts) must call noteUsageRecordChanged when its read lands, as every usage reader does, so a shown meter repaints'
const TURN_HINT = 'watchGeminiPlanQuotaThroughTurns (src/models/roads/gemini/geminiPlanQuota.ts), which watchProviderUsageWhileShown (src/models/roads/providerUsage.ts) starts while a meter is shown, must read the roster again on the focused session\'s live events while a turn runs and on the event that ends it, when the shown family is gemini, at most once a poll floor counted from the later of its own last ask and the roster\'s last attempt'

const RESET_IN_MS = 3 * 3_600_000 + 12 * 60_000 + 45_000
const RESET_WORDS = /3h 1[12]m/
const BAR = '[█░▰▱]{4}'
const PRO = { id: 'g1-pro-tier', name: 'Google AI Pro' }
const FREE = { id: 'free-tier', name: 'Free', isDefault: true }
const row = (displayName: string, remainingFraction: number): Record<string, unknown> => ({ displayName, supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536, quotaInfo: { remainingFraction, resetTime: new Date(Date.now() + RESET_IN_MS).toISOString() } })
const assist = {
  rosterReads: 0,
  neonLeft: 0.75,
  neonReported: true,
  delayMs: 0,
  roster(): Record<string, Record<string, unknown>> {
    return {
      'gemini-4-neon-xhigh': this.neonReported ? row('Gemini 4 Neon (XHigh)', this.neonLeft) : { displayName: 'Gemini 4 Neon (XHigh)', supportsThinking: true },
      'gemini-4-carbon-high': row('Gemini 4 Carbon (High)', 0.4),
      'gemini-4-carbon-low': row('Gemini 4 Carbon (Low)', 0.9),
      'gemini-3.8-flash-high': row('Gemini 3.8 Flash', 0.99),
      'gemini-4-argon-high': row('Gemini 4 Argon (High)', 0.8),
      'gemini-3.8-pro-high': row('Gemini 3.8 Pro (High)', 0.7),
    }
  },
}
let serial = 0
const googleServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req: Request) {
    const url = new URL(req.url)
    if (url.pathname === '/token') {
      serial += 1
      return Response.json({ access_token: `ya29.plan-${serial}`, refresh_token: `1//refresh-${serial}`, expires_in: 3600, scope: 'x', token_type: 'Bearer' })
    }
    if (url.pathname.startsWith('/oauth2/v1/userinfo')) return Response.json({ email: 'plan@example.invalid', verified_email: true })
    return new Response('not found', { status: 404 })
  },
})
const assistServer = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req: Request) {
    const url = new URL(req.url)
    if (!(req.headers.get('authorization') ?? '').startsWith('Bearer ya29.plan-')) return Response.json({ error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } }, { status: 401 })
    if (url.pathname === '/v1internal:loadCodeAssist') return Response.json({ currentTier: PRO, paidTier: PRO, allowedTiers: [FREE, PRO], cloudaicompanionProject: 'project-fixture-123' })
    if (url.pathname === '/v1internal:fetchAvailableModels') {
      assist.rosterReads += 1
      const models = assist.roster()
      if (assist.delayMs > 0) await Bun.sleep(assist.delayMs)
      return Response.json({ models, imageGenerationModelIds: [], agentModelSorts: [] })
    }
    return new Response('not found', { status: 404 })
  },
})
const googleBase = `http://127.0.0.1:${googleServer.port}`
Object.assign(process.env, {
  MERCURY_GEMINI_OAUTH_TOKEN_BASE: `${googleBase}/token`, MERCURY_GEMINI_OAUTH_AUTH_BASE: `${googleBase}/auth`, MERCURY_GOOGLE_USERINFO_BASE: googleBase,
  MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE: `http://127.0.0.1:${assistServer.port}`, MERCURY_ANTIGRAVITY_MANIFEST_BASE: 'http://127.0.0.1:9',
})
for (const base of ['ANTHROPIC_BASE_URL', 'MERCURY_OPENAI_API_BASE', 'MERCURY_OPENAI_CHATGPT_BASE', 'MERCURY_OPENAI_AUTH_BASE', 'MERCURY_OPENROUTER_API_BASE', 'MERCURY_GEMINI_API_BASE', 'MERCURY_MOONSHOT_API_BASE', 'MERCURY_MOONSHOT_CODING_BASE', 'MERCURY_ZAI_API_BASE', 'MERCURY_DEEPSEEK_API_BASE', 'MERCURY_HUGGINGFACE_API_BASE']) process.env[base] = 'http://127.0.0.1:9'
const escaped: string[] = []
const loopbackFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (url.hostname !== '127.0.0.1') {
    escaped.push(url.origin)
    throw new Error('only the loopback stand-ins may be contacted')
  }
  return loopbackFetch(input, init)
}) as typeof fetch

const React = await import('react')
const h = React.createElement
const { Box, Text } = await import('../../src/screen/themedRenderer.ts')
const { App } = await import('../../src/boot/App.tsx')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { FullscreenLayout } = await import('../../src/screen/fullscreen-layout/FullscreenLayout.tsx')
const { resetChromeModeLatchForTests, layoutChromeLive } = await import('../../src/screen/fullscreen-layout/useLayoutTier.ts')
const { initializeSurfaceRoute, ROOT_CHAT_ROUTE } = await import('../../src/screen/routes/surfaceRoute.ts')
const { resetOverlayStackForTests } = await import('../../src/screen/overlays/overlayStack.ts')
const { getHelmRows } = await import('../../src/screen/cockpit/helmFocus.ts')
const { enableConfigs, saveGlobalConfig, saveCurrentProjectConfig } = await import('../../src/platform/settings/config.ts')
enableConfigs()
saveCurrentProjectConfig(config => ({ ...config, hasCompletedProjectOnboarding: true }))
saveGlobalConfig(config => ({ ...config, prStatusFooterEnabled: false }))
const accounts = await import('../../src/models/roads/gemini/geminiAccounts.ts')
const catalogue = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const planQuota = await import('../../src/models/roads/gemini/geminiPlanQuota.ts')
const owner = await import('../../src/models/roads/providerUsage.ts')
const limits = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
const { noSessionConnector } = await import('../../src/engine/connector/noSessionConnector.ts')
const { setFocusedSessionConnector, releaseFocusedSessionConnector } = await import('../../src/engine/connector/focusedConnector.ts')
const { createStreamingTailStore } = await import('../../src/engine/message-shapes/streamingTailStore.ts')
type Connector = import('../../src/engine/connector/types.ts').EngineConnectorV1
type UsageFacts = import('../../src/engine/connector/types.ts').UsageFactsV1
type ModelFacts = import('../../src/engine/connector/types.ts').ModelFactsV1

const NEON = 'gemini-4-neon'
const CARBON = 'gemini-4-carbon'
const spendRow = (model: string, lastUsedAtMs: number): NonNullable<UsageFacts['modelSpend']>[number] => ({ model, inputTokens: 1_200, outputTokens: 80, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0, unpricedTurns: 1, lastUsedAtMs })
const usageFacts: UsageFacts = {
  totalCostUSD: 0, totalAPIDurationMs: 0, totalDurationMs: 0, totalLinesAdded: 0, totalLinesRemoved: 0, totalInputTokens: 0, totalOutputTokens: 0,
  totalCacheReadInputTokens: 0, totalCacheCreationInputTokens: 0, hasUnknownModelCost: false,
  modelSpend: [spendRow(NEON, Date.now() - 30_000), spendRow(CARBON, Date.now() - 60_000)],
}
const SIX: ReadonlyArray<[model: string, name: string]> = [[NEON, 'Gemini 4 Neon (XHigh)'], [CARBON, 'Gemini 4 Carbon (High)'], ['gemini-4-carbon-low', 'Gemini 4 Carbon (Low)'], ['gemini-3.8-flash-high', 'Gemini 3.8 Flash'], ['gemini-4-argon-high', 'Gemini 4 Argon (High)'], ['gemini-3.8-pro-high', 'Gemini 3.8 Pro (High)']]
const modelFacts: ModelFacts = { effective: NEON, effectiveSource: 'live', main: NEON, setting: NEON, sessionPin: null, effort: 'xhigh', pendingSwitch: null }
function focusGeminiSession(seat: Record<string, unknown> = {}): void {
  const overrides: Record<string, unknown> = { usage: () => usageFacts, modelFacts: () => modelFacts, sessionId: () => 'gemini-plan-rail-meter', ...seat }
  setFocusedSessionConnector(new Proxy(noSessionConnector(), {
    get(target, key) {
      if (typeof key === 'string' && key in overrides) return overrides[key]
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as Connector)
}
const restLive = { inFlight: false, phase: 'idle', agentsWaiting: 0, inProgressToolUseIDs: new Set<string>(), turnStartedAtMs: null }
const turn = { live: restLive, listeners: new Set<() => void>() }
const turnStatus = { title: 'a turn on the Google sign-in', projectLabel: 'proof', interrupting: false, hardStopping: false, wait: null, quietMs: null, watchdogMs: null, phaseMs: null, toolBudgetMs: null, stuck: false }
const turnTail = createStreamingTailStore()
const liveSeat: Record<string, unknown> = {
  turnActive: () => turn.live.inFlight,
  live: () => turn.live,
  subscribeLive: (listener: () => void) => {
    turn.listeners.add(listener)
    return () => {
      turn.listeners.delete(listener)
    }
  },
  status: () => turnStatus,
  tail: () => turnTail,
}
function liveEvent(inFlight: boolean = turn.live.inFlight): void {
  if (inFlight !== turn.live.inFlight) turn.live = inFlight ? { ...restLive, inFlight: true, phase: 'thinking' } : restLive
  for (const listener of [...turn.listeners]) listener()
}

async function signIn(): Promise<boolean> {
  const start = accounts.beginGeminiPlanBrowserConnect({ skipBrowserOpen: true, loopbackPort: 0, sleep: async () => {} })
  if ('off' in start) throw new Error(`${start.off} — this proof turns the setting on in its own scratch home before it signs in`)
  const handles = start.handles
  await new Promise(resolve => setTimeout(resolve, 30))
  const port = handles.boundLoopbackPort()
  if (port === undefined) return false
  const state = new URL(handles.authorizeUrl).searchParams.get('state') ?? ''
  await fetch(`http://127.0.0.1:${port}/oauth-callback?code=OK&state=${encodeURIComponent(state)}`)
  return handles.result.then(() => true, () => false)
}

function Cockpit({ composerRows }: { composerRows: number }): React.ReactNode {
  return h(FullscreenLayout, {
    scrollable: h(Box, { flexDirection: 'column' }, h(Text, null, 'a session on the Google sign-in')),
    statusBand: h(Text, { wrap: 'truncate-end' }, 'band'),
    statusBandActive: false,
    bottom: h(Box, { height: composerRows, flexShrink: 0, borderStyle: 'round', flexDirection: 'column' }, h(Text, { wrap: 'truncate-end' }, 'composer')),
  } as never)
}
const cockpit = (composerRows: number): React.ReactNode => h(App, { initialState: getDefaultAppState(), getFpsMetrics: () => undefined } as never, h(KeybindingSetup, null, h(Cockpit, { composerRows })))
async function mountCockpit(columns: number, rows: number): Promise<Mounted> {
  resetChromeModeLatchForTests(); resetOverlayStackForTests(); initializeSurfaceRoute(ROOT_CHAT_ROUTE); layoutChromeLive(columns, rows)
  return mountOffscreen(cockpit(3), columns, rows)
}
async function settled(scene: Mounted): Promise<void> {
  let previous = ''
  await waitFor(() => {
    const frame = scene.screen()
    const same = frame === previous
    previous = frame
    return same
  }, 2000)
}
function usageCard(scene: Mounted): string[] {
  const lines = scene.lines()
  const top = lines[0] ?? ''
  const paneLeft = top.startsWith('╭') ? top.indexOf('╭', 1) : top.indexOf('╭')
  const rail = lines.map(line => line.slice(top.indexOf('╮', paneLeft + 1) + 1))
  const from = rail.findIndex(text => text.includes('usage'))
  const to = rail.findIndex((text, index) => index > from && text.startsWith('╰'))
  return from < 0 || to < 0 ? [] : rail.slice(from, to).map(text => text.replace(/^│\s?/, '').replace(/\s*│$/, ''))
}
const meterAfter = (card: string[], named: (text: string) => boolean): string => {
  const at = card.findIndex(named)
  return at < 0 ? '' : card[at + 1] ?? ''
}
const meterUnder = (card: string[], name: string): string => meterAfter(card, text => text.trim() === name)
const modelNames = (card: string[]): string[] => card.filter(text => /^\s*Gemini \d/.test(text)).map(text => text.trim())
function save(name: string, scene: Mounted): void {
  if (frameDir) writeFileSync(join(frameDir, `${name}.txt`), scene.lines().join('\n') + '\n')
}

try {
  console.log('── a Google sign-in holds the plan, and a session runs Gemini 4 Neon at xhigh while a crewmate has used Gemini 4 Carbon')
  writeFileSync(accounts.geminiAuthPathForDisplay(), JSON.stringify({ version: 1 }), { mode: 0o600 })
  check('the Google sign-in resolves and the plan is the active Gemini source', (await signIn()) && accounts.resolveGeminiAccount()?.kind === 'plan', `${j(accounts.resolveGeminiAccount())}; see beginGeminiPlanBrowserConnect and resolveGeminiAccount in src/models/roads/gemini/geminiAccounts.ts`)
  catalogue.__resetGeminiCatalogueForTest()
  assist.rosterReads = 0
  focusGeminiSession()

  console.log('── the cockpit at 178×51: the right rail is shown, /usage is never opened')
  const scene = await mountCockpit(178, 51)
  try {
    const drawn = await waitFor(() => new RegExp(`${BAR} 25%`).test(usageCard(scene).join('\n')), 10_000)
    const card = usageCard(scene)
    save('rail-178x51', scene)
    console.log(card.map(text => `    ${text}`).join('\n'))
    check('the rail\'s own feed read Google\'s roster once when the rail was shown — no /usage open, no clock', owner.providerUsageMeterShown() && assist.rosterReads === 1, `${j({ shown: owner.providerUsageMeterShown(), rosterReads: assist.rosterReads })}; HelmVitalsRail (src/screen/fullscreen-layout/HelmVitalsRail.tsx) must keep useProviderUsageOnShow, whose read reaches refreshGeminiPlanQuota through refreshProviderUsage`)
    check('the usage card repaints the moment that read lands, not at its next half-minute tick', drawn, `${card.join(' | ')}; ${WAKE_HINT}`)
    const names = modelNames(card)
    check('under Gemini usage the session\'s model is named first, then the other Gemini model this session used — Google\'s own names, as /usage titles them', card.some(text => text.trim() === 'Gemini usage') && j(names) === j(['Gemini 4 Neon (XHigh)', 'Gemini 4 Carbon (High)']), `${j(names)}; ${RAIL_HINT}`)
    const neon = meterUnder(card, 'Gemini 4 Neon (XHigh)')
    const carbon = meterUnder(card, 'Gemini 4 Carbon (High)')
    check('the session model\'s row is a meter in the Anthropic rows\' form: bar, percent used (Google states 75% left), time to reset, the read\'s age', new RegExp(`^\\s*${BAR} 25% `).test(neon) && RESET_WORDS.test(neon) && /↻\d+s$/.test(neon), `${j(neon)}; ${RAIL_HINT}`)
    check('the used model\'s row reads its own quota (40% left is 60% used) with the same reset and age', new RegExp(`^\\s*${BAR} 60% `).test(carbon) && RESET_WORDS.test(carbon) && /↻\d+s$/.test(carbon), `${j(carbon)}; ${RAIL_HINT}`)
    check('a roster model this session never used draws no row (Carbon at low, 3.8 Flash)', !card.some(text => /Carbon \(Low\)|Flash/.test(text)), `${card.join(' | ')}; geminiPlanSessionWindows in src/models/roads/gemini/geminiPlanQuota.ts must keep to the session\'s model and the models it used`)
    check('the meters stand where the spend row stood, and the credits line is as it was', !card.some(text => /\bspend\b/.test(text)) && card.some(text => text.trim() === 'credits not reported'), `${card.join(' | ')}; ${RAIL_HINT}`)
    const section = owner.usageForProvider('gemini')
    const sectionView = planQuota.geminiPlanQuotaView(section.figures ?? [], { model: NEON, effort: 'xhigh', usedModels: planQuota.geminiLaneModelsByLastUse() })
    const sectionMeters = [...(sectionView.active !== undefined ? [sectionView.active] : []), ...sectionView.used].flatMap(figure => planQuota.geminiPlanQuotaMeter(figure) ?? [])
    const painted = names.map(name => [name, Number(/ (\d+)% /.exec(meterUnder(card, name))?.[1])])
    check('the rail paints the /usage section\'s own meters: the same names in the same order, the same percent used', sectionMeters.length === 2 && j(painted) === j(sectionMeters.map(meter => [meter.title, meter.window.usedPct])), `${j({ rail: painted, usage: sectionMeters.map(meter => [meter.title, meter.window.usedPct]) })}; geminiPlanSessionWindows in src/models/roads/gemini/geminiPlanQuota.ts must be built on geminiPlanQuotaView and geminiPlanQuotaMeter, the doors the /usage section draws from`)
    check('the owner\'s view keeps its windows empty, so no other meter surface (the band, the left rail, the limit warning) moves', section.windows.length === 0 && section.pools.length === 0 && section.shape === 'api-spend', `${j({ windows: section.windows.length, pools: section.pools.length, shape: section.shape })}; geminiUsageView in src/models/roads/provider-usage/gemini.ts must not gain windows for this`)
    const helm = getHelmRows('vitals').filter(entry => entry.kind === 'command' && entry.label.startsWith('usage:plan-quota:'))
    check('each meter row is a row of the rail that opens /usage, as the spend row was', j(helm.map(entry => [entry.label, entry.kind === 'command' ? entry.command : ''])) === j([['usage:plan-quota:gemini-4-neon-xhigh', '/usage'], ['usage:plan-quota:gemini-4-carbon-high', '/usage']]), `${j(getHelmRows('vitals'))}; ${RAIL_HINT}`)

    console.log('── a later read moves the bars')
    assist.neonLeft = 0.5
    await owner.refreshProviderUsage('gemini', { reason: 'operator' })
    const moved = await waitFor(() => new RegExp(`${BAR} 50%`).test(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)')), 8000)
    check('a read that lands with another figure repaints the row at once (50% left is 50% used)', moved && assist.rosterReads === 2, `${j({ row: meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)'), rosterReads: assist.rosterReads })}; ${WAKE_HINT}`)

    console.log('── a read grown old says so, in the one vocabulary every endpoint-fed row speaks')
    const snapshot = catalogue.getCachedGeminiCatalogue('plan')
    if (snapshot !== null) snapshot.fetchedAtMs -= 6 * 3_600_000
    limits.noteUsageRecordChanged()
    const stale = await waitFor(() => /stale ↻6h/.test(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)')), 8000)
    save('rail-178x51-stale', scene)
    check('a six-hour-old read keeps its bar and percent and reads stale with its age', stale && new RegExp(`^\\s*${BAR} 50% stale ↻6h$`).test(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)')), `${j(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)'))}; the tail is meterTail in src/screen/cockpit-gauges/helmVitalsModel.ts`)
    await owner.refreshProviderUsage('gemini', { reason: 'open' })
    const fresh = await waitFor(() => /↻\d+s$/.test(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)')), 8000)
    check('the next shown-meter read past the floor reads the roster once and the row is live again', fresh && assist.rosterReads === 3 && RESET_WORDS.test(meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)')), `${j({ row: meterUnder(usageCard(scene), 'Gemini 4 Neon (XHigh)'), rosterReads: assist.rosterReads })}; ${WAKE_HINT}`)
  } finally {
    scene.unmount()
  }

  console.log('── the narrowest two-rail screen (150 columns, a 24-column rail)')
  const narrow = await mountCockpit(150, 51)
  try {
    await waitFor(() => new RegExp(`${BAR} 50%`).test(usageCard(narrow).join('\n')), 4000)
    const card = usageCard(narrow)
    save('rail-150x51', narrow)
    console.log(card.map(text => `    ${text}`).join('\n'))
    const neon = meterAfter(card, text => text.trim().startsWith('Gemini 4 Neon'))
    check('the bar, the percent and the time to reset all stand on the 24-column rail (only the age after them can be cut there)', new RegExp(`^\\s*${BAR} 50% 3h 1[12]m`).test(neon), `${j(neon)}; ${RAIL_HINT}`)
    check('a re-shown rail inside the floor serves the last read — no roster request', assist.rosterReads === 3, `${assist.rosterReads} roster reads; see refreshGeminiPlanQuota in src/models/roads/gemini/geminiPlanQuota.ts`)
  } finally {
    narrow.unmount()
  }

  console.log('── a turn runs on the session while a meter is shown, the poll floor set to one second')
  const FLOOR_MS = 1_000
  process.env.MERCURY_USAGE_POLL_MS = String(FLOOR_MS)
  const neonHeld = (): number | undefined => catalogue.getCachedGeminiCatalogue('plan')?.models.find(model => model.id === 'gemini-4-neon-xhigh')?.quota?.remainingFraction
  const ageRoster = (): void => {
    const held = catalogue.getCachedGeminiCatalogue('plan')
    if (held !== null) held.fetchedAtMs -= 10 * FLOOR_MS
  }
  const readsOnce = (from: number, left: number): Promise<boolean> => waitFor(() => assist.rosterReads === from + 1 && neonHeld() === left, 8000)
  const asksNothing = async (from: number): Promise<boolean> => {
    await Bun.sleep(150)
    return assist.rosterReads === from
  }
  const readsAtRest = async (): Promise<number> => {
    let seen = -1
    while (seen !== assist.rosterReads) {
      seen = assist.rosterReads
      await Bun.sleep(300)
    }
    return seen
  }
  const told = (from: number): string => `${j({ rosterReadsSince: assist.rosterReads - from, neonLeft: neonHeld() })}; ${TURN_HINT}`
  let meterFamily: 'gemini' | 'openai' = 'gemini'
  focusGeminiSession(liveSeat)
  ageRoster()
  let from = assist.rosterReads
  const release = owner.watchProviderUsageWhileShown({ family: () => meterFamily })
  try {
    const shown = await readsAtRest()
    check('a meter shown past the floor reads the roster, as it did', shown > from && neonHeld() === 0.5, told(from))
    ageRoster()
    from = shown
    liveEvent()
    liveEvent()
    check('at rest the session\'s live events ask nothing, however old the read', await asksNothing(from), told(from))

    assist.neonLeft = 0.3
    assist.delayMs = 400
    const wakes = limits.getUsageRecordVersion()
    liveEvent(true)
    for (let more = 0; more < 5; more++) liveEvent()
    const started = await readsOnce(from, 0.3)
    assist.delayMs = 0
    check('the event that starts a turn reads the roster, and the figure Google states now is held (30% left)', started, told(from))
    check('five more live events while that read is out are the same ask: one request, one wake of the meters', assist.rosterReads === from + 1 && limits.getUsageRecordVersion() === wakes + 1, `${j({ requests: assist.rosterReads - from, wakes: limits.getUsageRecordVersion() - wakes })}; ${TURN_HINT}`)
    from = assist.rosterReads
    liveEvent()
    check('inside the floor the turn\'s next live event asks nothing', await asksNothing(from), told(from))

    await Bun.sleep(FLOOR_MS + 100)
    assist.neonLeft = 0.2
    liveEvent()
    check('a floor on, the same turn\'s next live event reads again (20% left)', await readsOnce(from, 0.2), told(from))

    await Bun.sleep(FLOOR_MS + 100)
    await planQuota.refreshGeminiPlanQuota({ reason: 'operator' })
    from = assist.rosterReads
    liveEvent()
    const notRepeated = await asksNothing(from)
    ageRoster()
    assist.neonLeft = 0.15
    liveEvent()
    check('a read another road made, as /usage does, is not repeated by the turn, and the event that found it fresh spent nothing: once the roster has aged the next event reads at once (15% left)', notRepeated && (await readsOnce(from, 0.15)), `${j({ notRepeated })} ${told(from)}`)

    await Bun.sleep(FLOOR_MS + 100)
    assist.neonLeft = 0.1
    from = assist.rosterReads
    liveEvent(false)
    check('the event that ends the turn reads once more (10% left)', await readsOnce(from, 0.1), told(from))
    from = assist.rosterReads
    liveEvent(true)
    liveEvent(false)
    check('a turn that starts and ends inside the floor makes no request', await asksNothing(from), told(from))

    await Bun.sleep(FLOOR_MS + 100)
    ageRoster()
    meterFamily = 'openai'
    from = assist.rosterReads
    liveEvent(true)
    check('a meter shown for another family\'s model asks Google\'s roster nothing through a turn, the Google sign-in still held', await asksNothing(from), told(from))
    liveEvent(false)
    meterFamily = 'gemini'
  } finally {
    release()
  }
  ageRoster()
  from = assist.rosterReads
  liveEvent(true)
  check('the meter gone, a turn asks nothing and no listener is left on the session', !owner.providerUsageMeterShown() && turn.listeners.size === 0 && (await asksNothing(from)), `${j({ shown: owner.providerUsageMeterShown(), listeners: turn.listeners.size })} ${told(from)}`)
  liveEvent(false)

  console.log('── the cockpit through a turn: the rail\'s row follows Google\'s figure while the turn runs, /usage never opened')
  ageRoster()
  assist.neonLeft = 0.6
  const through = await mountCockpit(178, 51)
  try {
    const neonRow = (): string => meterUnder(usageCard(through), 'Gemini 4 Neon (XHigh)')
    const follows = async (used: number, inFlight: boolean): Promise<boolean> => {
      const deadline = Date.now() + 8000
      liveEvent(inFlight)
      while (Date.now() < deadline) {
        if (new RegExp(`^\\s*${BAR} ${used}% `).test(neonRow()) && !/stale/.test(neonRow())) return true
        await Bun.sleep(100)
        if (inFlight) liveEvent()
      }
      return false
    }
    await waitFor(() => new RegExp(`${BAR} 40%`).test(neonRow()), 8000)
    assist.neonLeft = 0.45
    check('with a turn running the row moves to the figure Google states now and reads live (55% used)', await follows(55, true), `${j(neonRow())}; ${TURN_HINT}`)
    assist.neonLeft = 0.35
    check('a floor on it moves again while the same turn runs (65% used)', await follows(65, true), `${j(neonRow())}; ${TURN_HINT}`)
    await Bun.sleep(FLOOR_MS + 100)
    assist.neonLeft = 0.2
    check('the turn\'s end reads once more and the row rests on that figure (80% used)', await follows(80, false), `${j(neonRow())}; ${TURN_HINT}`)
    const rested = assist.rosterReads
    await Bun.sleep(2 * FLOOR_MS + 300)
    liveEvent()
    check('two floors at rest, the window has asked Google nothing more', await asksNothing(rested), `${assist.rosterReads - rested} roster reads at rest; ${TURN_HINT}`)
  } finally {
    through.unmount()
  }
  check('the cockpit gone, no listener is left on the session', !owner.providerUsageMeterShown() && turn.listeners.size === 0, `${j({ shown: owner.providerUsageMeterShown(), listeners: turn.listeners.size })}; ${TURN_HINT}`)
  delete process.env.MERCURY_USAGE_POLL_MS
  assist.neonLeft = 0.5
  focusGeminiSession()
  await planQuota.refreshGeminiPlanQuota({ reason: 'operator' })

  console.log('── six Gemini models used this session, and the pane shrinks under a growing composer (178×40)')
  usageFacts.modelSpend = SIX.map(([model], index) => spendRow(model, Date.now() - index * 10_000))
  const short = await mountCockpit(178, 40)
  try {
    await waitFor(() => modelNames(usageCard(short)).length === SIX.length, 4000)
    const whole = usageCard(short)
    save('rail-178x40-six-models', short)
    console.log(whole.map(text => `    ${text}`).join('\n'))
    check('with room every model this session used is drawn, the session\'s own first and the rest by last use', j(modelNames(whole)) === j(SIX.map(([, name]) => name)), `${j(modelNames(whole))}; ${RAIL_HINT}`)
    const forms: string[] = []
    const torn: string[] = []
    for (let composerRows = 3; composerRows <= 36; composerRows++) {
      short.resize(cockpit(composerRows), 178, 40)
      await settled(short)
      const card = usageCard(short)
      const shown = modelNames(card)
      const form = card.length === 0 ? 'absent' : card.some(text => /\bspend\b/.test(text)) ? 'spend' : String(shown.length)
      if (forms.at(-1) !== form) {
        forms.push(form)
        if (form === '3') save('rail-178x40-three-fit', short)
        if (form === 'spend') save('rail-178x40-spend-fits', short)
      }
      if (j(shown) !== j(SIX.slice(0, shown.length).map(([, name]) => name)) || shown.some(name => !new RegExp(`^\\s*${BAR} \\d+% `).test(meterUnder(card, name)))) torn.push(`composer ${composerRows}: ${card.join(' | ')}`)
    }
    console.log(`    forms as the pane shrinks: ${forms.join(' → ')}`)
    check('as the pane shrinks the card keeps the session\'s model and lets the least recently used go first, a whole pair at a time', torn.length === 0, `${torn.join(' ;; ')}; ${FIT_HINT}`)
    check('the card is never absent where the 1.1.1 card stood: under one model it is the spend row, and only then nothing', j(forms) === j(['6', '5', '4', '3', '2', '1', 'spend', 'absent']), `${forms.join(' → ')}; ${FIT_HINT}`)

    console.log('── Google reports no quota for the session\'s own model')
    short.resize(cockpit(3), 178, 40)
    usageFacts.modelSpend = [spendRow(NEON, Date.now() - 30_000), spendRow(CARBON, Date.now() - 60_000)]
    assist.neonReported = false
    await owner.refreshProviderUsage('gemini', { reason: 'operator' })
    await waitFor(() => usageCard(short).some(text => text.trim() === 'no quota reported'), 8000)
    const card = usageCard(short)
    save('rail-178x40-unreported', short)
    console.log(card.map(text => `    ${text}`).join('\n'))
    const namedAt = card.findIndex(text => text.trim() === NEON)
    check('the session\'s model is still named first and says no quota is reported for it, in the words /usage uses; the used model\'s meter stands under its own name', namedAt >= 0 && card[namedAt + 1]?.trim() === 'no quota reported' && card.findIndex(text => text.trim() === 'Gemini 4 Carbon (High)') === namedAt + 2 && new RegExp(`^\\s*${BAR} 60% `).test(meterUnder(card, 'Gemini 4 Carbon (High)')) && planQuota.geminiPlanQuotaUnreportedWords(NEON) === `${NEON}: no quota reported for this model`, `${card.join(' | ')}; geminiPlanSessionWindows in src/models/roads/gemini/geminiPlanQuota.ts must lead with the session\'s unreported model, and buildVitalsModel must paint GEMINI_PLAN_QUOTA_UNREPORTED under its name`)
    const openers = (): string => j(getHelmRows('vitals').filter(entry => entry.kind === 'command' && entry.command === '/usage' && entry.label.startsWith('usage:plan-quota')).map(entry => entry.label))
    const withRoom = openers()
    let alone: string[] = []
    for (let composerRows = 4; composerRows <= 36 && alone.length === 0; composerRows++) {
      short.resize(cockpit(composerRows), 178, 40)
      await settled(short)
      const shrunk = usageCard(short)
      if (shrunk.some(text => text.trim() === 'no quota reported') && modelNames(shrunk).length === 0) alone = shrunk
    }
    save('rail-178x40-unreported-alone', short)
    console.log(alone.map(text => `    ${text}`).join('\n'))
    check('the unreported pair is a row of the rail that opens /usage, as the spend row it stands for was: beside the used model\'s meter, and when the pane holds that pair alone', withRoom === j([`usage:plan-quota-unreported:${NEON}`, 'usage:plan-quota:gemini-4-carbon-high']) && alone.length > 0 && openers() === j([`usage:plan-quota-unreported:${NEON}`]), `${withRoom} then ${openers()} on ${alone.join(' | ')}; ${RAIL_HINT}`)
  } finally {
    short.unmount()
  }

  console.log('── a key lane has no plan quota: its card is as it was')
  const readsBeforeKey = assist.rosterReads
  accounts.disconnectGeminiPlan()
  process.env.GEMINI_API_KEY = 'AIza-fixture-key-not-real'
  catalogue.__resetGeminiCatalogueForTest()
  limits.resetLimitsForCredentialSwitch()
  const keyed = await mountCockpit(178, 51)
  try {
    await waitFor(() => usageCard(keyed).some(text => /\bspend\b/.test(text)), 4000)
    const card = usageCard(keyed)
    save('rail-178x51-key', keyed)
    console.log(card.map(text => `    ${text}`).join('\n'))
    check('with a key as the active source the card keeps its spend row, draws no meter and asks the roster nothing', accounts.resolveGeminiAccount()?.kind === 'api-key' && card.some(text => text.trim() === 'spend none yet') && !new RegExp(BAR).test(card.join('\n')) && assist.rosterReads === readsBeforeKey, `${j({ kind: accounts.resolveGeminiAccount()?.kind, card, rosterReads: assist.rosterReads - readsBeforeKey })}; ${RAIL_HINT}`)
    focusGeminiSession(liveSeat)
    liveEvent(true)
    await Bun.sleep(150)
    liveEvent(false)
    check('a turn on the key lane asks the roster nothing either', assist.rosterReads === readsBeforeKey, `${assist.rosterReads - readsBeforeKey} roster reads; refreshGeminiPlanQuota (src/models/roads/gemini/geminiPlanQuota.ts) reads for the plan sign-in alone`)
  } finally {
    keyed.unmount()
  }
  check('no request left the loopback stand-ins', escaped.length === 0, j(escaped))
} finally {
  releaseFocusedSessionConnector()
  googleServer.stop(true)
  assistServer.stop(true)
  globalThis.fetch = loopbackFetch
}
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'} prove-gemini-plan-rail-meter (${checks} checks, ${failures} failed)`)
await releaseScratchHome(HOME)
process.exit(failures === 0 ? 0 : 1)
