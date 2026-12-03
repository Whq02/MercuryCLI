#!/usr/bin/env bun
import { jest } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { headerFaults, outsideLook, ownerRuleFaults, pageFaults, rootVars, textOf, visitAsTab, visitUnderHost, type TabVisit } from '../lib/signInTab.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'
for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'MERCURY_OAUTH_TOKEN', 'MERCURY_HOME', 'MERCURY_AUTH_SCOPE_DIR', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'WINDSURF_API_KEY', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC']) delete process.env[key]
const HOME = mkdtempSync(join(tmpdir(), 'prove-sign-in-listeners-'))
process.env.MERCURY_CONFIG_DIR = HOME
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.BROWSER ||= '/usr/bin/true'

const FIX = "change the callback answers in src/platform/network/signInResultSlot.ts (the one door every listener answers through) or the page in src/platform/network/signInPage.ts; a road's own facts are in its listener: src/models/sign-in/oauth/auth-code-listener.ts with src/models/sign-in/oauth/index.ts, src/models/roads/devin/devinAccounts.ts, src/models/roads/gemini/geminiAccounts.ts, src/models/roads/openai/openaiAccounts.ts, src/models/roads/openrouter/openrouterAccounts.ts"
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail} | `}${FIX}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — a sign-in tab was never answered within 120s | ${FIX}`)
  process.exit(1)
}, 120_000)
watchdog.unref?.()
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
async function until(ready: () => boolean, ms = 4_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!ready() && Date.now() < deadline) await sleep(5)
  return ready()
}

const token = (claims: Record<string, unknown>): string => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const GRANTS: Record<string, unknown> = {
  '/v1/oauth/token': { access_token: 'anthropic-access-fixture', refresh_token: 'anthropic-refresh-fixture', expires_in: 3600, scope: 'user:profile user:inference', account: { uuid: 'account-fixture', email_address: 'alex@example.com' }, organization: { uuid: 'organization-fixture' } },
  '/auth/cli/token': { token: 'devin-session-fixture' },
  '/oauth/token': { id_token: token({ email: 'alex@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus', chatgpt_account_id: 'account-fixture' } }), access_token: token({ exp: 4102444800 }), refresh_token: 'openai-refresh-fixture' },
  '/google/token': { access_token: 'google-access-fixture', refresh_token: 'google-refresh-fixture', expires_in: 3600 },
  '/openrouter/auth/keys': { key: 'openrouter-key-fixture' },
}
const SECRETS = ['anthropic-access-fixture', 'anthropic-refresh-fixture', 'devin-session-fixture', 'openai-refresh-fixture', 'google-access-fixture', 'google-refresh-fixture', 'openrouter-key-fixture', 'account-fixture', 'organization-fixture']
const PROFILE = {
  account: { uuid: 'account-fixture', email: 'alex@example.com', display_name: 'Alex', created_at: '2025-01-01T00:00:00Z' },
  organization: { uuid: 'organization-fixture', organization_type: 'claude_max', rate_limit_tier: 'default_claude_max_5x', billing_type: 'stripe_subscription', subscription_created_at: '2025-01-01T00:00:00Z' },
}
type Gate = { started: Promise<boolean>; release: () => void }
const endpoint = { refuses: false, empty: false, noRefresh: false, asked: 0, gate: null as null | { begun: () => void; released: Promise<void> }, roles: null as null | Promise<void>, rolesAsked: 0 }
function hold(): Gate {
  let begun!: () => void
  let release!: () => void
  const started = new Promise<void>(resolve => { begun = resolve })
  const released = new Promise<void>(resolve => { release = resolve })
  endpoint.gate = { begun, released }
  return { started: Promise.race([started.then(() => true), sleep(3_000).then(() => false)]), release }
}
const provider = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && path === '/api/oauth/profile') return Response.json(PROFILE)
    if (request.method === 'GET' && path === '/api/oauth/claude_cli/roles') {
      endpoint.rolesAsked++
      if (endpoint.roles !== null) {
        await endpoint.roles
        return Response.json({ organization_role: 'admin', workspace_role: null, organization_name: 'Fixture' })
      }
    }
    if (request.method !== 'POST' || !(path in GRANTS)) return new Response('not an address of this stand-in', { status: 404 })
    await request.text()
    endpoint.asked++
    const gate = endpoint.gate
    endpoint.gate = null
    if (gate !== null) {
      gate.begun()
      await gate.released
    }
    if (endpoint.empty) return Response.json({})
    if (endpoint.noRefresh) return Response.json(Object.fromEntries(Object.entries(GRANTS[path] as Record<string, unknown>).filter(([name]) => name !== 'refresh_token')))
    return endpoint.refuses ? Response.json({ error: 'invalid_grant', error_description: 'the code was not accepted' }, { status: 400 }) : Response.json(GRANTS[path])
  },
})
const origin = `http://127.0.0.1:${provider.port}`
process.env.MERCURY_ANTHROPIC_OAUTH_BASE = origin
process.env.MERCURY_DEVIN_AUTH_BASE = `${origin}/auth/cli/continue`
process.env.MERCURY_DEVIN_API_BASE = origin
process.env.MERCURY_DEVIN_SERVER_BASE = origin
process.env.MERCURY_OPENAI_AUTH_BASE = origin
process.env.MERCURY_GEMINI_OAUTH_TOKEN_BASE = `${origin}/google/token`
process.env.MERCURY_GEMINI_OAUTH_AUTH_BASE = `${origin}/google/authorize`
process.env.MERCURY_GEMINI_OAUTH_CLIENT_ID = 'client-fixture'
process.env.MERCURY_OPENROUTER_API_BASE = `${origin}/openrouter`
process.env.MERCURY_OPENROUTER_AUTH_BASE = `${origin}/openrouter/auth`

const loopbackFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') throw new Error(`this proof reaches no network: ${target.host}`)
  return loopbackFetch(input, init)
}) as typeof fetch
const networkFetch = (input: string | URL, init?: RequestInit): Promise<Response> => loopbackFetch(input, init).catch(() => new Response(null, { status: 599 }))

