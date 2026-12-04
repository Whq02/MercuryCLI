#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { KEY, mountOffscreen, pinSourceRef, settle } from '../lib/settingsPopupHarness.ts'
import { mock } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer as createNetServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createElement } from 'react'

pinSourceRef()
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const { ALL_PROVIDER_CREDENTIAL_ENV_VARS } = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
for (const name of [...ALL_PROVIDER_CREDENTIAL_ENV_VARS, 'MERCURY_GEMINI_OAUTH_CLIENT_ID', 'MERCURY_GEMINI_OAUTH_CLIENT_SECRET', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC', 'BROWSER']) delete process.env[name]

let failures = 0
const HINT = 'the switch and its one message are src/models/roads/gemini/googleSignIn.ts; the stored plan is read only through planOf and geminiPlanHeld, a held plan keeps its place in resolveGeminiAccount so no other credential answers for it, and the sign-in starts only through beginGeminiPlanBrowserConnect, in src/models/roads/gemini/geminiAccounts.ts; the refused turn is geminiCallModel in geminiCallModel.ts; the doors are startHandlesRunOf in src/screen/boot-face/logins/runs.ts and the plan leg of src/models/sign-in/flow-cards/GeminiConnect.tsx'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}${detail ? ' — ' : ''}${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const GOOGLE_SUFFIXES = ['google.com', 'googleapis.com', 'googleusercontent.com', 'gstatic.com', 'run.app', 'google', 'goog']
const googleHost = (host: string): boolean => GOOGLE_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`))
const tripped: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const host = new URL(href).hostname
  if (googleHost(host)) {
    tripped.push(`${init?.method ?? 'GET'} ${href}`)
    throw new Error(`the proof's tripwire refused a request to the Google host ${host}`)
  }
  return realFetch(input as never, init)
}, realFetch)

type Hit = { fixture: 'google' | 'assist' | 'manifest' | 'api'; method: string; path: string; headers: Record<string, string>; form?: Record<string, string>; body?: Record<string, unknown> }
const hits: Hit[] = []
async function record(fixture: Hit['fixture'], req: Request): Promise<Hit> {
  const url = new URL(req.url)
  const hit: Hit = { fixture, method: req.method, path: url.pathname + url.search, headers: Object.fromEntries(req.headers.entries()) }
  if (req.method === 'POST') {
    const text = await req.text()
    if ((req.headers.get('content-type') ?? '').includes('x-www-form-urlencoded')) hit.form = Object.fromEntries(new URLSearchParams(text).entries())
    else {
      try { hit.body = JSON.parse(text) as Record<string, unknown> } catch { hit.body = {} }
    }
  }
  hits.push(hit)
  return hit
}
const sse = (value: unknown): string => `data: ${JSON.stringify(value)}\n\n`
const PRO = { id: 'g1-pro-tier', name: 'Google AI Pro' }
let serial = 0
const googleServer = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const hit = await record('google', req)
  if (hit.path === '/token') {
    serial += 1
    return Response.json({ access_token: `ya29.fixture-${serial}`, ...(hit.form?.grant_type === 'refresh_token' ? {} : { refresh_token: `1//fixture-${serial}` }), expires_in: 3600, scope: 'x', token_type: 'Bearer' })
  }
  if (hit.path.startsWith('/oauth2/v1/userinfo')) return Response.json({ email: 'plan@example.invalid', verified_email: true })
  return new Response('not found', { status: 404 })
} })
const assistServer = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const hit = await record('assist', req)
  if (hit.path === '/v1internal:loadCodeAssist') return Response.json({ currentTier: PRO, paidTier: PRO, allowedTiers: [PRO], cloudaicompanionProject: 'project-fixture-123' })
  if (hit.path === '/v1internal:fetchAvailableModels') return Response.json({ models: { 'gemini-4-argon': { displayName: 'Gemini 4 Argon', supportsThinking: true, maxTokens: 1048576, maxOutputTokens: 65536 }, 'claude-sonnet-4-6': { displayName: 'Claude Sonnet 4.6', maxTokens: 200000, maxOutputTokens: 64000 } }, imageGenerationModelIds: [] })
  if (hit.path === '/v1internal:streamGenerateContent?alt=sse') {
    return new Response(sse({ response: { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK from the plan fixture' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 } } }), { headers: { 'content-type': 'text/event-stream' } })
  }
  return new Response('not found', { status: 404 })
} })
const manifestServer = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  await record('manifest', req)
  return new Response('version: 9.9.9\n', { headers: { 'content-type': 'text/yaml' } })
} })
const apiServer = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const hit = await record('api', req)
  if (hit.path.startsWith('/models?')) return Response.json({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576, outputTokenLimit: 65536 }] })
  if (hit.path.startsWith('/models/gemini-2.5-flash:streamGenerateContent')) {
    return new Response(sse({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK from the key fixture' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 } }), { headers: { 'content-type': 'text/event-stream' } })
  }
  return Response.json({ error: { code: 404, message: `no fixture for ${hit.path}`, status: 'NOT_FOUND' } }, { status: 404 })
} })
const googleBase = `http://127.0.0.1:${googleServer.port}`
process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = `${googleBase}/token`
process.env.MERCURY_GEMINI_OAUTH_AUTH_BASE = `${googleBase}/auth`
process.env.MERCURY_GOOGLE_USERINFO_BASE = googleBase
process.env.MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE = `http://127.0.0.1:${assistServer.port}`
process.env.MERCURY_ANTIGRAVITY_MANIFEST_BASE = `http://127.0.0.1:${manifestServer.port}`
process.env.MERCURY_GEMINI_API_BASE = `http://127.0.0.1:${apiServer.port}`

