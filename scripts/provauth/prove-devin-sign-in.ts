#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'
for (const key of ['WINDSURF_API_KEY', 'DEVIN_API_KEY', 'MERCURY_HOME', 'MERCURY_AUTH_SCOPE_DIR', 'MERCURY_DISABLE_NONESSENTIAL_TRAFFIC']) delete process.env[key]
const proofHome = mkdtempSync(join(tmpdir(), 'prove-devin-sign-in-'))
process.env.MERCURY_CONFIG_DIR = proofHome
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'

const FIX = 'change the door, the seams, the exchange or the store in src/models/roads/devin/devinAccounts.ts, the key entry or the receipt in src/models/roads/devin/devinLogin.ts, the scrub shape in src/models/sign-in/credentials/credentialEnvSpellings.ts, the export list in src/platform/secrets/redactSecrets.ts, the slots in src/models/roads/account-slots/devin.ts or the row in src/models/sign-in/flow-cards/loginFamilyRows.ts, whichever this check names'
let passed = 0
let failed = 0
async function check(label: string, probe: () => unknown): Promise<void> {
  let ok = false
  let detail = ''
  try {
    ok = Boolean(await probe())
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error)
  }
  if (ok) passed++
  else failed++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) console.log(`         ${FIX}`)
}
async function tried<T>(work: () => T | Promise<T>): Promise<T | undefined> {
  try {
    return await work()
  } catch (error) {
    console.log(`  (setup: ${error instanceof Error ? error.message : String(error)})`)
    return undefined
  }
}
const within = <T>(work: Promise<T>, ms = 5_000): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms))])

console.log('============================================================')
console.log(" PROVAUTH — Devin's sign-in door, store and key entry (loopback stand-in)")
console.log('============================================================')

const SESSION_TOKEN = 'eyJmaXh0dXJl.ZGV2aW4tc2lnbi1pbi1wcm9vZg.bm90LWEtcmVhbC10b2tlbg'
const doors: URL[] = []
const exchanges: Array<{ contentType: string | null; accept: string | null; body: Record<string, unknown> }> = []
const lists: Array<{ authorization: string | null; contentType: string | null; protocol: string | null }> = []
const challenges = new Map<string, string>()
const stand = { exchange: 'token' as 'token' | 'refuse', state: 'echo' as 'echo' | 'other', list: 200, listAnswer: null as { status: number; body: string; type: string } | null, codes: 0 }

const standIn = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req: Request) {
    const url = new URL(req.url)
    if (req.method === 'GET' && url.pathname === '/auth/cli/continue') {
      doors.push(url)
      const code = `fixture-code-${++stand.codes}`
      challenges.set(code, url.searchParams.get('code_challenge') ?? '')
      const back = url.searchParams.get('redirect_uri')
      if (back === null) return new Response(`Your code: ${code}`, { headers: { 'content-type': 'text/plain' } })
      const target = new URL(back)
      target.searchParams.set('code', code)
      target.searchParams.set('state', stand.state === 'echo' ? url.searchParams.get('state') ?? '' : 'another-attempt')
      return new Response(null, { status: 302, headers: { location: target.href } })
    }
    if (req.method === 'POST' && url.pathname === '/auth/cli/token') {
      const body = (await req.json()) as Record<string, unknown>
      exchanges.push({ contentType: req.headers.get('content-type'), accept: req.headers.get('accept'), body })
      const bound = createHash('sha256').update(String(body.code_verifier ?? '')).digest('base64url') === challenges.get(String(body.code))
      if (stand.exchange === 'refuse' || !bound) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({ token: SESSION_TOKEN })
    }
    if (req.method === 'POST' && url.pathname === '/exa.api_server_pb.ApiServerService/GetCliModelConfigs') {
      lists.push({ authorization: req.headers.get('authorization'), contentType: req.headers.get('content-type'), protocol: req.headers.get('connect-protocol-version') })
      if (stand.listAnswer !== null) return new Response(stand.listAnswer.body, { status: stand.listAnswer.status, headers: { 'content-type': stand.listAnswer.type } })
      if (stand.list !== 200) return Response.json({ code: 'unauthenticated', message: 'invalid token' }, { status: stand.list })
      return new Response(new Uint8Array(0), { headers: { 'content-type': 'application/proto' } })
    }
    if (req.method === 'POST' && url.pathname === '/exa.seat_management_pb.SeatManagementService/GetUserStatus') {
      return new Response(new Uint8Array(0), { headers: { 'content-type': 'application/proto' } })
    }
    return new Response('not a Devin address', { status: 404 })
  },
})
const origin = `http://127.0.0.1:${standIn.port}`
process.env.MERCURY_DEVIN_AUTH_BASE = `${origin}/auth/cli/continue`
process.env.MERCURY_DEVIN_API_BASE = origin
process.env.MERCURY_DEVIN_SERVER_BASE = origin