type Attempt = { callback: string; state: string | null; outcome: { said: string }; cancel: () => void }
type Road = {
  name: string
  authority: string
  words: boolean
  retries: boolean
  stores: boolean
  fixedPort?: boolean
  begin: (flow?: Record<string, unknown>) => Promise<Attempt>
  stored: () => boolean
  forget: () => void
}
const roads: Road[] = []
const saves = { count: 0 }
let screenSignIn: ((saveTokens: () => { success: boolean; warning?: string }, storeAccount?: () => void) => Promise<{ tab: TabVisit; flow: { name: string; message?: string; warning?: string } }>) | undefined
type Handles = { authorizeUrl: string; result: Promise<unknown>; cancel: (reason?: string) => void; boundLoopbackPort: () => number | undefined }
async function attemptOf(handles: Handles, path: string, stateless = false): Promise<Attempt> {
  const outcome = { said: 'waiting' }
  handles.result.then(() => { outcome.said = 'signed in' }, (error: Error) => { outcome.said = error.message })
  await until(() => handles.boundLoopbackPort() !== undefined && handles.authorizeUrl !== '', 1_500)
  return {
    callback: `http://127.0.0.1:${handles.boundLoopbackPort() ?? 0}${path}`,
    state: stateless ? null : new URL(handles.authorizeUrl).searchParams.get('state'),
    outcome,
    cancel: () => handles.cancel('cancelled in the terminal'),
  }
}

try {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const accent = await import('../../src/screen/widgets/sessionAccent.ts')
  accent.setSessionCritter('octopus')
  const { OAuthService } = await import('../../src/models/sign-in/oauth/index.ts')
  const devin = await import('../../src/models/roads/devin/devinAccounts.ts')
  const gemini = await import('../../src/models/roads/gemini/geminiAccounts.ts')
  const openai = await import('../../src/models/roads/openai/openaiAccounts.ts')
  const openrouter = await import('../../src/models/roads/openrouter/openrouterAccounts.ts')
  const { createAnthropicLoginMachine } = await import('../../src/screen/widgets/faces/anthropicLoginModel.ts')
  screenSignIn = async (saveTokens, storeAccount = () => {}) => {
    let address = ''
    const machine = createAnthropicLoginMachine({ onDone() {} }, () => {}, {
      createService: () => {
        const service = new OAuthService()
        return {
          startOAuthFlow: (callback, options) => service.startOAuthFlow((url, manualUrl) => { address = url; callback(url, manualUrl) }, { ...options, skipBrowserOpen: true }),
          handleManualAuthCodeInput: input => service.handleManualAuthCodeInput(input),
          cleanup: () => service.cleanup(),
        }
      },
      saveTokens,
      storeAccount,
      awaitDaemonRestart: async () => null,
      recordSignIn: () => {},
      shadowWarning: () => null,
      settings: () => ({}),
      log: () => {},
    })
    machine.start(true)
    await until(() => address !== '')
    const authorize = new URL(address)
    const tab = await visitAsTab(`${authorize.searchParams.get('redirect_uri')}?${new URLSearchParams({ code: 'screen-code', state: authorize.searchParams.get('state') ?? '' })}`)
    await until(() => ['success', 'error'].includes(machine.snapshot().flow.name))
    const flow = machine.snapshot().flow as { name: string; message?: string; warning?: string }
    machine.dispose()
    return { tab, flow }
  }
  roads.push(
    {
      name: 'Anthropic',
      authority: 'Anthropic',
      words: false,
      retries: false,
      stores: false,
      stored: () => false,
      forget: () => {},
      begin: async (flow = {}) => {
        const service = new OAuthService()
        const outcome = { said: 'waiting' }
        let address = ''
        service.startOAuthFlow(async autoUrl => { address = autoUrl }, { loginWithClaudeAi: true, skipBrowserOpen: true, settle: async () => { saves.count++; return { stored: true } }, ...flow }).then(() => { outcome.said = 'signed in' }, (error: Error) => { outcome.said = error.message })
        await until(() => address !== '')
        const authorize = new URL(address)
        return { callback: authorize.searchParams.get('redirect_uri') ?? '', state: authorize.searchParams.get('state'), outcome, cancel: () => service.cleanup() }
      },
    },
    { name: 'Devin', authority: 'Devin', words: false, retries: true, stores: true, stored: () => devin.readDevinSignIn() !== undefined, forget: () => devin.disconnectDevinSignIn(), begin: () => attemptOf(devin.beginDevinConnect({ skipBrowserOpen: true }), '/callback') },
    { name: 'Google Gemini', authority: 'Google', words: true, retries: false, stores: true, fixedPort: true, stored: () => gemini.geminiOauthConnected(), forget: () => gemini.disconnectGeminiOauth(), begin: flow => attemptOf(gemini.beginGeminiBrowserConnect({ skipBrowserOpen: true, loopbackPort: 0, ...flow }), '/oauth2/callback') },
    { name: 'OpenAI', authority: 'OpenAI', words: true, retries: false, stores: true, fixedPort: true, stored: () => openai.subscriptionConnected(), forget: () => openai.disconnectOpenaiSubscription(), begin: flow => attemptOf(openai.beginOpenaiBrowserConnect({ skipBrowserOpen: true, loopbackPort: 0, ...flow }), '/auth/callback') },
    { name: 'OpenRouter', authority: 'OpenRouter', words: false, retries: true, stores: true, stored: () => openrouter.readMintedOpenrouterKey() !== undefined, forget: () => openrouter.disconnectOpenrouterOauthKey(), begin: () => attemptOf(openrouter.beginOpenrouterConnect({ skipBrowserOpen: true }), '/auth/callback', true) },
  )
} catch (error) {
  check('the five model sign-in listeners load', false, error instanceof Error ? error.message.split('\n')[0]! : String(error))
}