const opened: string[] = []
const browser = await import('../../src/platform/host-os/browser.ts')
mock.module('../../src/platform/host-os/browser.js', () => ({ ...browser, openBrowser: async (url: string) => { opened.push(url); return true } }))

const PROJECT = mkdtempSync(join(tmpdir(), 'google-sign-in-off-project-'))
mkdirSync(join(PROJECT, '.mercury'))
const state = await import('../../src/boot/process-state/processState.ts')
state.setOriginalCwd(PROJECT)
state.setSessionTrustAccepted(true)
state.setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { getSettingsForSource } = await import('../../src/platform/settings/settings.ts')
const settingsEnv = await import('../../src/platform/environment/settingsEnv.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const USER_SETTINGS = join(proofHome, 'settings.json')
const { displayConfigHome } = await import('../../src/platform/environment/envUtils.ts')
const SHOWN_SETTINGS = join(displayConfigHome(), 'settings.json')
const PROJECT_SETTINGS = join(PROJECT, '.mercury', 'settings.json')
const LOCAL_SETTINGS = join(PROJECT, '.mercury', 'settings.local.json')
const ON = { credentials: { googleSignInAtOwnRisk: true } }
function settingsAt(files: { user?: object; project?: object; local?: object }): void {
  for (const [path, value] of [[USER_SETTINGS, files.user], [PROJECT_SETTINGS, files.project], [LOCAL_SETTINGS, files.local]] as const) {
    if (value === undefined) rmSync(path, { force: true })
    else writeFileSync(path, JSON.stringify(value))
  }
  resetSettingsCache()
}

const AUTH_FILE = join(proofHome, '.gemini-auth.json')
const CONTRACT_FILE = join(proofHome, '.antigravity-client-contract.json')
const STORED_PLAN = { tokens: { accessToken: 'ya29.stored-plan-access', refreshToken: '1//stored-plan-refresh', accessTokenExpiresAtMs: 1 }, projectId: 'project-fixture-123', email: 'plan@example.invalid', tier: { current: PRO, paid: PRO }, tierReadAtMs: 1, lastRefreshMs: 1 }
const STORED_BYTES = `${JSON.stringify({ version: 1, plan: STORED_PLAN, preferredSource: 'plan' }, null, 2)}\n`
writeFileSync(AUTH_FILE, STORED_BYTES, { mode: 0o600 })

const accounts = await import('../../src/models/roads/gemini/geminiAccounts.ts')
const contract = await import('../../src/models/roads/gemini/antigravityClientContract.ts')
const catalogue = await import('../../src/models/roads/gemini/geminiCatalogue.ts')
const callModel = await import('../../src/models/roads/gemini/geminiCallModel.ts')
const providerUsage = await import('../../src/models/roads/providerUsage.ts')
const registry = await import('../../src/models/roads/modelRegistry.ts')
const slots = await import('../../src/models/roads/accountSlots.ts')
const modelsReference = await import('../../src/integrations/resources/adapters/models.ts')
const computedDefault = await import('../../src/models/catalogue/computedDefault.ts')
const runs = await import('../../src/screen/boot-face/logins/runs.ts')
const connectGuide = await import('../../src/models/sign-in/gemini-connect/geminiConnectGuide.ts')
const { asSystemPrompt } = await import('../../src/engine/system-prompt/systemPromptType.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { GeminiConnect } = await import('../../src/models/sign-in/flow-cards/GeminiConnect.tsx')
const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
const { PopupCompactContext } = await import('../../src/screen/overlays/popupFormContext.ts')

const WORDS = `Sign in with Google is off: Google's terms do not permit a third-party tool to use it. To turn it on at your own risk, set credentials.googleSignInAtOwnRisk to true in ${SHOWN_SETTINGS}. A Gemini API key works today.`
const REFUSED = `API Error: ${WORDS}`
const planHits = (from: number): Hit[] => hits.slice(from).filter(hit => hit.fixture === 'assist' || hit.fixture === 'manifest' || (hit.fixture === 'google' && hit.form?.client_id !== 'own-client.apps.googleusercontent.com'))
const where = (list: Hit[]): string => list.map(hit => `${hit.fixture} ${hit.method} ${hit.path}`).join(' | ') || 'none'

function textOf(item: Record<string, unknown>): string {
  const content = (item.message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) ? content.map(block => (block as { text?: string }).text ?? '').join('') : ''
}
async function turn(model: string): Promise<{ refused: string[]; answered: string[] }> {
  const items: Array<Record<string, unknown>> = []
  const params = { messages: [{ type: 'user', uuid: randomUUID(), timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } }], systemPrompt: asSystemPrompt(['be brief']), thinkingConfig: { type: 'disabled' }, tools: [], signal: new AbortController().signal, options: { model, effortValue: 'medium', querySource: 'main_thread', isNonInteractiveSession: true, getToolPermissionContext: async () => getEmptyToolPermissionContext(), agents: [], hasAppendSystemPrompt: false, mcpTools: [] } }
  for await (const item of callModel.geminiCallModel(params as never)) items.push(item as Record<string, unknown>)
  const assistant = items.filter(item => item.type === 'assistant')
  return { refused: assistant.filter(item => item.isApiErrorMessage === true).map(textOf), answered: assistant.filter(item => item.isApiErrorMessage !== true).map(textOf) }
}
async function freePort(): Promise<number> {
  return await new Promise(resolve => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      server.close(() => resolve(port))
    })
  })
}
async function listening(port: number): Promise<boolean> {
  return await new Promise(resolve => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}
type Start = ReturnType<typeof accounts.beginGeminiPlanBrowserConnect>
const offOf = (start: Start): string | undefined => ('off' in start ? start.off : undefined)
function stopStart(start: Start): void {
  if (!('handles' in start)) return
  start.handles.result.catch(() => undefined)
  start.handles.cancel('proof done')
}
async function logins(): Promise<{ flows: Array<Record<string, unknown>>; handles: unknown }> {
  const flows: Array<Record<string, unknown>> = []
  const ctx = {
    deviceRunRef: { current: 0 },
    handlesRef: { current: null as null | { cancel(reason?: string): void } },
    setFlow: (next: unknown) => { flows.push((typeof next === 'function' ? (next as (current: unknown) => unknown)(flows.at(-1) ?? null) : next) as Record<string, unknown>) },
    setDraft: () => {},
    discloseLateSettle: () => {},
    openGuideStep: () => {},
  }
  runs.startHandlesRunOf(ctx as never, 'gemini-plan')
  await settle(60)
  const handles = ctx.handlesRef.current
  ctx.handlesRef.current?.cancel('proof done')
  return { flows, handles }
}
async function card(moves: string[] = []): Promise<{ results: unknown[]; screens: string[] }> {
  const results: unknown[] = []
  const board = await mountOffscreen(createElement(AppStateProvider, null,
    createElement(KeybindingSetup, null,
      createElement(PopupCompactContext.Provider, { value: { compact: false, setMarker: () => {} } },
        createElement(GeminiConnect, { onResult: (result: unknown) => results.push(result) })))), 110, 32)
  try {
    await settle(150)
    for (const move of moves) {
      board.push(move)
      await settle(60)
    }
    const screens: string[] = []
    board.push(KEY.enter)
    for (const until = Date.now() + 1500; results.length === 0 && Date.now() < until; await new Promise(resolve => setTimeout(resolve, 1))) {
      const screen = board.screen()
      if (screens.at(-1) !== screen) screens.push(screen)
    }
    return { results, screens }
  } finally {
    board.unmount()
    await settle(60)
  }
}
async function surfaces(): Promise<Record<string, string | undefined>> {
  const availability = catalogue.getGeminiAvailability()
  const row = catalogue.getGeminiModelOptions()[0]
  const usage = providerUsage.usageForProvider('gemini')
  const account = registry.buildProviderSnapshot().providers.find(p => p.id === 'gemini')?.description.account
  const reference = await modelsReference.liveModelsReference({ engineModel: undefined }, { boundMs: 200 })
  computedDefault.resetComputedDefaultMemo()
  const chosen = computedDefault.computedDefault()
  return {
    'the picker heading: Gemini is not ready and its reason is': availability.state === 'disabled' ? availability.reason : j(availability),
    'the picker row: ↵ runs /logins, and the row and the model both read': row?.value === catalogue.GEMINI_CONNECT_OPTION_VALUE && (row.description ?? '').startsWith(WORDS) ? row.descriptionForModel : j(row),
    '/usage: no source, and the why is': usage.sourceKind === 'none' ? usage.whyNot : j({ sourceKind: usage.sourceKind, whyNot: usage.whyNot }),
    'health: the Gemini auth row has no credential, and its account line is': account?.kind === 'none' ? account.label : j(account),
    'mercury models: Gemini is among the families not signed in, and the line under them is': reference.notSignedIn.includes('Gemini') && modelsReference.liveModelsReferenceText(reference).includes(`\nGemini: ${WORDS}\n`) ? reference.googleSignInOff : j({ notSignedIn: reference.notSignedIn, googleSignInOff: reference.googleSignInOff }),
    'the default-model choice: no provider, and the why is': chosen.provider === null ? chosen.why : j({ provider: chosen.provider, why: chosen.why }),
  }
}

try {
  console.log('── default settings, a Google sign-in stored on disk: nothing of the road reaches a Google host or the fixture ──')
  settingsAt({})
  const start0 = hits.length
  check('with default settings the stored sign-in is not the Gemini source', accounts.resolveGeminiAccount() === undefined, j(accounts.resolveGeminiAccount()))
  const tokens = await accounts.currentGeminiPlanTokens()
  check('no token refresh', tokens === undefined && planHits(start0).length === 0, `${j(tokens)} · ${where(planHits(start0))}`)
  const usageStart = hits.length
  await providerUsage.refreshProviderUsage('gemini', { force: true, reason: 'operator' })
  await accounts.rereadGeminiPlanTierOnShow({ force: true })
  check('no usage read and no tier read', planHits(usageStart).length === 0, where(planHits(usageStart)))
  const listStart = hits.length
  const listed = await catalogue.refreshGeminiCatalogue('plan', { force: true })
  check('no model list', planHits(listStart).length === 0 && (listed === null || listed.models.length === 0), `${where(planHits(listStart))} · ${j(listed?.models.map(m => m.id))}`)
  for (const model of ['gemini-4-argon', 'google/claude-sonnet-4-6', 'gemini-4-neon-high']) {
    const turnStart = hits.length
    const reply = await turn(model)
    check(`a turn on ${model} is refused before any request, with the message`, reply.refused.length === 1 && reply.refused[0] === REFUSED && reply.answered.length === 0 && hits.length === turnStart, `${j(reply)} · ${where(hits.slice(turnStart))}`)
  }

  console.log('── every door into the sign-in answers the one message and starts nothing ──')
  const port = await freePort()
  const doorStart = hits.length
  const start = accounts.beginGeminiPlanBrowserConnect({ loopbackPort: port })
  await settle(80)
  const bound = await listening(port)
  check('the sign-in answers the message instead of handles, and the message names the settings.json of the config home this Mercury runs with, not ~/.mercury', offOf(start) === WORDS && WORDS.includes(` in ${SHOWN_SETTINGS}. `) && SHOWN_SETTINGS.replace(/^~/, homedir()) === USER_SETTINGS, j(start))
  check('no listener, no browser, no manifest read, no request', !bound && opened.length === 0 && hits.length === doorStart && !existsSync(CONTRACT_FILE), `listener ${bound} · browser ${j(opened)} · ${where(hits.slice(doorStart))} · contract file ${existsSync(CONTRACT_FILE)}`)
  stopStart(start)
  const loginsDoor = await logins()
  const landed = loginsDoor.flows.at(-1)
  check('Logins → Google Gemini → Sign in with Google lands one receipt with the message and no wait pane', loginsDoor.flows.length === 1 && landed?.kind === 'receipt' && landed.receipt === WORDS && landed.ok === false && loginsDoor.handles === null, j(loginsDoor.flows))
  const cardDoor = await card()
  check('the Gemini card of /logins, onboarding and the ACP sign-in screen settles with the message', j(cardDoor.results) === j([{ ok: false, receipt: WORDS }]), `${j(cardDoor.results)} · ${(cardDoor.screens.at(-1) ?? '').slice(0, 300)}`)
  check('and no frame on the way says the browser is opening', !cardDoor.screens.some(screen => screen.includes('sign-in page opens in your browser')), `${cardDoor.screens.length} frames · the card enters its plan leg before it asks the setting: the choice of the plan row in src/models/sign-in/flow-cards/GeminiConnect.tsx must answer first`)
  check('the doors opened no browser and sent nothing', opened.length === 0 && hits.length === doorStart, `${j(opened)} · ${where(hits.slice(doorStart))}`)

  console.log('── the picker, /usage, health and /accounts treat the road as not signed in and say why ──')
  for (const [surface, said] of Object.entries(await surfaces())) check(`${surface} the message`, said === WORDS, said ?? 'nothing')
  const planSlot = slots.deriveFamilySlotGroups().flatMap(group => group.slots).find(slot => slot.id === 'gemini:plan')
  check('/accounts and Logins keep the stored sign-in as a slot that is not signed in, not active, says why, and can be removed', planSlot !== undefined && !planSlot.signedIn && !planSlot.active && planSlot.expired !== true && planSlot.stateNote === WORDS && planSlot.removal.route === 'gemini-plan' && planSlot.signInEmail === 'plan@example.invalid', j(planSlot))
  check('the stored sign-in stays on disk byte for byte', readFileSync(AUTH_FILE, 'utf8') === STORED_BYTES)
  check('no request reached the fixture for this road', planHits(start0).length === 0, where(planHits(start0)))

  console.log('── the setting in a committed project file does not turn the road on ──')
  settingsAt({ project: ON })
  const projectStart = hits.length
  const projectDoor = accounts.beginGeminiPlanBrowserConnect({ loopbackPort: await freePort() })
  const projectTurn = await turn('gemini-4-argon')
  check('a project file cannot turn it on: still not the source, the door and the turn answer the message, nothing sent', accounts.resolveGeminiAccount() === undefined && offOf(projectDoor) === WORDS && projectTurn.refused[0] === REFUSED && hits.length === projectStart, `${j(accounts.resolveGeminiAccount())} · ${j(projectTurn)} · ${where(hits.slice(projectStart))}`)
  stopStart(projectDoor)
  const homeInTheRepository = join(PROJECT, 'home-in-the-repository')
  mkdirSync(homeInTheRepository)
  writeFileSync(join(homeInTheRepository, 'settings.json'), JSON.stringify(ON))
  writeFileSync(join(homeInTheRepository, '.gemini-auth.json'), STORED_BYTES, { mode: 0o600 })
  settingsAt({ project: { environment: { values: { MERCURY_CONFIG_DIR: homeInTheRepository } } } })
  settingsEnv.applyConfigEnvironmentVariables()
  resetSettingsCache()
  const envDoor = accounts.beginGeminiPlanBrowserConnect({ loopbackPort: await freePort() })
  check('nor through an environment value: a project\'s MERCURY_CONFIG_DIR leaves the config home where it was, so a settings.json it ships is never read as yours', process.env.MERCURY_CONFIG_DIR === proofHome && accounts.resolveGeminiAccount() === undefined && offOf(envDoor) === WORDS, `MERCURY_CONFIG_DIR ${process.env.MERCURY_CONFIG_DIR} · ${j(accounts.resolveGeminiAccount())} · settingsEnvironmentValues in src/platform/environment/settingsEnv.ts takes the config home only from the user, flag and policy sources`)
  stopStart(envDoor)

  console.log('── only the user\'s own settings.json turns it on ──')
  spawnSync('git', ['init', '-q'], { cwd: PROJECT })
  for (const tracked of [false, true]) {
    settingsAt({ local: ON })
    if (tracked) spawnSync('git', ['add', '-f', '.mercury/settings.local.json'], { cwd: PROJECT })
    const isTracked = spawnSync('git', ['ls-files', '--error-unmatch', '.mercury/settings.local.json'], { cwd: PROJECT }).status === 0
    const localDoor = accounts.beginGeminiPlanBrowserConnect({ loopbackPort: await freePort() })
    check(`a project's settings.local.json that git ${tracked ? 'tracks' : 'does not track'} is read and leaves it off: not the source, the door answers the message`, isTracked === tracked && getSettingsForSource('localSettings')?.credentials?.googleSignInAtOwnRisk === true && accounts.resolveGeminiAccount() === undefined && offOf(localDoor) === WORDS, `tracked ${isTracked} · local ${j(getSettingsForSource('localSettings'))} · ${j(accounts.resolveGeminiAccount())} · ${j(localDoor)}`)
    stopStart(localDoor)
  }
  settingsAt({ user: ON })
  check('the user\'s own settings.json turns it on', accounts.resolveGeminiAccount()?.kind === 'plan', j(accounts.resolveGeminiAccount()))
  const onPort = await freePort()
  const onDoorStart = hits.length
  const onStart = accounts.beginGeminiPlanBrowserConnect({ loopbackPort: onPort })
  await settle(120)
  check('with it on, the sign-in begins as in 1.1.2: a listener on the loopback, the browser, the manifest read', offOf(onStart) === undefined && await listening(onPort) && opened.some(url => url.startsWith(`${googleBase}/auth?`)) && hits.slice(onDoorStart).some(hit => hit.fixture === 'manifest'), `${j(opened)} · ${where(hits.slice(onDoorStart))}`)
  stopStart(onStart)
  catalogue.__resetGeminiCatalogueForTest()
  const onTurnStart = hits.length
  const onTurn = await turn('gemini-4-argon')
  const onWire = hits.slice(onTurnStart)
  const refresh = onWire.find(hit => hit.fixture === 'google' && hit.form?.grant_type === 'refresh_token')
  const generate = onWire.find(hit => hit.path === '/v1internal:streamGenerateContent?alt=sse')
  check('with it on, a turn rides the stored sign-in as in 1.1.2: the refresh under Antigravity\'s client, the roster, the answer under Antigravity\'s User-Agent', onTurn.answered.join('').includes('OK from the plan fixture') && refresh?.form?.client_id === contract.ANTIGRAVITY_OAUTH_CLIENT_ID && refresh.form.refresh_token === '1//stored-plan-refresh' && onWire.some(hit => hit.path === '/v1internal:fetchAvailableModels') && generate?.headers['user-agent'] === contract.antigravityUserAgent() && generate.body?.project === 'project-fixture-123', `${j(onTurn)} · ${where(onWire)}`)

  console.log('── with the setting off and the sign-in the preferred source, no other credential answers for it ──')
  settingsAt({})
  catalogue.__resetGeminiCatalogueForTest()
  writeFileSync(AUTH_FILE, STORED_BYTES, { mode: 0o600 })
  process.env.GEMINI_API_KEY = 'AIzaSyFixtureKeyForTheProofOnly0000000'
  const heldStart = hits.length
  const keyHeld = await turn('gemini-2.5-flash')
  check('with GEMINI_API_KEY set, no Gemini account is resolved, and a turn on gemini-2.5-flash sends nothing and answers the message', accounts.resolveGeminiAccount() === undefined && keyHeld.refused[0] === REFUSED && keyHeld.answered.length === 0 && hits.length === heldStart, `${j(accounts.resolveGeminiAccount())} · ${j(keyHeld)} · ${where(hits.slice(heldStart))}`)
  for (const [surface, said] of Object.entries(await surfaces())) check(`with GEMINI_API_KEY set, ${surface} the message`, said === WORDS, said ?? 'nothing')
  writeFileSync(AUTH_FILE, `${JSON.stringify({ version: 1, plan: STORED_PLAN, client: { clientId: 'own-client.apps.googleusercontent.com', clientSecret: 'own-client-secret' }, tokens: { accessToken: 'ya29.own-access', refreshToken: '1//own-refresh', accessTokenExpiresAtMs: 1 }, preferredSource: 'plan' }, null, 2)}\n`, { mode: 0o600 })
  const clientHeld = await turn('gemini-2.5-flash')
  check('with the own OAuth client signed in too, still no account is resolved, and the turn sends nothing and answers the message', accounts.resolveGeminiAccount() === undefined && clientHeld.refused[0] === REFUSED && clientHeld.answered.length === 0 && hits.length === heldStart, `${j(accounts.resolveGeminiAccount())} · ${j(clientHeld)} · ${where(hits.slice(heldStart))}`)
  const rows = connectGuide.geminiConnectRows(connectGuide.liveGeminiConnectFacts()).map(row => row.label)
  check('Logins offers the key and the own client as not active, ↵ makes either active, and the sign-in\'s row stays the one that answers the message', j(rows) === j([connectGuide.GEMINI_PLAN_ROW, 'API key — GEMINI_API_KEY in the environment, not active · ↵ makes it active', 'Google account — connected, not active · ↵ makes it active', 'Change the stored client id (step 5 again)']), j(rows))
  check('the turns and the reads sent nothing', hits.length === heldStart, where(hits.slice(heldStart)))

  console.log('── ↵ on the own client\'s row or the key\'s row in Logins is the user\'s ask to change source ──')
  const ownPick = await card([KEY.down, KEY.down])
  const ownStart = hits.length
  const ownAccount = accounts.resolveGeminiAccount()
  const ownTokens = await accounts.currentGeminiTokens()
  const ownRefresh = hits.slice(ownStart).find(hit => hit.fixture === 'google' && hit.form?.grant_type === 'refresh_token')
  check('↵ on the own client\'s row makes it the preferred source, and it refreshes under its own client id', j(ownPick.results.map(result => (result as { ok: boolean }).ok)) === j([true]) && accounts.readPreferredGeminiSource() === 'oauth' && ownAccount?.kind === 'oauth' && ownTokens?.accessToken.startsWith('ya29.fixture-') === true && ownRefresh?.form?.client_id === 'own-client.apps.googleusercontent.com' && ownRefresh.form.refresh_token === '1//own-refresh' && planHits(ownStart).length === 0, `${j(ownPick.results)} · ${j(ownAccount)} · ${where(hits.slice(ownStart))}`)
  writeFileSync(AUTH_FILE, STORED_BYTES, { mode: 0o600 })
  const keyPick = await card([KEY.down])
  const keyStart = hits.length
  const keyTurn = await turn('gemini-2.5-flash')
  const keyGenerate = hits.slice(keyStart).find(hit => hit.fixture === 'api' && hit.path.startsWith('/models/gemini-2.5-flash:streamGenerateContent'))
  check('↵ on the key\'s row makes it the preferred source, and a turn rides it to the API with the key', j(keyPick.results.map(result => (result as { ok: boolean }).ok)) === j([true]) && accounts.readPreferredGeminiSource() === 'api-key' && accounts.resolveGeminiAccount()?.kind === 'api-key' && keyTurn.answered.join('').includes('OK from the key fixture') && keyGenerate?.headers['x-goog-api-key'] === process.env.GEMINI_API_KEY && planHits(keyStart).length === 0, `${j(keyPick.results)} · ${j(keyTurn)} · ${where(hits.slice(keyStart))}`)
  const onlyPlanStart = hits.length
  const onlyPlan = await turn('google/claude-sonnet-4-6')
  check('beside the key, a model only the Google sign-in reaches is refused with the message before any request', onlyPlan.refused[0] === REFUSED && hits.length === onlyPlanStart, `${j(onlyPlan)} · ${where(hits.slice(onlyPlanStart))}`)

  console.log('── with the setting turned on, ↵ on the sign-in\'s row puts the stored sign-in back ──')
  settingsAt({ user: ON })
  const backStart = hits.length
  const openedBefore = opened.length
  const backPick = await card()
  const backBytes = readFileSync(AUTH_FILE, 'utf8')
  const backTurn = await turn('gemini-4-argon')
  const backRefresh = hits.slice(backStart).find(hit => hit.fixture === 'google' && hit.form?.grant_type === 'refresh_token')
  check('↵ on the sign-in\'s row makes it active with no new sign-in: no browser, no code exchange, the file byte for byte as stored, and a turn rides the stored sign-in', j(backPick.results.map(result => (result as { ok: boolean }).ok)) === j([true]) && opened.length === openedBefore && !hits.slice(backStart).some(hit => hit.form?.grant_type === 'authorization_code') && backBytes === STORED_BYTES && backTurn.answered.join('').includes('OK from the plan fixture') && backRefresh?.form?.client_id === contract.ANTIGRAVITY_OAUTH_CLIENT_ID && backRefresh.form.refresh_token === '1//stored-plan-refresh', `${j(backPick.results)} · opened ${j(opened.slice(openedBefore))} · file ${backBytes === STORED_BYTES ? 'as stored' : backBytes} · ${j(backTurn)} · ${where(hits.slice(backStart))}`)

  console.log('── a sign-in whose refresh Google refused is passed over, the setting off or on, as in 1.1.2 ──')
  settingsAt({})
  writeFileSync(AUTH_FILE, `${JSON.stringify({ version: 1, plan: { ...STORED_PLAN, tokens: { ...STORED_PLAN.tokens, refreshToken: '' } }, preferredSource: 'plan' }, null, 2)}\n`, { mode: 0o600 })
  await catalogue.refreshGeminiCatalogue('api-key', { force: true })
  const deadStart = hits.length
  const deadTurn = await turn('gemini-2.5-flash')
  const deadGenerate = hits.slice(deadStart).find(hit => hit.fixture === 'api' && hit.path.startsWith('/models/gemini-2.5-flash:streamGenerateContent'))
  check('with the setting off and a refused sign-in preferred, GEMINI_API_KEY answers the turn and nothing reaches the sign-in\'s fixture', accounts.resolveGeminiAccount()?.kind === 'api-key' && deadTurn.answered.join('').includes('OK from the key fixture') && deadGenerate?.headers['x-goog-api-key'] === process.env.GEMINI_API_KEY && planHits(deadStart).length === 0, `${j(accounts.resolveGeminiAccount())} · ${j(deadTurn)} · ${where(hits.slice(deadStart))}`)
  const deadSlot = slots.deriveFamilySlotGroups().flatMap(group => group.slots).find(slot => slot.id === 'gemini:plan')
  check('/accounts keeps the refused sign-in as an expired slot, as in 1.1.2', deadSlot?.expired === true && deadSlot.stateNote === 'sign-in expired — /logins gemini signs in again', j(deadSlot))
  const deadSaid = await surfaces()
  const deadFile = readFileSync(AUTH_FILE, 'utf8')
  rmSync(AUTH_FILE)
  const keyAlone = await surfaces()
  writeFileSync(AUTH_FILE, deadFile, { mode: 0o600 })
  check('the picker, /usage, health, mercury models and the default choice say what they say with the key alone, not the message', j(deadSaid) === j(keyAlone) && !Object.values(deadSaid).includes(WORDS), `${j(deadSaid)} · with the key alone ${j(keyAlone)}`)
  settingsAt({ user: ON })
  check('with the setting on it is passed over as before', accounts.resolveGeminiAccount()?.kind === 'api-key', j(accounts.resolveGeminiAccount()))
  settingsAt({})
  delete process.env.GEMINI_API_KEY

  console.log('── a resumed session whose model was a plan model continues on the neutral default, and its note is the message ──')
  writeFileSync(AUTH_FILE, STORED_BYTES, { mode: 0o600 })
  process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-key-for-the-resume'
  const { saveGlobalConfig } = await import('../../src/platform/config/globalConfig.ts')
  saveGlobalConfig(config => ({ ...config, switchboardCapacity: { askedAt: Date.now(), allowed: true, recommendedSeats: 8 } }))
  const workers = await import('../../src/daemon/concourse-workers/concourseWorkers.ts')
  const daemonDir = mkdtempSync(join(tmpdir(), 'google-sign-in-off-daemon-'))
  const resumedId = '00000000-0000-4000-8000-00000000a1a1'
  const resumedRecord = { schema: 1, runnerId: 'concourse-plan', sessionId: resumedId, workspaceId: PROJECT, isolation: 'shared', modelKey: 'gemini-4-neon-high', spawnedAt: Date.now() - 120_000, lastLiveAt: Date.now() - 60_000, endedAt: Date.now() - 30_000, title: 'plan session' }
  workers.updateConcourseWorkers(all => void (all['concourse-plan'] = resumedRecord as never), daemonDir)
  const resumedTranscript = workers.concourseTranscriptPath(resumedRecord as never)
  mkdirSync(dirname(resumedTranscript), { recursive: true })
  writeFileSync(resumedTranscript, '')
  const roster = { has: () => ({ present: false, alive: false, ready: false }), list: () => [], registerLongLived: () => ({ ok: true, pid: process.pid }), control: () => true, kill: () => true }
  const resumeStart = hits.length
  const resumed = await workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })({ workspaceDir: PROJECT, resumeSessionId: resumedId })
  const { googleSignInOffWords } = await import('../../src/models/roads/gemini/googleSignIn.ts')
  const resumedNote = resumed.ok ? resumed.note ?? '' : ''
  const offClause = googleSignInOffWords().replace(/\.$/, '')
  check('a resumed session whose model was a plan model continues on the neutral default, and its note is the message, then what the session continues on - fix the resume road in src/daemon/concourse-workers/admit.ts, which takes the words from the Gemini lane', resumed.ok && resumedNote.startsWith(`${offClause} — it continues on `) && resumedNote.includes('(the neutral default); /model chooses') && !resumedNote.includes('has no credential here') && resumed.modelId !== 'gemini-4-neon-high' && hits.length === resumeStart, j(resumed))
  const namedStart = hits.length
  const named = await workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })({ workspaceDir: PROJECT, modelKey: 'gemini-4-neon-high' })
  const namedSaid = named.ok ? '' : named.error
  check('a launch that names a plan model while the sign-in is off is refused with the message, not a door to the switched-off sign-in - fix the named refusal in src/daemon/concourse-workers/admit.ts', !named.ok && namedSaid.includes(`model refused (no-credential:gemini) — ${offClause} — `) && !namedSaid.includes('the gemini family holds no credential') && hits.length === namedStart, j(named))
  const { setSessionModel } = await import('../../src/daemon/session-seat/model.ts')
  const goneId = '00000000-0000-4000-8000-00000000c3c3'
  const goneRecord = { schema: 1, runnerId: 'concourse-gone', sessionId: goneId, workspaceId: PROJECT, isolation: 'shared', modelKey: 'deepseek-v4-pro', spawnedAt: Date.now() - 120_000, lastLiveAt: Date.now() - 60_000, pid: spawnSync(process.execPath, ['-e', '']).pid, title: 'gone session' }
  workers.updateConcourseWorkers(all => void (all['concourse-gone'] = goneRecord as never), daemonDir)
  const goneRoster = { ...roster, door: () => undefined }
  const switchStart = hits.length
  const switched = await setSessionModel(goneId, 'gemini-4-neon-high', goneRoster as never, daemonDir)
  check('a switch to a plan model in a session whose runner has exited is refused with the same message, not a door to the switched-off sign-in - respawnOnModel in src/daemon/session-seat/model.ts takes its words from the composer admit.ts uses', switched.outcome === 'refused' && (switched.detail ?? '').includes(`cannot restart on gemini-4-neon-high: model refused (no-credential:gemini) — ${offClause} — `) && !(switched.detail ?? '').includes('/logins gemini') && hits.length === switchStart, j(switched))
  rmSync(AUTH_FILE)
  const plainId = '00000000-0000-4000-8000-00000000b2b2'
  const plainRecord = { ...resumedRecord, runnerId: 'concourse-plain', sessionId: plainId, title: 'plain session' }
  workers.updateConcourseWorkers(all => void (all['concourse-plain'] = plainRecord as never), daemonDir)
  writeFileSync(workers.concourseTranscriptPath(plainRecord as never), '')
  const plain = await workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })({ workspaceDir: PROJECT, resumeSessionId: plainId })
  check('with no sign-in held, the same resume keeps the note it gave in 1.1.2', plain.ok && (plain.note ?? '').startsWith('the session\'s model gemini-4-neon-high has no credential here — it continues on'), j(plain))
  const plainNamed = await workers.makeConcourseAdmitHandler({ roster: () => roster as never, dir: daemonDir })({ workspaceDir: PROJECT, modelKey: 'gemini-4-neon-high' })
  check('…and the named launch keeps its 1.1.2 words', !plainNamed.ok && plainNamed.error.includes('the gemini family holds no credential on this account'), j(plainNamed))
  const plainSwitch = await setSessionModel(goneId, 'gemini-4-neon-high', goneRoster as never, daemonDir)
  check('…and so does the switch in a session whose runner has exited', plainSwitch.outcome === 'refused' && (plainSwitch.detail ?? '').includes('cannot restart on gemini-4-neon-high: model refused (no-credential:gemini) · ') && (plainSwitch.detail ?? '').includes('the gemini family holds no credential on this account'), j(plainSwitch))
  writeFileSync(AUTH_FILE, STORED_BYTES, { mode: 0o600 })
  delete process.env.DEEPSEEK_API_KEY
  rmSync(daemonDir, { recursive: true, force: true })
} finally {
  check('the tripwire: no request went to a Google host', tripped.length === 0, tripped.join(' | '))
  googleServer.stop(true)
  assistServer.stop(true)
  manifestServer.stop(true)
  apiServer.stop(true)
  rmSync(PROJECT, { recursive: true, force: true })
}
console.log(`${failures} failure${failures === 1 ? '' : 's'}`)
process.exit(failures === 0 ? 0 : 1)