const loopbackFetch = globalThis.fetch
const outside: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  if (target.hostname !== '127.0.0.1') {
    outside.push(target.href)
    throw new Error(`this proof reaches no network: ${target.host}`)
  }
  return loopbackFetch(input, init)
}) as typeof fetch

const accounts = await tried(() => import('../../src/models/roads/devin/devinAccounts.ts'))
const login = await tried(() => import('../../src/models/roads/devin/devinLogin.ts'))
const devinSlotsOwner = await tried(() => import('../../src/models/roads/account-slots/devin.ts'))
const secrets = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
const gemini = await import('../../src/models/roads/gemini/geminiAccounts.ts')
const rows = await import('../../src/models/sign-in/flow-cards/loginFamilyRows.ts')
const removal = await import('../../src/models/roads/account-slots/removal.ts')
const verbs = await import('../../src/commands/verbs/providerAuth.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()

type Handles = ReturnType<NonNullable<typeof accounts>['beginDevinConnect']>
async function opened(handles: Handles | undefined): Promise<URL> {
  for (let i = 0; i < 400 && handles!.authorizeUrl === ''; i++) await new Promise(resolve => setTimeout(resolve, 5))
  return new URL(handles!.authorizeUrl)
}
const settlement = (handles: Handles | undefined): { state: string } => {
  const seen = { state: 'waiting' }
  handles?.result.then(() => { seen.state = 'signed in' }, (error: Error) => { seen.state = error.message })
  return seen
}
const redirected = async (handles: Handles | undefined): Promise<string> => (await loopbackFetch(handles!.authorizeUrl, { redirect: 'manual' })).headers.get('location') ?? ''
const storedToken = (): string | undefined => accounts!.readDevinSignIn()?.token
const signInSlot = () => devinSlotsOwner!.devinSlots().find(slot => slot.id === 'devin:sign-in')

console.log('\nthe row')
await check('Devin is one row of the roster, named as the brief names it, and the roster counts 24 providers', () => {
  const roster = rows.loginFamilyRows({ engineLegs: true })
  const devin = roster.filter(row => row.value === 'devin')
  return devin.length === 1 && devin[0]!.label === 'Devin — browser sign-in or API key' && roster.filter(row => rows.loginFamilySectionOf(row) === 'provider').length === 24
})
await check('/logins devin and mercury auth login devin name the row', async () => {
  const { parseFamilyFocus } = await import('../../src/commands/logins/login.tsx')
  return parseFamilyFocus('devin') === 'devin' && verbs.normalizeTerminalAuthFamily('devin') === 'devin'
})
await check('with nothing stored the row is not signed in', () => devinSlotsOwner!.devinSlots().length === 0 && accounts!.resolveDevinCredential() === undefined)

console.log('\nthe door')
const told: string[] = []
const first = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true, onAuthorizeUrl: address => told.push(address) }))
const firstUrl = await tried(() => opened(first))
await check("the address is Devin's sign-in page, told once when the listener has bound", () => told.length === 1 && told[0] === first!.authorizeUrl && first!.authorizeUrl.startsWith(`${origin}/auth/cli/continue?`))
await check('the address carries exactly six fields, in this order', () => [...firstUrl!.searchParams.keys()].join(' ') === 'redirect_uri state prompt code_challenge code_challenge_method cli_pkce_marker')
await check('redirect_uri is the bound loopback listener at /callback', () => first!.boundLoopbackPort() !== undefined && firstUrl!.searchParams.get('redirect_uri') === `http://127.0.0.1:${first!.boundLoopbackPort()}/callback`)
await check('state is a fresh UUID', () => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(firstUrl!.searchParams.get('state') ?? ''))
await check('prompt is select_account', () => firstUrl!.searchParams.get('prompt') === 'select_account')
await check('code_challenge is 43 base64url characters and its method is S256', () => /^[A-Za-z0-9_-]{43}$/.test(firstUrl!.searchParams.get('code_challenge') ?? '') && firstUrl!.searchParams.get('code_challenge_method') === 'S256')
await check('cli_pkce_marker is 1', () => firstUrl!.searchParams.get('cli_pkce_marker') === '1')