const design = (state: string): string => readFileSync(join(import.meta.dir, 'fixtures', 'sign-in-page', `${state}.html`), 'utf8')
const titleOf = (visit: TabVisit): string => /<title>(.*?)<\/title>/.exec(visit.body)?.[1] ?? `(no page, status ${visit.status})`
const wordsOf = (visit: TabVisit): string => textOf(visit.body.replace(/<style>.*?<\/style>/s, '').replace(/<svg\b.*?<\/svg>/gs, '')).replace(/\s+/g, ' ')
const rowOf = (visit: TabVisit, label: string): string => textOf(new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(visit.body)?.[1] ?? '(no row)').replace(/\s+/g, ' ').trim().replaceAll('\u2011', '-')
const headOf = (body: string, prefers: 'light' | 'dark'): string => {
  const vars = rootVars(body, prefers)
  return [vars['--bg'], vars['--h-main'], vars['--terra'], vars['--claw']].join(' ')
}
const VIOLET_HEAD = '#0D181B #EDE8DD #B07BE0 #6E4BA0'
const headsOf = (body: string): string => {
  const both = [headOf(body, 'light'), headOf(body, 'dark')]
  return both[0] === both[1] ? both[0]! : both.join(' | ')
}
const ours = (visit: TabVisit, attempt: Attempt): string[] => [
  ...(headOf(visit.body, 'light') === VIOLET_HEAD && headOf(visit.body, 'dark') === VIOLET_HEAD ? [] : [`the page does not carry the head of this Mercury: ${headOf(visit.body, 'light')}`]),
  ...headerFaults(visit),
  ...pageFaults(visit.body),
  ...ownerRuleFaults(visit.body),
  ...(new URL(visit.url).origin === new URL(attempt.callback).origin ? [] : [`the tab ended at ${new URL(visit.url).origin}, another site`]),
  ...[...SECRETS, ...(attempt.state === null ? [] : [attempt.state])].filter(secret => visit.body.includes(secret) || visit.url.includes(secret)).map(() => 'the page or its address carries a credential, an account id or the state'),
]
const hit = (attempt: Attempt, query: Record<string, string>): string => `${attempt.callback}?${new URLSearchParams(query)}`
const stated = (attempt: Attempt): Record<string, string> => (attempt.state === null ? {} : { state: attempt.state })
const genuine = (attempt: Attempt, code: string): string => hit(attempt, { code, ...stated(attempt) })
async function gone(attempt: Attempt): Promise<boolean> {
  for (let tries = 0; tries < 200; tries++) {
    if (!(await loopbackFetch(attempt.callback, { method: 'HEAD' }).then(() => true, () => false))) return true
    await sleep(10)
  }
  return false
}

