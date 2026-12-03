#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { headerFaults, ownerRuleFaults, pageFaults, rootVars, textOf, visitAsTab, visitUnderHost, type TabVisit } from '../lib/signInTab.ts'

const SCRATCH = mkdtempSync(join(tmpdir(), 'mcp-oauth-result-page-'))
process.env.MERCURY_CONFIG_DIR = join(SCRATCH, 'home')
mkdirSync(process.env.MERCURY_CONFIG_DIR, { recursive: true })
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.NODE_ENV = 'test'
delete process.env.MERCURY_HOME
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

const FIX = "change what performMCPOAuthFlow hands the sign-in result slot in src/integrations/mcp/auth.ts (the server's name and host, the verdict after the token exchange, the refusal), or the answers themselves in src/platform/network/signInResultSlot.ts and the page in src/platform/network/signInPage.ts"
let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  checks++
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail === '' ? '' : `${detail} | `}${FIX}`}`)
}
const watchdog = setTimeout(() => {
  console.log(`\nTIMEOUT — an MCP sign-in tab was never answered within 90s | ${FIX}`)
  process.exit(1)
}, 90_000)
watchdog.unref?.()
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
async function until(ready: () => boolean, ms = 4_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!ready() && Date.now() < deadline) await sleep(5)
  return ready()
}
const freePort = (): Promise<number> =>
  new Promise(resolve => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })

const endpoint = { refuses: false, asked: 0, gate: null as null | { begun: () => void; released: Promise<void> } }
function hold(): { started: Promise<boolean>; release: () => void } {
  let begun!: () => void
  let release!: () => void
  const started = new Promise<void>(resolve => { begun = resolve })
  const released = new Promise<void>(resolve => { release = resolve })
  endpoint.gate = { begun, released }
  return { started: Promise.race([started.then(() => true), sleep(3_000).then(() => false)]), release }
}
const authority = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request: Request) {
    const url = new URL(request.url)
    const base = `http://127.0.0.1:${authority.port}`
    if (url.pathname === '/mcp') return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` } })
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return Response.json({ resource: `${base}/mcp`, authorization_servers: [base] })
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return Response.json({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (url.pathname === '/register') {
      const body = (await request.json()) as { redirect_uris: string[] }
      return Response.json({ client_id: 'client-fixture', redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none' }, { status: 201 })
    }
    if (url.pathname === '/token') {
      await request.text()
      endpoint.asked++
      const gate = endpoint.gate
      endpoint.gate = null
      if (gate !== null) {
        gate.begun()
        await gate.released
      }
      return endpoint.refuses
        ? Response.json({ error: 'invalid_grant', error_description: 'the code was not accepted' }, { status: 400 })
        : Response.json({ access_token: 'mcp-access-fixture', token_type: 'Bearer', expires_in: 3600, refresh_token: 'mcp-refresh-fixture' })
    }
    return new Response('not an address of this stand-in', { status: 404 })
  },
})
const base = `http://127.0.0.1:${authority.port}`
const HOST = `127.0.0.1:${authority.port}`

type Attempt = { name: string; callback: string; state: string; outcome: { said: string } }
let begin: ((name: string, signal?: AbortSignal, onPort?: number) => Promise<Attempt>) | undefined
let render: typeof import('../../src/platform/network/signInPage.ts').renderSignInPage | undefined
try {
  const { enableConfigs } = await import('../../src/platform/settings/config.ts')
  enableConfigs()
  const accent = await import('../../src/screen/widgets/sessionAccent.ts')
  accent.setSessionCritter('jellyfish')
} catch (error) {
  check('the head of this Mercury can be read', false, error instanceof Error ? error.message.split('\n')[0]! : String(error))
}
try {
  render = (await import('../../src/platform/network/signInPage.ts')).renderSignInPage
} catch (error) {
  check('the one module that writes the sign-in result page exists', false, error instanceof Error ? error.message.split('\n')[0]! : String(error))
}
try {
  const { performMCPOAuthFlow } = await import('../../src/integrations/mcp/auth.ts')
  begin = async (name, signal, onPort) => {
    const port = onPort ?? (await freePort())
    const outcome = { said: 'waiting' }
    let address = ''
    performMCPOAuthFlow(name, { type: 'http', url: `${base}/mcp`, oauth: { callbackPort: port } } as never, (url: string) => { address = url }, signal, { skipBrowserOpen: true }).then(() => { outcome.said = 'signed in' }, (error: Error) => { outcome.said = error.message })
    await until(() => address !== '' || outcome.said !== 'waiting')
    return { name, callback: `http://127.0.0.1:${port}/callback`, state: address === '' ? '' : new URL(address).searchParams.get('state') ?? '', outcome }
  }
} catch (error) {
  check('the MCP sign-in listener loads', false, error instanceof Error ? error.message.split('\n')[0]! : String(error))
}

const titleOf = (visit: TabVisit): string => /<title>(.*?)<\/title>/.exec(visit.body)?.[1] ?? `(no page, status ${visit.status})`
const wordsOf = (visit: TabVisit): string => textOf(visit.body.replace(/<style>.*?<\/style>/s, '').replace(/<svg\b.*?<\/svg>/gs, '')).replace(/\s+/g, ' ')
const rowOf = (visit: TabVisit, label: string): string => textOf(new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(visit.body)?.[1] ?? '(no row)').replace(/\s+/g, ' ').trim().replaceAll('\u2011', '-')
const headOf = (body: string, prefers: 'light' | 'dark'): string => {
  const vars = rootVars(body, prefers)
  return [vars['--bg'], vars['--h-main'], vars['--terra'], vars['--claw']].join(' ')
}
const OWN_HEAD = '#0D181B #EDE8DD #6FC7E8 #3F7E96'
const ours = (visit: TabVisit, attempt: Attempt): string[] => [
  ...(headOf(visit.body, 'light') === OWN_HEAD && headOf(visit.body, 'dark') === OWN_HEAD ? [] : [`the page does not carry the head of this Mercury: ${headOf(visit.body, 'light')}`]),
  ...headerFaults(visit),
  ...pageFaults(visit.body),
  ...ownerRuleFaults(visit.body),
  ...(new URL(visit.url).origin === new URL(attempt.callback).origin ? [] : [`the tab ended at ${new URL(visit.url).origin}, another site`]),
  ...['mcp-access-fixture', 'mcp-refresh-fixture', 'client-fixture', attempt.state].filter(secret => visit.body.includes(secret) || visit.url.includes(secret)).map(() => 'the page or its address carries a token, the client id or the state'),
  ...(visit.body.includes('<dt>MCP server</dt>') && rowOf(visit, 'MCP server') === `${attempt.name} ${HOST}` && !visit.body.includes('/logins') ? [] : [`the page does not name the MCP server and its host: ${rowOf(visit, 'MCP server')}`]),
]
const hit = (attempt: Attempt, query: Record<string, string>): string => `${attempt.callback}?${new URLSearchParams(query)}`
const asked599 = (input: string | URL, init?: RequestInit): Promise<Response> => fetch(input, init).catch(() => new Response(null, { status: 599 }))
async function gone(attempt: Attempt): Promise<boolean> {
  for (let tries = 0; tries < 200; tries++) {
    if (!(await fetch(attempt.callback, { method: 'HEAD' }).then(() => true, () => false))) return true
    await sleep(10)
  }
  return false
}

if (begin !== undefined) {
  console.log('the page an MCP sign-in shows in the browser')

  console.log('\n[1] a callback this sign-in did not ask for is answered and changes nothing')
  {
    const attempt = await begin('linear')
    const asked = endpoint.asked
    for (const [what, query] of [['a code under another state', { code: 'forged-code', state: 'not-this-attempt' }], ['an error under another state', { error: 'access_denied', state: 'not-this-attempt' }], ['a callback with no code and no error', { state: attempt.state }]] as const) {
      const stray = await visitAsTab(hit(attempt, query))
      check(`${what} is shown the state-mismatch page at an address of its own, 400`, stray.status === 400 && titleOf(stray) === 'State mismatch - linear - Mercury' && /\/done\/[0-9a-f]{16}$/.test(stray.url) && ours(stray, attempt).length === 0, `${stray.status} ${titleOf(stray)} ${stray.url} ${ours(stray, attempt).join('; ')}`)
      if (what === 'a code under another state') {
        check('that page is the page the one renderer writes for this server and host, with the head of this Mercury', stray.body === render?.({ roadKind: 'mcp-oauth', providerName: 'linear', planBadge: HOST, outcome: 'mismatch', look: { band: '#6FC7E8', bandDeep: '#3F7E96', scheme: 'dark' } }).body && wordsOf(stray).includes('or run /mcp to retry.'))
      }
    }
    check('none of them ended the sign-in or reached the token endpoint', attempt.outcome.said === 'waiting' && endpoint.asked === asked, `${attempt.outcome.said}, ${endpoint.asked - asked} exchange(s)`)
    const posted = await asked599(attempt.callback, { method: 'POST' })
    const head = await asked599(hit(attempt, { code: 'head-code', state: attempt.state }), { method: 'HEAD' })
    const elsewhere = await asked599(new URL('/elsewhere', attempt.callback))
    check('POST is 405 naming GET and HEAD, HEAD is an empty 200 that redeems nothing, another path is 404, none stored', posted.status === 405 && posted.headers.get('allow') === 'GET, HEAD' && head.status === 200 && (await head.text()) === '' && elsewhere.status === 404 && elsewhere.headers.get('cache-control') === 'no-store' && endpoint.asked === asked && attempt.outcome.said === 'waiting', `${posted.status} ${posted.headers.get('allow')} / ${head.status} / ${elsewhere.status} / ${endpoint.asked - asked} exchange(s)`)
    const aliased = await visitUnderHost(hit(attempt, { code: 'forged-code', state: 'not-this-attempt' }), `alias.example:${new URL(attempt.callback).port}`)
    check('a callback that reaches the listener under another host name is answered as any other: 303, then its page', aliased.hop === 303 && aliased.status === 400 && aliased.body.includes('<title>State mismatch - linear - Mercury</title>') && endpoint.asked === asked && attempt.outcome.said === 'waiting', `${aliased.hop} then ${aliased.status} / ${endpoint.asked - asked} exchange(s) / ${attempt.outcome.said}`)
    const icon = await asked599(new URL('/favicon.ico', attempt.callback))
    const mark = await icon.text()
    check("the tab's icon is Mercury's mark, light and dark", icon.status === 200 && (icon.headers.get('content-type') ?? '').startsWith('image/svg+xml') && mark.includes('prefers-color-scheme') && mark.includes('M4 20 L4 7 L12 15 L20 7 L20 20'), `${icon.status} ${icon.headers.get('content-type')}`)

    console.log('\n[2] the tab is told the sign-in is connected once the token exchange has succeeded, and not before')
    const gate = hold()
    let answered = false
    const first = visitAsTab(hit(attempt, { code: 'first-code', state: attempt.state })).then(visit => { answered = true; return visit })
    const asking = await gate.started
    const second = await visitAsTab(hit(attempt, { code: 'second-code', state: attempt.state }))
    check('a second tab during the exchange is told the sign-in is underway, 409, at an address of its own', second.status === 409 && titleOf(second) === 'In progress - linear - Mercury' && /\/done\/[0-9a-f]{16}$/.test(second.url) && ours(second, attempt).length === 0, `${second.status} ${titleOf(second)} ${second.url} ${ours(second, attempt).join('; ')}`)
    const missing = await visitAsTab(new URL('/done/0000000000000000', attempt.callback).href)
    const guess = await visitAsTab(new URL('/done', attempt.callback).href)
    check('an address that holds no page answers 410 with the sign-in-ended page, /done among them', missing.status === 410 && titleOf(missing) === 'Sign-in ended - linear - Mercury' && guess.status === 410 && titleOf(guess) === 'Sign-in ended - linear - Mercury', `${missing.status} ${titleOf(missing)} | /done ${guess.status} ${titleOf(guess)}`)
    check('the first tab is still unanswered and the code was redeemed once', asking && !answered && endpoint.asked === asked + 1, `asked=${asking} answered=${answered}, ${endpoint.asked - asked} exchange(s)`)
    gate.release()
    const connected = await first
    check('after the exchange succeeds the tab is redirected once, 303, to an address of its own with no query', connected.hops.length === 1 && connected.hops[0]!.status === 303 && /^\/done\/[0-9a-f]{16}$/.test(connected.hops[0]!.location) && connected.url === new URL(connected.hops[0]!.location, attempt.callback).href, JSON.stringify(connected.hops.map(hop => `${hop.status} ${hop.location}`)))
    check('the page there is the connected page, 200, with the eight headers, closing the connection', connected.status === 200 && titleOf(connected) === 'Connected - linear - Mercury' && connected.headers.get('connection') === 'close' && rowOf(connected, 'Credentials') === 'Saved locally for Mercury CLI' && ours(connected, attempt).length === 0, `${connected.status} ${titleOf(connected)} ${connected.headers.get('connection')} ${ours(connected, attempt).join('; ')}`)
    check('neither the page nor its address carries the code', !connected.body.includes('first-code') && !connected.url.includes('first-code') && !/[?&](code|state)=/.test(connected.url))
    check('the sign-in completed', await until(() => attempt.outcome.said === 'signed in'), attempt.outcome.said)
    check('once its last page is read the listener is gone', await gone(attempt))
  }

  console.log('\n[3] a refused exchange is never shown as connected')
  {
    const attempt = await begin('linear')
    endpoint.refuses = true
    const gate = hold()
    let answered = false
    const tab = visitAsTab(hit(attempt, { code: 'refused-code', state: attempt.state })).then(visit => { answered = true; return visit })
    const asking = await gate.started
    await sleep(120)
    check('the code reached the token endpoint, and while the endpoint has not answered the tab has been told nothing', asking && !answered, `asked=${asking} answered=${answered}`)
    gate.release()
    const refused = await tab
    endpoint.refuses = false
    check('the tab is shown a failed sign-in, 400, as an alert, pointing at /mcp, and never as connected', refused.status === 400 && titleOf(refused) === 'Sign-in failed - linear - Mercury' && refused.body.includes('role="alert"') && wordsOf(refused).includes('Close this tab and run /mcp in Mercury to retry.') && !/Connected|is connected/.test(wordsOf(refused)) && refused.headers.get('connection') === 'close' && ours(refused, attempt).length === 0, `${refused.status} ${titleOf(refused)} ${ours(refused, attempt).join('; ')}`)
    check("the reason is the authorization server's own word, and the page carries none of its other text", rowOf(refused, 'Reason') === 'invalid_grant The authorization code expired or was already used.' && rowOf(refused, 'Terminal') === 'Sign-in ended; no credentials saved', `${rowOf(refused, 'Reason')} | ${rowOf(refused, 'Terminal')}`)
    check("the sign-in ended in Mercury with the server's words", (await until(() => attempt.outcome.said !== 'waiting')) && attempt.outcome.said.includes('the code was not accepted'), attempt.outcome.said)
    check('once its last page is read the listener is gone', await gone(attempt))
  }

  console.log("\n[4] the authorization server's refusal is shown with its word")
  {
    const attempt = await begin('linear')
    const refusal = await visitAsTab(hit(attempt, { error: 'access_denied', error_description: 'Account <b>not</b> allowed', state: attempt.state }))
    check("the tab is shown the refusal with the server's word and its description as text, 400", refusal.status === 400 && titleOf(refusal) === 'Refused - linear - Mercury' && refusal.body.includes('<span class="code">access_denied</span><span class="detail">Account &lt;b&gt;not&lt;/b&gt; allowed</span>') && rowOf(refusal, 'Terminal') === 'Sign-in ended; nothing was saved' && refusal.headers.get('connection') === 'close' && ours(refusal, attempt).length === 0, `${refusal.status} ${titleOf(refusal)} ${rowOf(refusal, 'Reason')} ${ours(refusal, attempt).join('; ')}`)
    check('the sign-in ended in Mercury with the same word and description', (await until(() => attempt.outcome.said !== 'waiting')) && attempt.outcome.said === 'OAuth error: access_denied — Account <b>not</b> allowed', attempt.outcome.said)
    check('once its last page is read the listener is gone', await gone(attempt))
  }
}

if (begin !== undefined) {
  console.log('\n[5] a cancel in Mercury after the code has arrived')
  {
    const cancel = new AbortController()
    const attempt = await begin('linear', cancel.signal)
    const gate = hold()
    const tab = visitAsTab(hit(attempt, { code: 'cancelled-code', state: attempt.state }))
    const asking = await gate.started
    cancel.abort()
    gate.release()
    const page = await tab
    check('the exchange finished and stored the tokens: the tab says so, 410, and not connected', asking && page.status === 410 && titleOf(page) === 'Sign-in ended - linear - Mercury' && rowOf(page, 'Effect') === 'Credentials were saved by this request' && rowOf(page, 'Terminal') === 'Cancelled in terminal after exchange started; credentials were saved' && wordsOf(page).includes('Close this tab and run /mcp in Mercury to verify or sign out.') && !/Connected|is connected/.test(wordsOf(page)) && ours(page, attempt).length === 0, `${page.status} ${titleOf(page)} | ${rowOf(page, 'Effect')} | ${rowOf(page, 'Terminal')} | ${ours(page, attempt).join('; ')}`)
    check('once its last page is read the listener is gone', await gone(attempt))
  }

  console.log('\n[7] a second sign-in on the same configured port, begun at once after a cancel')
  {
    const cancel = new AbortController()
    const cancelled = await begin('linear', cancel.signal)
    const port = Number(new URL(cancelled.callback).port)
    await asked599(hit(cancelled, { code: 'forged-code', state: 'not-this-attempt' }), { redirect: 'manual' })
    cancel.abort()
    const stop = new AbortController()
    const retried = await begin('linear', stop.signal, port)
    check('it binds the port and reaches the authorization page, though the cancelled one left a redirect nobody fetched', retried.state !== '' && retried.outcome.said === 'waiting', `${retried.outcome.said}`)
    stop.abort()
    await until(() => retried.outcome.said !== 'waiting')
  }

  if (process.platform !== 'win32') {
    console.log('\n[6] a store that does not take the tokens')
    const { credentialsPath } = await import('../../src/platform/secure-storage/index.ts')
    const attempt = await begin('linear')
    const gate = hold()
    const tab = visitAsTab(hit(attempt, { code: 'unsaved-code', state: attempt.state }))
    const asking = await gate.started
    chmodSync(credentialsPath(), 0o000)
    gate.release()
    const page = await tab
    chmodSync(credentialsPath(), 0o600)
    check('the tokens were not stored, and the page does not say they were', asking && page.status === 200 && titleOf(page) === 'Connected - linear - Mercury' && !page.body.includes('<dt>Credentials</dt>') && !page.body.includes('Saved locally') && ours(page, attempt).length === 0, `${page.status} ${titleOf(page)} | Credentials: ${rowOf(page, 'Credentials')} | ${ours(page, attempt).join('; ')}`)
    await until(() => attempt.outcome.said !== 'waiting')
  }
}

authority.stop(true)
removeScratch(SCRATCH)
clearTimeout(watchdog)
console.log(failures === 0 ? `\nPASS prove-oauth-result-page (${checks} checks)` : `\nFAIL prove-oauth-result-page (${failures} of ${checks})`)
process.exit(failures === 0 ? 0 : 1)