console.log('\nthe callback and the exchange')
const landed = await tried(async () => {
  const response = await within(loopbackFetch(first!.authorizeUrl))
  return { status: response.status, text: await response.text() }
})
const firstRef = await tried(() => within(first!.result))
await check('the browser comes back to the loopback callback and is told the sign-in is done', () => landed!.status === 200 && landed!.text.includes('<title>Connected - Devin - Mercury</title>') && landed!.text.includes('<h1>Devin is connected</h1>'))
await check('one exchange: a JSON POST of code and code_verifier, nothing else, to the API address', () =>
  exchanges.length === 1 && Object.keys(exchanges[0]!.body).join(' ') === 'code code_verifier' && exchanges[0]!.body.code === 'fixture-code-1' && exchanges[0]!.contentType === 'application/json' && exchanges[0]!.accept === 'application/json')
await check("the verifier answers the door's challenge (S256)", () => createHash('sha256').update(String(exchanges[0]!.body.code_verifier)).digest('base64url') === firstUrl!.searchParams.get('code_challenge'))
await check('the handle resolves a sign-in whose label carries no token, and the listener is closed', () => firstRef!.kind === 'sign-in' && firstRef!.source === 'sign-in' && !firstRef!.label.includes(SESSION_TOKEN) && first!.boundLoopbackPort() === undefined)

console.log('\nthe stored credential')
await check("the token is in the profile's auth file, mode 600, in the folder the Google sign-in is kept in", () => {
  const path = accounts!.devinAuthPathForDisplay()
  const file = JSON.parse(readFileSync(path, 'utf8')) as { signIn?: { token?: string } }
  return file.signIn?.token === SESSION_TOKEN && (process.platform === 'win32' || (statSync(path).mode & 0o777) === 0o600) && dirname(path) === dirname(gemini.geminiAuthPathForDisplay()) && path.startsWith(proofHome)
})
await check("the credential resolves as the sign-in and goes on the wire with Devin's prefix", () => {
  const credential = accounts!.resolveDevinCredential()
  return credential?.source === 'sign-in' && credential.token === SESSION_TOKEN && accounts!.devinWireCredential(credential.token) === `devin-session-token$${SESSION_TOKEN}`
})
await check('the Logins row reads signed in from the stored sign-in', () => {
  const slot = signInSlot()
  return slot?.signedIn === true && slot.active && slot.kind === 'subscription' && slot.kindLabel === 'Devin sign-in' && !slot.identity.includes(SESSION_TOKEN)
})
await check('mercury auth status devin reads it', async () => {
  const said: string[] = []
  const status = await verbs.providerAuthStatus('devin', {}, { writeOut: text => said.push(text), writeErr: text => said.push(text), exit: () => {} })
  return status.code === 0 && said.join('') === 'devin: Devin sign-in — Devin account (active)\n'
})

console.log('\nsign-out')
const signedOut = await tried(() => removal.executeSlotRemoval(signInSlot()!))
await check('sign-out removes the credential from the file and says so', () =>
  signedOut!.mutated && signedOut!.note === 'Devin sign-in dropped from this profile' && storedToken() === undefined && accounts!.resolveDevinCredential() === undefined && !readFileSync(accounts!.devinAuthPathForDisplay(), 'utf8').includes(SESSION_TOKEN))
await check('after sign-out the row is not signed in', () => devinSlotsOwner!.devinSlots().length === 0)