const lastPages: string[] = []
for (const road of roads) {
  console.log(`\n${'─'.repeat(76)}\n${road.name}\n${'─'.repeat(76)}`)
  endpoint.refuses = false

  {
    const attempt = await road.begin()
    const asked = endpoint.asked
    const strays: Array<[string, Record<string, string>]> = attempt.state === null ? [['a callback with no code', {}]] : [['a code under another state', { code: 'forged-code', state: 'not-this-attempt' }], ['an error under another state', { error: 'access_denied', state: 'not-this-attempt' }], ['a code with no state', { code: 'forged-code' }]]
    for (const [what, query] of strays) {
      const stray = await visitAsTab(hit(attempt, query))
      check(`${what} is shown the state-mismatch page at an address of its own, 400`, stray.status === 400 && titleOf(stray) === `State mismatch - ${road.name} - Mercury` && /\/done\/[0-9a-f]{16}$/.test(stray.url) && ours(stray, attempt).length === 0, `${stray.status} ${titleOf(stray)} ${stray.url} ${ours(stray, attempt).join('; ')}`)
    }
    check('none of them ended the sign-in or reached the token endpoint', attempt.outcome.said === 'waiting' && endpoint.asked === asked, `${attempt.outcome.said}, ${endpoint.asked - asked} exchange(s)`)
    const posted = await networkFetch(attempt.callback, { method: 'POST' })
    const head = await networkFetch(genuine(attempt, 'head-code'), { method: 'HEAD' })
    const elsewhere = await networkFetch(new URL('/elsewhere', attempt.callback))
    check('POST is 405 naming GET and HEAD, HEAD is an empty 200 that redeems nothing, another path is 404, none stored', posted.status === 405 && posted.headers.get('allow') === 'GET, HEAD' && head.status === 200 && (await head.text()) === '' && elsewhere.status === 404 && elsewhere.headers.get('cache-control') === 'no-store' && endpoint.asked === asked && attempt.outcome.said === 'waiting', `${posted.status} ${posted.headers.get('allow')} / ${head.status} / ${elsewhere.status} ${elsewhere.headers.get('cache-control')} / ${endpoint.asked - asked} exchange(s)`)
    const aliased = await visitUnderHost(hit(attempt, attempt.state === null ? {} : { code: 'forged-code', state: 'not-this-attempt' }), `alias.example:${new URL(attempt.callback).port}`)
    check('a callback that reaches the listener under another host name is answered as any other: 303, then its page', aliased.hop === 303 && aliased.status === 400 && aliased.body.includes(`<title>State mismatch - ${road.name} - Mercury</title>`) && endpoint.asked === asked && attempt.outcome.said === 'waiting', `${aliased.hop} then ${aliased.status} / ${endpoint.asked - asked} exchange(s) / ${attempt.outcome.said}`)
    const icon = await networkFetch(new URL('/favicon.ico', attempt.callback))
    const mark = await icon.text()
    check("the tab's icon is Mercury's mark, light and dark", icon.status === 200 && (icon.headers.get('content-type') ?? '').startsWith('image/svg+xml') && mark.includes('prefers-color-scheme') && mark.includes('M4 20 L4 7 L12 15 L20 7 L20 20') && !/<script|https?:\/\/(?!www\.w3\.org)/.test(mark), `${icon.status} ${icon.headers.get('content-type')}`)

    endpoint.refuses = true
    const gate = hold()
    let answered = false
    const tab = visitAsTab(genuine(attempt, 'refused-code')).then(visit => { answered = true; return visit })
    const asking = await gate.started
    await sleep(120)
    check('the code reached the token endpoint, and while the endpoint has not answered the tab has been told nothing', asking && !answered, `asked=${asking} answered=${answered}`)
    gate.release()
    const refused = await tab
    check('a refused exchange is shown as a failed sign-in, 400, as an alert, and never as connected', refused.status === 400 && titleOf(refused) === `Sign-in failed - ${road.name} - Mercury` && refused.body.includes('role="alert"') && !/Connected|is connected/.test(wordsOf(refused)) && ours(refused, attempt).length === 0, `${refused.status} ${titleOf(refused)} ${ours(refused, attempt).join('; ')}`)
    check("the reason is the provider's own word where the road reads it, and the status the endpoint gave", rowOf(refused, 'Reason') === `${road.words ? 'invalid_grant ' : ''}The authorization code expired or was already used (HTTP 400).`, rowOf(refused, 'Reason'))
    check('nothing was stored', !road.stored())
    endpoint.refuses = false
    if (road.retries) {
      check('the sign-in is still waiting and the tab says so, at an address of its own', attempt.outcome.said === 'waiting' && rowOf(refused, 'Terminal') === 'Still waiting; retry or paste the redirected URL' && /\/done\/[0-9a-f]{16}$/.test(refused.url) && refused.headers.get('connection') !== 'close' && wordsOf(refused).includes('finish in the tab Mercury opened, or run /logins to retry.'), `${attempt.outcome.said} | ${rowOf(refused, 'Terminal')} | ${refused.url}`)
      const again = await visitAsTab(genuine(attempt, 'second-code'))
      check('the next callback on the same listener completes it', again.status === 200 && titleOf(again) === `Connected - ${road.name} - Mercury` && (await until(() => attempt.outcome.said === 'signed in')) && road.stored(), `${again.status} ${titleOf(again)} ${attempt.outcome.said}`)
    } else {
      check('the sign-in ended in the terminal and the tab says so', (await until(() => attempt.outcome.said !== 'waiting')) && attempt.outcome.said !== 'signed in' && rowOf(refused, 'Terminal') === 'Sign-in ended; no credentials saved' && refused.headers.get('connection') === 'close', `${attempt.outcome.said} | ${rowOf(refused, 'Terminal')} | ${refused.url} | connection ${refused.headers.get('connection')}`)
    }
    if (road.name === 'OpenAI') check("OpenAI's page for a refused code is the owner's page byte for byte, with this Mercury's head", outsideLook(refused.body) === outsideLook(design('exchange-failed')))
    check('once its last page is read the listener is gone', await gone(attempt))
    road.forget()
  }

  {
    const attempt = await road.begin()
    endpoint.empty = true
    const tab = await visitAsTab(genuine(attempt, 'empty-code'))
    endpoint.empty = false
    const ended = road.retries ? attempt.outcome.said === 'waiting' : (await until(() => attempt.outcome.said !== 'waiting')) && attempt.outcome.said !== 'signed in'
    check('a 2xx answer with no token in it is shown as a failed sign-in, never as connected, and nothing is stored', tab.status === 400 && titleOf(tab) === `Sign-in failed - ${road.name} - Mercury` && !/Connected|is connected/.test(wordsOf(tab)) && !road.stored() && ended && ours(tab, attempt).length === 0, `${tab.status} ${titleOf(tab)} | ${attempt.outcome.said} | ${ours(tab, attempt).join('; ')}`)
    attempt.cancel()
    road.forget()
  }

  {
    const attempt = await road.begin()
    const asked = endpoint.asked
    const gate = hold()
    let answered = false
    const first = visitAsTab(genuine(attempt, 'first-code')).then(visit => { answered = true; return visit })
    const asking = await gate.started
    const second = await visitAsTab(genuine(attempt, 'second-code'))
    check('a second tab during the exchange is told the sign-in is underway, 409, at an address of its own', second.status === 409 && titleOf(second) === `In progress - ${road.name} - Mercury` && /\/done\/[0-9a-f]{16}$/.test(second.url) && ours(second, attempt).length === 0, `${second.status} ${titleOf(second)} ${second.url} ${ours(second, attempt).join('; ')}`)
    if (road.name === 'OpenRouter') check("OpenRouter's page for a second tab is the owner's page byte for byte, with this Mercury's head", outsideLook(second.body) === outsideLook(design('in-progress')))
    const missing = await visitAsTab(new URL('/done/0000000000000000', attempt.callback).href)
    check('an address that holds no page answers 410 with the sign-in-ended page', missing.status === 410 && titleOf(missing) === `Sign-in ended - ${road.name} - Mercury`, `${missing.status} ${titleOf(missing)}`)
    check('the first tab is still unanswered and the code was redeemed once', asking && !answered && endpoint.asked === asked + 1, `asked=${asking} answered=${answered}, ${endpoint.asked - asked} exchange(s)`)
    gate.release()
    const connected = await first
    check('after the exchange succeeds the tab is redirected once, 303, to an address of its own with no query', connected.hops.length === 1 && connected.hops[0]!.status === 303 && /^\/done\/[0-9a-f]{16}$/.test(connected.hops[0]!.location) && connected.url === new URL(connected.hops[0]!.location, attempt.callback).href, JSON.stringify(connected.hops.map(hop => `${hop.status} ${hop.location}`)))
    lastPages.push(connected.hops[0]?.location ?? '')
    check('the page there is the connected page, 200, with the eight headers, closing the connection', connected.status === 200 && titleOf(connected) === `Connected - ${road.name} - Mercury` && connected.headers.get('connection') === 'close' && ours(connected, attempt).length === 0, `${connected.status} ${titleOf(connected)} ${connected.headers.get('connection')} ${ours(connected, attempt).join('; ')}`)
    check('neither the page nor its address carries the code or the state', !connected.body.includes('first-code') && !connected.url.includes('first-code') && !/[?&](code|state)=/.test(connected.url))
    check('the terminal sign-in completed', (await until(() => attempt.outcome.said === 'signed in')) && (road.stored() || !road.stores), attempt.outcome.said)
    if (road.name === 'Anthropic') check("Anthropic's connected page, for alex@example.com on Max, is the owner's page byte for byte, with this Mercury's head", outsideLook(connected.body) === outsideLook(design('connected')))
    check('once its last page is read the listener is gone', await gone(attempt))
    road.forget()
  }

  {
    const attempt = await road.begin()
    const redirected = await networkFetch(genuine(attempt, 'own-code'), { redirect: 'manual' })
    const own = redirected.headers.get('location') ?? ''
    const guess = await visitAsTab(new URL('/done', attempt.callback).href)
    const page = await visitAsTab(new URL(own === '' ? '/done' : own, attempt.callback).href)
    check('the last page waits at an address of its own, and a request for /done is not handed it', redirected.status === 303 && /^\/done\/[0-9a-f]{16}$/.test(own) && guess.status === 410 && titleOf(guess) === `Sign-in ended - ${road.name} - Mercury` && page.status === 200 && titleOf(page) === `Connected - ${road.name} - Mercury`, `${redirected.status} ${own} | /done answered ${guess.status} ${titleOf(guess)} | its own address ${page.status} ${titleOf(page)}`)
    lastPages.push(own)
    await until(() => attempt.outcome.said !== 'waiting')
    road.forget()
  }

  {
    const attempt = await road.begin()
    const refusal = await visitAsTab(hit(attempt, { error: 'access_denied', error_description: 'Account <b>not</b> allowed', ...stated(attempt) }))
    check("a provider's refusal is shown with the provider's word and its description as text, 400", refusal.status === 400 && titleOf(refusal) === `Refused - ${road.name} - Mercury` && refusal.body.includes('<span class="code">access_denied</span><span class="detail">Account &lt;b&gt;not&lt;/b&gt; allowed</span>') && wordsOf(refusal).includes(`${road.authority} declined this authorization request.`) && ours(refusal, attempt).length === 0, `${refusal.status} ${titleOf(refusal)} ${rowOf(refusal, 'Reason')} ${ours(refusal, attempt).join('; ')}`)
    if (attempt.state === null) {
      check('with no state to prove who sent it, the refusal does not end the sign-in, and the tab says it is still waiting', attempt.outcome.said === 'waiting' && rowOf(refusal, 'Terminal') === 'Still waiting; retry or paste the redirected URL' && /\/done\/[0-9a-f]{16}$/.test(refusal.url), `${attempt.outcome.said} | ${rowOf(refusal, 'Terminal')}`)
      attempt.cancel()
    } else {
      check("the terminal sign-in ended with the provider's word", (await until(() => attempt.outcome.said !== 'waiting')) && attempt.outcome.said.includes('access_denied') && rowOf(refusal, 'Terminal') === 'Sign-in ended; nothing was saved' && refusal.headers.get('connection') === 'close', `${attempt.outcome.said} | ${rowOf(refusal, 'Terminal')} | connection ${refusal.headers.get('connection')}`)
    }
    check('nothing was stored', !road.stored())
    if (road.name === 'Google Gemini') {
      const plain = await road.begin()
      const page = await visitAsTab(hit(plain, { error: 'access_denied', state: plain.state ?? '' }))
      check("Gemini's page for access_denied is the owner's page byte for byte, with this Mercury's head", outsideLook(page.body) === outsideLook(design('refused')) && ours(page, plain).length === 0, ours(page, plain).join('; '))
    }
  }

  {
    const attempt = await road.begin()
    const savedBefore = saves.count
    const gate = hold()
    const tab = visitAsTab(genuine(attempt, 'cancelled-code'))
    const asking = await gate.started
    attempt.cancel()
    gate.release()
    const page = await tab
    if (road.stores) {
      check('cancelled in the terminal while the exchange ran, and the exchange stored a credential: the tab says so, 410, and not connected', asking && page.status === 410 && titleOf(page) === `Sign-in ended - ${road.name} - Mercury` && rowOf(page, 'Effect') === 'Credentials were saved by this request' && rowOf(page, 'Terminal') === 'Cancelled in terminal after exchange started; credentials were saved' && wordsOf(page).includes('Close this tab and run /logins in Mercury to verify or sign out.') && !/Connected|is connected/.test(wordsOf(page)) && ours(page, attempt).length === 0, `${page.status} ${titleOf(page)} | ${rowOf(page, 'Effect')} | ${rowOf(page, 'Terminal')} | ${ours(page, attempt).join('; ')}`)
      check('the credential is stored, as the tab said, and the terminal sign-in stayed cancelled', road.stored() && attempt.outcome.said === 'cancelled in the terminal', attempt.outcome.said)
    } else {
      check('closed in the terminal while the exchange ran: the waiting tab is shown the sign-in-ended page, 410, on this listener', asking && page.status === 410 && titleOf(page) === `Sign-in ended - ${road.name} - Mercury` && rowOf(page, 'Effect') === 'No credentials were changed by this request' && page.hops.length === 1 && page.headers.get('connection') === 'close' && saves.count === savedBefore && ours(page, attempt).length === 0, `${page.status} ${titleOf(page)} | ${JSON.stringify(page.hops.map(hop => `${hop.status} ${hop.location}`))} | ${ours(page, attempt).join('; ')}`)
    }
    road.forget()
  }

  {
    const closing = await road.begin()
    const hop = await networkFetch(genuine(closing, 'closing-code'), { redirect: 'manual' })
    const ended = await until(() => closing.outcome.said !== 'waiting')
    closing.cancel()
    const page = await visitAsTab(new URL(hop.headers.get('location') ?? '/done', closing.callback).href)
    check('a cancel that comes after the sign-in ended, as every sign-in card sends when it closes, keeps the last page for the tab that has not read it yet', hop.status === 303 && ended && closing.outcome.said === 'signed in' && page.status === 200 && titleOf(page) === `Connected - ${road.name} - Mercury` && (await gone(closing)), `${hop.status} | ${closing.outcome.said} | then ${page.status} ${titleOf(page)}`)
    road.forget()
  }

  if (road.fixedPort === true) {
    const cancelled = await road.begin()
    const port = new URL(cancelled.callback).port
    const gate = hold()
    const tab = visitAsTab(genuine(cancelled, 'held-code'))
    const asking = await gate.started
    cancelled.cancel()
    const issues: string[] = []
    const retried = await road.begin({ loopbackPort: Number(port), onListenerIssue: (message: string) => { issues.push(message) } })
    check('a second sign-in begun at once after a cancel during the exchange binds the same port', asking && issues.length === 0 && new URL(retried.callback).port === port, `asked=${asking} port ${port} then ${new URL(retried.callback).port} | ${issues.join(' | ')}`)
    gate.release()
    const page = await tab
    check('the tab that was waiting on the cancelled sign-in is still shown that it ended, and never connected', page.status === 410 && titleOf(page) === `Sign-in ended - ${road.name} - Mercury` && !/Connected|is connected/.test(wordsOf(page)), `${page.status} ${titleOf(page)}`)
    retried.cancel()

    const unfetched = await road.begin({ loopbackPort: Number(port) })
    await networkFetch(hit(unfetched, { code: 'forged-code', state: 'not-this-attempt' }), { redirect: 'manual' })
    unfetched.cancel()
    const again: string[] = []
    const rebound = await road.begin({ loopbackPort: Number(port), onListenerIssue: (message: string) => { again.push(message) } })
    check('and after a cancel that left a redirect nobody fetched', again.length === 0 && new URL(rebound.callback).port === port, `port ${port} then ${new URL(rebound.callback).port} | ${again.join(' | ')}`)
    rebound.cancel()
    road.forget()
  }

  if (road.name === 'Anthropic') {
    const plainWords = (visit: TabVisit): string => wordsOf(visit).replaceAll('\u2011', '-')
    let stored!: () => void
    const storing = new Promise<{ stored: boolean }>(resolve => { stored = () => resolve({ stored: true }) })
    let saveBegan!: () => void
    const saveBegun = new Promise<boolean>(resolve => { saveBegan = () => resolve(true) })
    const held = await road.begin({ settle: () => { saveBegan(); return storing } })
    let answered = false
    const tab = visitAsTab(genuine(held, 'saved-code')).then(visit => { answered = true; return visit })
    const exchanged = await Promise.race([saveBegun, sleep(3_000).then(() => false)])
    await sleep(150)
    check('after the exchange, while the credentials are still being saved, the tab has been told nothing', exchanged && !answered, `save begun=${exchanged} answered=${answered}`)
    stored()
    const saved = await tab
    check('once they are saved the page says connected, and that they are saved', saved.status === 200 && titleOf(saved) === 'Connected - Anthropic - Mercury' && rowOf(saved, 'Credentials') === 'Saved locally for Mercury CLI' && (await until(() => held.outcome.said === 'signed in')), `${saved.status} ${titleOf(saved)} | ${rowOf(saved, 'Credentials')} | ${held.outcome.said}`)

    const failing = await road.begin({ settle: async () => { throw new Error('the credential could not be saved to secure storage') } })
    const unsaved = await visitAsTab(genuine(failing, 'unsaved-code'))
    check('a sign-in whose credentials could not be saved is shown as failed, 500, with that reason, and never as a refused code or as connected', unsaved.status === 500 && titleOf(unsaved) === 'Sign-in failed - Anthropic - Mercury' && plainWords(unsaved).includes('Anthropic sign-in was not saved') && plainWords(unsaved).includes('Mercury received the redirect and the token exchange succeeded.') && rowOf(unsaved, 'Reason') === 'The credentials could not be saved.' && rowOf(unsaved, 'Terminal') === 'Sign-in ended; no credentials saved' && !/refused the sign-in code|token exchange failed|Connected|is connected/.test(plainWords(unsaved)) && unsaved.headers.get('connection') === 'close' && ours(unsaved, failing).length === 0, `${unsaved.status} ${titleOf(unsaved)} | ${rowOf(unsaved, 'Reason')} | ${rowOf(unsaved, 'Terminal')} | ${ours(unsaved, failing).join('; ')}`)
    check("the terminal's sign-in ended with the save's own reason", (await until(() => failing.outcome.said !== 'waiting')) && failing.outcome.said === 'the credential could not be saved to secure storage', failing.outcome.said)

    const unsettled = await road.begin({ settle: undefined })
    const bare = await visitAsTab(genuine(unsettled, 'bare-code'))
    check('a sign-in that hands the flow nothing to save is connected with no word about saved credentials', bare.status === 200 && titleOf(bare) === 'Connected - Anthropic - Mercury' && !bare.body.includes('<dt>Credentials</dt>') && !bare.body.includes('Saved locally'), `${bare.status} ${titleOf(bare)} | ${rowOf(bare, 'Credentials')}`)

    let finished!: () => void
    const finishing = new Promise<{ stored: boolean }>(resolve => { finished = () => resolve({ stored: true }) })
    let keepBegan!: () => void
    const keepBegun = new Promise<boolean>(resolve => { keepBegan = () => resolve(true) })
    const cancelled = await road.begin({ settle: () => { keepBegan(); return finishing } })
    const waiting = visitAsTab(genuine(cancelled, 'kept-code'))
    const began = await Promise.race([keepBegun, sleep(3_000).then(() => false)])
    cancelled.cancel()
    finished()
    const kept = await waiting
    check('cancelled in the terminal while the credentials were being saved: the tab says they were saved, 410, and not connected', began && kept.status === 410 && titleOf(kept) === 'Sign-in ended - Anthropic - Mercury' && rowOf(kept, 'Effect') === 'Credentials were saved by this request' && rowOf(kept, 'Terminal') === 'Cancelled in terminal after exchange started; credentials were saved' && !/Connected|is connected/.test(plainWords(kept)) && ours(kept, cancelled).length === 0, `${kept.status} ${titleOf(kept)} | ${rowOf(kept, 'Effect')} | ${rowOf(kept, 'Terminal')} | ${ours(kept, cancelled).join('; ')}`)

    const turns = async (): Promise<void> => { for (let turn = 0; turn < 60; turn++) await Promise.resolve() }
    const unread = await road.begin()
    jest.useFakeTimers()
    const hop = await loopbackFetch(genuine(unread, 'unread-code'), { redirect: 'manual' })
    await turns()
    jest.advanceTimersByTime(900)
    await turns()
    const early = unread.outcome.said
    jest.advanceTimersByTime(200)
    await turns()
    const after = unread.outcome.said
    jest.useRealTimers()
    const read = await visitAsTab(new URL(hop.headers.get('location') ?? '/done', unread.callback).href)
    check('the sign-in waits for its tab to read the page for 1 s and no longer, and the page is still there for a tab that comes after', hop.status === 303 && early === 'waiting' && after === 'signed in' && read.status === 200 && titleOf(read) === 'Connected - Anthropic - Mercury' && (await gone(unread)), `${hop.status} | at 0.9 s: ${early} | at 1.1 s: ${after} | then ${read.status} ${titleOf(read)}`)

    if (screenSignIn !== undefined) {
      let writes = 0
      const refusedByStore = await screenSignIn(() => { writes++; return { success: false, warning: 'the keychain is locked' } })
      check('the sign-in screen hands its save to the flow: a store that refuses the write is shown to the tab as not saved and to the screen as its own error', writes === 1 && refusedByStore.tab.status === 500 && rowOf(refusedByStore.tab, 'Reason') === 'The credentials could not be saved.' && refusedByStore.flow.name === 'error' && refusedByStore.flow.message === 'the keychain is locked', `${writes} write(s) | ${refusedByStore.tab.status} ${titleOf(refusedByStore.tab)} | screen ${refusedByStore.flow.name}: ${refusedByStore.flow.message}`)
      writes = 0
      const taken = await screenSignIn(() => { writes++; return { success: true, stored: true } })
      check('and a store that takes it is shown as connected and saved, with one write', writes === 1 && taken.tab.status === 200 && rowOf(taken.tab, 'Credentials') === 'Saved locally for Mercury CLI' && taken.flow.name === 'success', `${writes} write(s) | ${taken.tab.status} ${titleOf(taken.tab)} | ${rowOf(taken.tab, 'Credentials')} | screen ${taken.flow.name}`)
      const skipped = await screenSignIn(() => ({ success: true, stored: false }))
      check('a save step that stored nothing is shown as connected with no word about saved credentials', skipped.tab.status === 200 && titleOf(skipped.tab) === 'Connected - Anthropic - Mercury' && !skipped.tab.body.includes('<dt>Credentials</dt>') && skipped.flow.name === 'success', `${skipped.tab.status} ${titleOf(skipped.tab)} | Credentials: ${rowOf(skipped.tab, 'Credentials')} | screen ${skipped.flow.name}`)
      const unrecorded = await screenSignIn(() => ({ success: true, stored: true }), () => { throw new Error("EACCES: permission denied, open '.mercury.json'") })
      check('a config that will not take the account after the credentials are stored is a warning on the screen, and the tab is told connected and saved', unrecorded.tab.status === 200 && rowOf(unrecorded.tab, 'Credentials') === 'Saved locally for Mercury CLI' && unrecorded.flow.name === 'success' && (unrecorded.flow.warning ?? '').includes('EACCES'), `${unrecorded.tab.status} ${titleOf(unrecorded.tab)} | ${unrecorded.flow.name}: ${unrecorded.flow.warning ?? unrecorded.flow.message ?? ''}`)
    }

    const acp = await import('../../src/integrations/acp/acpSignIn.ts')
    const { credentialsPath } = await import('../../src/platform/secure-storage/index.ts')
    const storedRefresh = (): string => {
      if (!existsSync(credentialsPath())) return '(no store)'
      const store = JSON.parse(readFileSync(credentialsPath(), 'utf8')) as { claudeAiOauth?: { refreshToken?: unknown } }
      return typeof store.claudeAiOauth?.refreshToken === 'string' ? store.claudeAiOauth.refreshToken : '(none)'
    }
    const acpSignIn = async (): Promise<{ tab: TabVisit; storedAtPage: string; ending: Promise<string> }> => {
      let address = ''
      const client = { request: async (_method: unknown, params: { url?: string }) => { address = params.url ?? address; return { action: 'accept' } }, notify: async () => {} }
      const ending = acp.acpAuthenticate({ params: { methodId: 'claude' }, requestId: 1, signal: new AbortController().signal, client: client as never }, { terminalAuth: false, urlElicitation: true }).then(() => 'signed in', (error: Error) => error.message)
      await until(() => address !== '')
      const authorize = new URL(address)
      const noPage: TabVisit = { hops: [], url: '', status: 0, headers: new Headers(), body: '' }
      const tab = await Promise.race([visitAsTab(`${authorize.searchParams.get('redirect_uri')}?${new URLSearchParams({ code: 'acp-code', state: authorize.searchParams.get('state') ?? '' })}`), sleep(5_000).then(() => noPage)])
      return { tab, storedAtPage: storedRefresh(), ending }
    }
    const viaAcp = { ...(await acpSignIn()), ended: '' }
    viaAcp.ended = await viaAcp.ending
    check('an editor sign-in over ACP saves the credentials before the tab is told connected and saved', viaAcp.ended === 'signed in' && viaAcp.tab.status === 200 && titleOf(viaAcp.tab) === 'Connected - Anthropic - Mercury' && rowOf(viaAcp.tab, 'Credentials') === 'Saved locally for Mercury CLI' && viaAcp.storedAtPage === 'anthropic-refresh-fixture', `${viaAcp.ended} | ${viaAcp.tab.status} ${titleOf(viaAcp.tab)} | Credentials: ${rowOf(viaAcp.tab, 'Credentials')} | store when the page came: ${viaAcp.storedAtPage}`)
    rmSync(credentialsPath(), { force: true })
    endpoint.noRefresh = true
    const noRefresh = await acpSignIn()
    endpoint.noRefresh = false
    await noRefresh.ending
    check('a token answer with no refresh token stores nothing, and the tab is not told it was saved', noRefresh.tab.status === 200 && titleOf(noRefresh.tab) === 'Connected - Anthropic - Mercury' && !noRefresh.tab.body.includes('<dt>Credentials</dt>') && noRefresh.storedAtPage !== 'anthropic-refresh-fixture' && storedRefresh() !== 'anthropic-refresh-fixture', `${noRefresh.ended} | ${noRefresh.tab.status} ${titleOf(noRefresh.tab)} | Credentials: ${rowOf(noRefresh.tab, 'Credentials')} | store: ${storedRefresh()}`)
    rmSync(credentialsPath(), { force: true })
    let releaseRoles!: () => void
    endpoint.roles = new Promise<void>(resume => { releaseRoles = resume })
    const rolesBefore = endpoint.rolesAsked
    const rolesHeld = await acpSignIn()
    releaseRoles()
    endpoint.roles = null
    const rolesHeldEnded = await rolesHeld.ending
    check('an editor sign-in over ACP answers its tab once the credentials are saved, while the roles request is still unanswered; the roles are asked for after the flow, before the editor is answered', rolesHeld.tab.status === 200 && titleOf(rolesHeld.tab) === 'Connected - Anthropic - Mercury' && rowOf(rolesHeld.tab, 'Credentials') === 'Saved locally for Mercury CLI' && rolesHeldEnded === 'signed in' && endpoint.rolesAsked > rolesBefore, `${rolesHeld.tab.status === 0 ? 'no page 5 s after the callback, with the roles request held' : `${rolesHeld.tab.status} ${titleOf(rolesHeld.tab)}`} | roles asked ${endpoint.rolesAsked - rolesBefore} | ${rolesHeldEnded}`)
    rmSync(credentialsPath(), { force: true })

    const logs = await import('../../src/platform/logs/debugLog.ts')
    delete process.env.NODE_ENV
    logs.enableDebugLogging()
    const attempt = await road.begin({ skipBrowserOpen: false })
    await until(() => false, 200)
    await logs.flushDebugLogs()
    process.env.NODE_ENV = 'test'
    const lines = (existsSync(logs.getDebugLogPath()) ? readFileSync(logs.getDebugLogPath(), 'utf8') : '').split('\n').filter(line => line.includes('opening browser'))
    check('the debug log names the page the browser was sent to without its query: no state and no code challenge', lines.length === 1 && lines[0]!.endsWith(`oauth: opening browser to ${origin}/oauth/authorize`) && !lines[0]!.includes(attempt.state ?? '?'), `${lines.length} line(s): ${lines.map(line => line.replace(attempt.state ?? ' ', '<the state>').slice(0, 160)).join(' | ')}`)
    attempt.cancel()
  }

  if (road.name === 'Devin') {
    const attempt = await road.begin()
    const owed = await networkFetch(hit(attempt, { code: 'forged-code', state: 'not-this-attempt' }), { redirect: 'manual' })
    attempt.cancel()
    const late = await visitAsTab(genuine(attempt, 'late-code'))
    check("a tab that arrives after the sign-in ended is shown the owner's sign-in-ended page byte for byte, 410", late.status === 410 && outsideLook(late.body) === outsideLook(design('late')) && ours(late, attempt).length === 0, `${late.status} ${titleOf(late)} ${ours(late, attempt).join('; ')}`)
    await networkFetch(new URL(owed.headers.get('location') ?? '/done', attempt.callback))

    const answers = (address: string): Promise<boolean> => loopbackFetch(address, { method: 'HEAD' }).then(() => true, () => false)
    const unfetched = await road.begin()
    jest.useFakeTimers()
    await loopbackFetch(hit(unfetched, { code: 'forged-code', state: 'not-this-attempt' }), { redirect: 'manual' })
    unfetched.cancel()
    jest.advanceTimersByTime(4_900)
    const standing = await answers(unfetched.callback)
    jest.advanceTimersByTime(200)
    jest.useRealTimers()
    check('a redirect nobody fetched holds the listener for 5 s after the sign-in ended, and no longer', standing && (await gone(unfetched)), `standing at 4.9 s: ${standing}`)

    const pestered = await road.begin()
    jest.useFakeTimers()
    await loopbackFetch(hit(pestered, { code: 'forged-code', state: 'not-this-attempt' }), { redirect: 'manual' })
    pestered.cancel()
    jest.advanceTimersByTime(4_000)
    const late303 = (await loopbackFetch(genuine(pestered, 'late-code'), { redirect: 'manual' }).catch(() => new Response(null, { status: 599 }))).status
    jest.advanceTimersByTime(1_500)
    jest.useRealTimers()
    check('a request that comes after the sign-in ended is answered and does not put the close off', late303 === 303 && (await gone(pestered)), `late request answered ${late303}`)
  }
}

