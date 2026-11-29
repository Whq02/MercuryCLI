#!/usr/bin/env bun
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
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

const FIX = 'change the door, the exchange or the store in src/models/roads/devin/devinAccounts.ts, the key entry in src/models/roads/devin/devinLogin.ts, the slots in src/models/roads/account-slots/devin.ts or the row in src/models/sign-in/flow-cards/loginFamilyRows.ts, whichever this check names'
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
const stand = { exchange: 'token' as 'token' | 'refuse', state: 'echo' as 'echo' | 'other', list: 200, codes: 0 }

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
await check('Devin is one row of the roster, named as the brief names it, and the roster counts 23 providers', () => {
  const roster = rows.loginFamilyRows({ engineLegs: true })
  const devin = roster.filter(row => row.value === 'devin')
  return devin.length === 1 && devin[0]!.label === 'Devin — browser sign-in or API key' && roster.length === 23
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
await check('the browser comes back to the loopback callback and is told the sign-in is done', () => landed!.status === 200 && landed!.text === 'Mercury: Devin signed in. You can close this tab.')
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
  refusedTab!.status === 400 && refusedTab!.text === 'Mercury: Devin refused this authorization code — the sign-in is still waiting; retry from the terminal or paste the redirected URL.' &&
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
  strictTab!.status === 400 && strictTab!.text === 'Mercury: sign-in state mismatch — return to the terminal and retry.' && exchanges.length === exchangesBefore && strictState.state === 'waiting' && storedToken() === undefined)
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

console.log('\nthe stand-in')
await check('every door the proof opened was the stand-in, and no request left the loopback', () => doors.length >= 8 && outside.length === 0)

standIn.stop(true)
removeScratch(proofHome)
console.log(`\n${failed} FAIL of ${passed + failed}`)
console.log(failed === 0 ? '✅ DEVIN SIGN-IN: the door, the callback, the exchange, the store, sign-out and the key entry hold' : '❌ DEVIN SIGN-IN: red')
process.exit(failed === 0 ? 0 : 1)