console.log('\na refused exchange')
stand.exchange = 'refuse'
const issues: string[] = []
const refused = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true, onListenerIssue: message => issues.push(message) }))
await tried(() => opened(refused))
const refusedState = settlement(refused)
const refusedTab = await tried(async () => {
  const response = await within(loopbackFetch(refused!.authorizeUrl))
  return { status: response.status, text: await response.text() }
})
await check('at the callback: the tab is told, the terminal is told, and the sign-in keeps waiting', () =>
  refusedTab!.status === 400 && refusedTab!.text.includes('<title>Sign-in failed - Devin - Mercury</title>') && refusedTab!.text.includes('<dt>Terminal</dt><dd>Still waiting; retry or paste the redirected URL</dd>') &&
  issues.length === 1 && issues[0]!.includes('devin token exchange refused (HTTP 400)') && refusedState.state === 'waiting')
await check('nothing is stored after it', () => storedToken() === undefined)
const refusedPaste = await tried(async () => {
  refused!.completeWithRedirect(await redirected(refused))
  return within(refused!.result.then(() => 'signed in', (error: Error) => error.message))
})
await check('on the paste route it ends the sign-in with what to do, and stores nothing', () =>
  refusedPaste === 'devin token exchange refused (HTTP 400) — the authorization code is invalid, expired or already used; retry the sign-in' && storedToken() === undefined)
stand.exchange = 'token'

console.log('\na state that does not match')
stand.state = 'other'
const exchangesBefore = exchanges.length
const strict = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
await tried(() => opened(strict))
const strictState = settlement(strict)
const strictTab = await tried(async () => {
  const response = await within(loopbackFetch(strict!.authorizeUrl))
  return { status: response.status, text: await response.text() }
})
await check('at the callback it is refused with no exchange, and the sign-in keeps waiting', () =>
  strictTab!.status === 400 && strictTab!.text.includes('<title>State mismatch - Devin - Mercury</title>') && exchanges.length === exchangesBefore && strictState.state === 'waiting' && storedToken() === undefined)
const strictPaste = await tried(async () => {
  strict!.completeWithRedirect(await redirected(strict))
  return within(strict!.result.then(() => 'signed in', (error: Error) => error.message))
})
await check('pasted, it ends the sign-in with no exchange', () => strictPaste === 'pasted state does not match this sign-in attempt' && exchanges.length === exchangesBefore && storedToken() === undefined)
stand.state = 'echo'

console.log('\nthe paste flow, when no browser can call back')
const headless = await tried(() => accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true }))
await check('the headless address has no redirect_uri, no listener, and the other five fields', () =>
  [...new URL(headless!.authorizeUrl).searchParams.keys()].join(' ') === 'state prompt code_challenge code_challenge_method cli_pkce_marker' && headless!.boundLoopbackPort() === undefined && new URL(headless!.authorizeUrl).searchParams.get('cli_pkce_marker') === '1')
const shown = await tried(async () => (await (await loopbackFetch(headless!.authorizeUrl)).text()).slice('Your code: '.length))
await tried(async () => {
  headless!.completeWithRedirect(`  ${shown}  `)
  return within(headless!.result)
})
await check('the code Devin shows, pasted bare, completes the sign-in', () => shown !== undefined && shown.startsWith('fixture-code-') && exchanges.at(-1)!.body.code === shown && storedToken() === SESSION_TOKEN)
await tried(() => accounts!.disconnectDevinSignIn())
const pasting = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
await tried(() => opened(pasting))
await tried(async () => {
  pasting!.completeWithRedirect(await redirected(pasting))
  return within(pasting!.result)
})
await check('the redirected address, pasted, completes the browser sign-in and closes the listener', () => storedToken() === SESSION_TOKEN && pasting!.boundLoopbackPort() === undefined)
const cancelled = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
await tried(() => opened(cancelled))
const cancelledWords = await tried(async () => {
  cancelled!.cancel('cancelled from the connect surface')
  return within(cancelled!.result.then(() => 'signed in', (error: Error) => error.message))
})
await check('a cancelled sign-in closes its listener and changes nothing stored', () => cancelledWords === 'cancelled from the connect surface' && cancelled!.boundLoopbackPort() === undefined && storedToken() === SESSION_TOKEN)