const devinRoad = roads.find(road => road.name === 'Devin')
if (devinRoad !== undefined) {
  console.log(`\n${'─'.repeat(76)}\nthe head of the Mercury that started the sign-in\n${'─'.repeat(76)}`)
  const { saveGlobalConfig } = await import('../../src/platform/settings/config.ts')
  const accent = await import('../../src/screen/widgets/sessionAccent.ts')
  const strayPage = async (headers: Record<string, string> = {}): Promise<TabVisit> => {
    const attempt = await devinRoad.begin()
    const page = await visitAsTab(hit(attempt, { code: 'forged-code', state: 'not-this-attempt' }), { headers })
    attempt.cancel()
    return page
  }
  const askedLight = await strayPage({ 'Sec-CH-Prefers-Color-Scheme': 'light', 'Sec-CH-UA-Mobile': '?0' })
  const askedNothing = await strayPage()
  check('a dark Mercury gives the dark ground and its own band whatever the request says the browser prefers', headOf(askedLight.body, 'light') === VIOLET_HEAD && outsideLook(askedLight.body).replace(/\/done\/[0-9a-f]{16}/g, '') === outsideLook(askedNothing.body).replace(/\/done\/[0-9a-f]{16}/g, '') && askedLight.body.includes('<meta name="color-scheme" content="dark">') && !askedLight.body.includes('prefers-color-scheme'), headOf(askedLight.body, 'light'))
  accent.setSessionCritter('crab')
  const crabPage = await strayPage()
  check('a Mercury with the default head gives the default band on the dark ground', headOf(crabPage.body, 'light') === '#0D181B #EDE8DD #DD4444 #7B3232' && headOf(crabPage.body, 'dark') === headOf(crabPage.body, 'light'), headOf(crabPage.body, 'light'))
  saveGlobalConfig(current => ({ ...current, theme: 'mono' }))
  const monoPage = await strayPage()
  check('a Mercury with no ground of its own (black and white) leaves the page as the owner drew it: the browser chooses, the band is the default', headOf(monoPage.body, 'light') === '#FFFFFF #142327 #C53030 #7B2A2A' && headOf(monoPage.body, 'dark') === '#0D181B #EDE8DD #DD4444 #7B3232' && monoPage.body.includes('<meta name="color-scheme" content="dark light">') && pageFaults(monoPage.body).length === 0, `${headOf(monoPage.body, 'light')} | ${headOf(monoPage.body, 'dark')}`)
  saveGlobalConfig(current => ({ ...current, theme: 'true-black' }))
  accent.setSessionCritter('octopus')
  process.env.MERCURY_THEME_PIN = 'mono'
  const pinnedPage = await strayPage()
  delete process.env.MERCURY_THEME_PIN
  check("a Mercury launched with its screen pinned to black and white gives the page what it gives the screen: the owner's page, led by the browser", headsOf(pinnedPage.body) === '#FFFFFF #142327 #C53030 #7B2A2A | #0D181B #EDE8DD #DD4444 #7B3232' && pinnedPage.body.includes('<meta name="color-scheme" content="dark light">'), headsOf(pinnedPage.body))
  saveGlobalConfig(current => ({ ...current, theme: 'sepia' }))
  const unknownPage = await strayPage()
  saveGlobalConfig(current => ({ ...current, theme: 'true-black' }))
  check("a saved theme name that is no longer one of Mercury's three gives the page what the screen falls back to: the dark ground and this Mercury's band", headsOf(unknownPage.body) === VIOLET_HEAD && unknownPage.body.includes('<meta name="color-scheme" content="dark">'), headsOf(unknownPage.body))
}

if (roads.length > 0) check('no two sign-ins left their last page at the same address', lastPages.length === roads.length * 2 && new Set(lastPages).size === lastPages.length, lastPages.join(' '))

provider.stop(true)
removeScratch(HOME)
clearTimeout(watchdog)
console.log(`\n ${checks} checks, ${failures} failures`)
process.exit(failures === 0 ? 0 : 1)