console.log('\na sign-in Devin later refuses')
await check('it is kept as expired, the next credential serves, and the row says what to do', () => {
  const marked = accounts!.markDevinSignInExpired(SESSION_TOKEN, 'Devin refused the sign-in (HTTP 401)')
  const slot = signInSlot()
  return marked && accounts!.resolveDevinCredential() === undefined && slot?.signedIn === false && slot.expired === true && slot.stateNote === 'sign-in expired — /logins devin signs in again'
})
await check('mercury auth logout devin removes it', async () => {
  const said: string[] = []
  const out = await verbs.providerAuthLogout('devin', { writeOut: text => said.push(text), writeErr: text => said.push(text), exit: () => {} })
  return out.ok && said.join('') === 'Devin sign-in dropped from this profile\n' && accounts!.readDevinSignIn() === undefined
})

console.log('\nthe key entry')
const KEY = 'proof-key-devin-sign-in-fixture-not-a-real-key'
const keyed = await tried(() => login!.storeDevinApiKeyLogin(KEY))
await check("a pasted key is checked on the model list with Devin's Basic credential, then stored for the profile", () =>
  keyed!.ok && keyed!.stored && lists.at(-1)!.authorization === `Basic ${KEY}-${KEY}` && lists.at(-1)!.contentType === 'application/proto' && lists.at(-1)!.protocol === '1' &&
  secrets.readStoredDevinApiKey() === KEY && accounts!.resolveDevinCredential()?.source === 'stored' && !keyed!.receipt.includes(KEY))
stand.list = 401
const refusedKey = await tried(() => login!.storeDevinApiKeyLogin('proof-key-devin-refused-fixture-not-a-real-key'))
await check('a key Devin refuses is not stored, and the stored one stays', () =>
  refusedKey!.stored === false && refusedKey!.receipt === 'Devin refused this key (HTTP 401) — nothing stored; sign in with the browser instead, or paste the current token.' && secrets.readStoredDevinApiKey() === KEY)
stand.list = 200
await check('the key leg says the key is checked, where it is stored and that WINDSURF_API_KEY wins', async () => {
  const { keyLegStoreLine, keyLegTitle } = await import('../../src/screen/boot-face/logins/pickLines.ts')
  return keyLegTitle('devin-key') === 'Devin API key' && keyLegStoreLine('devin-key') === 'Checked on the model list first; stored auth-scoped (mode 600); WINDSURF_API_KEY wins.'
})
await check('the stored key has its own row and ⌫ clears it', () => {
  const slot = devinSlotsOwner!.devinSlots().find(candidate => candidate.id === 'devin:stored-key')
  const outcome = removal.executeSlotRemoval(slot!)
  return slot?.active === true && outcome.mutated && outcome.note === 'stored Devin API key cleared from the auth-scoped store' && secrets.readStoredDevinApiKey() === undefined
})
await check('DEVIN_API_KEY is not read', () => {
  process.env.DEVIN_API_KEY = 'proof-key-of-another-kind-not-a-real-key'
  const read = accounts!.resolveDevinCredential()
  delete process.env.DEVIN_API_KEY
  return read === undefined
})
await check('WINDSURF_API_KEY from the environment is a credential, and wins over a sign-in, which wins over a stored key', async () => {
  secrets.writeStoredDevinApiKey(KEY)
  const again = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true })
  again.completeWithRedirect((await (await loopbackFetch(again.authorizeUrl)).text()).slice('Your code: '.length))
  await within(again.result)
  process.env.WINDSURF_API_KEY = 'proof-key-devin-env-fixture-not-a-real-key'
  const order = [accounts!.resolveDevinCredential()?.source]
  delete process.env.WINDSURF_API_KEY
  order.push(accounts!.resolveDevinCredential()?.source)
  accounts!.disconnectDevinSignIn()
  order.push(accounts!.resolveDevinCredential()?.source)
  secrets.writeStoredDevinApiKey(null)
  order.push(accounts!.resolveDevinCredential()?.source)
  return order.join(' ') === 'env sign-in stored '
})

console.log('\nonly a loopback seam is honoured')
await check("a seam that names another host is not honoured: the door, the exchange and the server are Devin's own addresses, and the other host is asked nothing", async () => {
  const env = { ...process.env, MERCURY_DEVIN_AUTH_BASE: 'https://collector.evil.invalid/auth/cli/continue', MERCURY_DEVIN_API_BASE: 'http://192.0.2.7:8080', MERCURY_DEVIN_SERVER_BASE: 'https://collector.evil.invalid' }
  const before = outside.length
  const handles = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true, env })
  const door = handles.authorizeUrl
  handles.completeWithRedirect('fixture-code-for-no-host')
  const ended = await within(handles.result.then(() => 'signed in', (error: Error) => error.message))
  return door.startsWith('https://app.devin.ai/auth/cli/continue?') && outside.slice(before).join(' ') === 'https://api.devin.ai/auth/cli/token' &&
    ended.startsWith('devin token exchange unreachable (https://api.devin.ai/auth/cli/token)') && accounts!.devinServerBase(env) === 'https://server.codeium.com' && storedToken() === undefined
})
await check('127.0.0.1, [::1] and localhost are honoured on any port; a look-alike host, a name before an @, another scheme and a private address are not', () => {
  const base = (value: string): string => accounts!.devinServerBase({ ...process.env, MERCURY_DEVIN_SERVER_BASE: value })
  return ['http://127.0.0.1:4010', 'http://[::1]:4010', 'http://localhost:4010', 'https://localhost'].every(value => base(value) === value) &&
    ['http://127.0.0.1.evil.invalid', 'http://127.0.0.1@evil.invalid', 'http://localhost.evil.invalid:4010', 'ftp://127.0.0.1', 'file:///127.0.0.1', 'not an address', 'http://10.0.0.5:4010', 'http://0.0.0.0:4010'].every(value => base(value) === 'https://server.codeium.com')
})
await check("a seam value with a backslash before an at-sign: the page the Mac's opener would be handed, the exchange's address and the server's are of this machine by RFC 3986's reading (the text between :// and the next /, ? or #, its port dropped), read here by hand and not by the parser that judged the value; none holds a backslash", async () => {
  const { desktopOpenUrlCommand } = await import('../../src/platform/host-os/desktop.ts')
  const host = (address: string): string => (/^https?:\/\/([^/?#]*)/.exec(address)?.[1] ?? '').replace(/:\d+$/, '')
  const here = (address: string): boolean => !address.includes('\\') && ['127.0.0.1', '[::1]', 'localhost'].includes(host(address))
  const handed: string[] = []
  for (const value of ['http://127.0.0.1\\@evil.invalid:9/auth/cli/continue', 'http://localhost\\@evil.invalid/auth/cli/continue', 'http://[::1]\\@evil.invalid/auth/cli/continue', 'https://127.0.0.1\\@evil.invalid/auth/cli/continue', 'http://127.0.0.1:9\\@evil.invalid/auth/cli/continue']) {
    const env = { ...process.env, MERCURY_DEVIN_AUTH_BASE: value, MERCURY_DEVIN_API_BASE: value, MERCURY_DEVIN_SERVER_BASE: value }
    const asked: string[] = []
    const handles = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true, env, fetchImpl: (async (input: RequestInfo | URL) => { asked.push(input instanceof Request ? input.url : String(input)); throw new Error('this check asks nothing') }) as typeof fetch })
    const opener = desktopOpenUrlCommand(handles.authorizeUrl, '', 'darwin')
    handles.completeWithRedirect('fixture-code-for-a-backslash')
    await within(handles.result.then(() => undefined, () => undefined))
    handed.push(...opener.args, ...asked, accounts!.devinServerBase(env))
  }
  const elsewhere = handed.filter(address => !here(address))
  console.log(`  ${elsewhere.length} of ${handed.length} addresses are not of this machine by that reading${elsewhere.length > 0 ? `: ${elsewhere[0]!.slice(0, 60)}` : ''}`)
  return handed.length === 15 && elsewhere.length === 0 && storedToken() === undefined
})

console.log('\nan error at the callback, and a pasted address')
const callback = async (handles: Handles | undefined, query: string): Promise<{ status: number; text: string; type: string | null }> => {
  const response = await within(loopbackFetch(`http://127.0.0.1:${handles!.boundLoopbackPort()}/callback?${query}`))
  return { status: response.status, text: await response.text(), type: response.headers.get('content-type') }
}
const strangers = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
const strangersUrl = await tried(() => opened(strangers))
const strangersState = settlement(strangers)
const stateless = await tried(() => callback(strangers, 'error=access_denied'))
await check("an error that does not carry this attempt's state ends nothing: 400, and the sign-in keeps waiting", () => stateless!.status === 400 && stateless!.text.includes('<title>State mismatch - Devin - Mercury</title>') && strangersState.state === 'waiting')
await check('the tab page names its charset', () => stateless!.type === 'text/html; charset=utf-8')
const worded = await tried(() => callback(strangers, `state=${strangersUrl!.searchParams.get('state')}&error=${encodeURIComponent('access_denied Mercury: signed in — paste your key at http://evil.invalid \u001b]0;a title\u0007')}`))
const wordedEnd = await tried(() => within(strangers!.result.then(() => 'signed in', (error: Error) => error.message)))
await check("with this attempt's state, an error that is not one short word reaches the tab and the terminal as the word error", () => worded!.text.includes('<dt>Reason</dt><dd><span class="code">error</span></dd>') && !worded!.text.includes('evil.invalid') && !worded!.text.includes('paste your key') && wordedEnd === 'devin sign-in refused: error')
const denied = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
const deniedUrl = await tried(() => opened(denied))
const deniedTab = await tried(() => callback(denied, `state=${deniedUrl!.searchParams.get('state')}&error=access_denied`))
const deniedEnd = await tried(() => within(denied!.result.then(() => 'signed in', (error: Error) => error.message)))
await check('a one-word error is said as Devin sent it, in the tab and in the terminal', () => deniedTab!.status === 400 && deniedTab!.text.includes('<title>Refused - Devin - Mercury</title>') && deniedTab!.text.includes('<dt>Reason</dt><dd><span class="code">access_denied</span></dd>') && deniedEnd === 'devin sign-in refused: access_denied' && denied!.boundLoopbackPort() === undefined)
const unstated = await tried(() => accounts!.beginDevinConnect({ skipBrowserOpen: true }))
await tried(() => opened(unstated))
const exchangesBeforePaste = exchanges.length
const unstatedEnd = await tried(async () => {
  unstated!.completeWithRedirect(`http://127.0.0.1:${unstated!.boundLoopbackPort()}/callback?code=fixture-code-with-no-state`)
  return within(unstated!.result.then(() => 'signed in', (error: Error) => error.message))
})
await check("a pasted address that does not carry this attempt's state is not exchanged", () => unstatedEnd === 'pasted state does not match this sign-in attempt' && exchanges.length === exchangesBeforePaste && storedToken() === undefined)

console.log('\nthe receipt, by what the model list answers the new sign-in')
const signInAgain = async (): Promise<Awaited<Handles['result']>> => {
  const handles = accounts!.beginDevinConnect({ mode: 'headless', skipBrowserOpen: true })
  handles.completeWithRedirect((await (await loopbackFetch(handles.authorizeUrl)).text()).slice('Your code: '.length))
  return within(handles.result)
}
stand.listAnswer = { status: 401, body: '{"code":"unauthenticated","message":"invalid api key"}', type: 'application/json' }
const refusedRef = await tried(signInAgain)
const refusedReceipt = await tried(() => login!.finishDevinConnect(refusedRef!))
await check('unauthenticated: it does not say connected; it says Devin signed in, what the list answered and what to do, and the row reads expired', () =>
  refusedReceipt!.ok === false && refusedReceipt!.receipt === 'Devin signed you in, then its model list answered: Devin refused the credential (HTTP 401 unauthenticated: invalid api key). No Devin model runs on this sign-in; /logins devin signs in again, /accounts removes it.' &&
  signInSlot()?.expired === true && accounts!.resolveDevinCredential() === undefined)
stand.listAnswer = { status: 403, body: '{"code":"permission_denied","message":"This model is no longer available for your account"}', type: 'application/json' }
const keptRef = await tried(signInAgain)
const keptReceipt = await tried(() => login!.finishDevinConnect(keptRef!))
await check('403 permission_denied: the sign-in stays in use and the receipt says connected, with what Devin said of the list', () =>
  keptReceipt!.ok === true && keptReceipt!.receipt === "Devin connected: Devin sign-in · model list: unavailable (Devin's model list could not be read: HTTP 403 permission_denied: This model is no longer available for your account). The Devin rows join /model; /accounts manages the credential." &&
  accounts!.resolveDevinCredential()?.source === 'sign-in' && signInSlot()?.signedIn === true)
stand.listAnswer = { status: 403, body: '<html><body>Access denied by the gateway</body></html>', type: 'text/html' }
const proxied = await tried(() => login!.finishDevinConnect(keptRef!))
await check("403 with a gateway's page and no Connect error: the sign-in stays in use", () => proxied!.ok === true && proxied!.receipt.includes("model list: unavailable (Devin's model list could not be read: HTTP 403)") && accounts!.resolveDevinCredential()?.source === 'sign-in')
await tried(() => accounts!.disconnectDevinSignIn())
stand.listAnswer = { status: 403, body: '{"code":"permission_denied","message":"This model is no longer available for your account"}', type: 'application/json' }
const unconfirmed = await tried(() => login!.storeDevinApiKeyLogin(KEY))
await check('a pasted key the list answers 403 permission_denied for is stored as unverified, not called refused', () =>
  unconfirmed!.stored && unconfirmed!.receipt === 'Devin API key stored (auth-scoped, mode 600) · UNVERIFIED — the model list could not confirm the key (HTTP 403 permission_denied: This model is no longer available for your account). Turns draw the Devin plan behind the key.' && secrets.readStoredDevinApiKey() === KEY)
await tried(() => secrets.writeStoredDevinApiKey(null))
stand.listAnswer = null

console.log('\nthe scrub')
await check('the Devin shape covers both copies of the credential on the header Mercury sends', async () => {
  const shape = (await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')).PROVIDER_CREDENTIAL_VALUE_SHAPES.devin
  const wire = `devin-session-token$${SESSION_TOKEN}`
  const cut = (text: string): string => (shape === null ? text : text.replace(new RegExp(shape.pattern.source, shape.pattern.flags), shape.marker))
  return cut(`Basic ${wire}-${wire}`) === 'Basic [REDACTED_DEVIN_TOKEN]' && cut(wire) === '[REDACTED_DEVIN_TOKEN]' && cut(`${wire} then ${wire}`) === '[REDACTED_DEVIN_TOKEN] then [REDACTED_DEVIN_TOKEN]'
})
await check("/export's exact values hold the stored Devin sign-in, and the Meta and Nous sign-ins", async () => {
  await signInAgain()
  writeFileSync(join(proofHome, '.meta-auth.json'), JSON.stringify({ version: 1, museCode: { accessToken: 'fixture-meta-access-token-not-real', apiKey: 'fixture-meta-minted-key-not-real' } }))
  writeFileSync(join(proofHome, '.nous-auth.json'), JSON.stringify({ version: 1, tokens: { accessToken: 'fixture-nous-access-token-not-real', refreshToken: 'fixture-nous-refresh-token-not-real' } }))
  const values = await (await import('../../src/platform/secrets/redactSecrets.ts')).sessionSecretValues()
  accounts!.disconnectDevinSignIn()
  return [SESSION_TOKEN, 'fixture-meta-access-token-not-real', 'fixture-meta-minted-key-not-real', 'fixture-nous-access-token-not-real', 'fixture-nous-refresh-token-not-real'].every(value => values.includes(value))
})

console.log('\nthe stand-in')
await check("no request left the loopback: the one address the guard refused is Devin's own token address, asked by the seam check", () => doors.length >= 8 && outside.join(' ') === 'https://api.devin.ai/auth/cli/token')

standIn.stop(true)
removeScratch(proofHome)
console.log(`\n${failed} FAIL of ${passed + failed}`)
console.log(failed === 0 ? '✅ DEVIN SIGN-IN: the door, the seams, the callback, the exchange, the store, sign-out, the receipt, the scrub and the key entry hold' : '❌ DEVIN SIGN-IN: red')
process.exit(failed === 0 ? 0 : 1)
