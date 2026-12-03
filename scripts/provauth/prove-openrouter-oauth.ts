#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'

import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
  if (!cond) console.log('         fix beginOpenrouterConnect (URL, exchange, listener), the key resolvers or disconnectOpenrouterOauthKey in src/models/roads/openrouter/openrouterAccounts.ts, or the stored key in src/models/sign-in/account-ledger/providerSecrets.ts')
}

console.log('============================================================')
console.log(' PROVAUTH — OpenRouter PKCE connect (fixture rig)')
console.log('============================================================')

const savedEnv: Record<string, string | undefined> = {}
for (const key of [
  'OPENROUTER_API_KEY',
  'MERCURY_CONFIG_DIR',
  'MERCURY_AUTH_SCOPE_DIR',
  'MERCURY_OPENROUTER_AUTH_BASE',
  'MERCURY_OPENROUTER_API_BASE',
]) {
  savedEnv[key] = process.env[key]
  delete process.env[key]
}
process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'prove-openrouter-oauth-'))
process.env.MERCURY_OPENROUTER_AUTH_BASE = 'https://fixture.invalid/auth'
process.env.MERCURY_OPENROUTER_API_BASE = 'https://fixture.invalid/api/v1'

const accounts = await import('../../src/models/roads/openrouter/openrouterAccounts.js')
const secrets = await import('../../src/models/sign-in/account-ledger/providerSecrets.js')
const { posixFileModesApply } = await import('../../src/platform/host-os/files.ts')
const {
  beginOpenrouterConnect,
  disconnectOpenrouterOauthKey,
  openrouterAuthPathForDisplay,
  readMintedOpenrouterKey,
  resolveOpenrouterAccount,
  resolveOpenrouterApiKey,
  resolveOpenrouterRequestAuth,
} = accounts

const FIXTURE_KEY = 'sk-or-v1-FIXTUREKEY0000000000'

interface ExchangeSeen {
  url: string
  body: Record<string, unknown>
}

function exchangeFetch(
  seen: ExchangeSeen[],
  respond: (body: Record<string, unknown>) => Response = () =>
    new Response(JSON.stringify({ key: FIXTURE_KEY }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
): typeof fetch {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    seen.push({ url: String(url), body })
    return respond(body)
  }) as unknown as typeof fetch
}

async function opened(handles: ReturnType<typeof beginOpenrouterConnect>): Promise<URL> {
  for (let i = 0; i < 400 && handles.authorizeUrl === ''; i++) await new Promise(resolve => setTimeout(resolve, 5))
  return new URL(handles.authorizeUrl)
}

{
  const told: string[] = []
  const handles = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: exchangeFetch([]), onAuthorizeUrl: address => told.push(address) })
  const url = await opened(handles)
  check('the address is told once, when the listener has bound, and it is the handle\'s own', told.length === 1 && told[0] === handles.authorizeUrl, JSON.stringify(told))
  check('authorize URL rides the PINNED base', handles.authorizeUrl.startsWith('https://fixture.invalid/auth?'))
  const challenge = url.searchParams.get('code_challenge') ?? ''
  check('S256 method stated', url.searchParams.get('code_challenge_method') === 'S256')
  check('browser variant carries a LITERAL-127.0.0.1 callback_url (matches the bound listener)', url.searchParams.get('callback_url') === `http://127.0.0.1:${handles.boundLoopbackPort()}/auth/callback`, String(url.searchParams.get('callback_url')))
  check('browser variant states key_label too', url.searchParams.get('key_label') === 'Mercury')
  check('no client id and no state (the documented protocol)', !url.searchParams.has('client_id') && !url.searchParams.has('state'))
  check('challenge present and base64url-shaped', /^[A-Za-z0-9_-]{40,50}$/.test(challenge))
  handles.cancel('shape leg done')
  await handles.result.catch(() => {})

  const headless = beginOpenrouterConnect({ mode: 'headless', skipBrowserOpen: true, fetchImpl: exchangeFetch([]) })
  const headlessUrl = new URL(headless.authorizeUrl)
  check('headless variant states key_label and NO callback_url', headlessUrl.searchParams.get('key_label') === 'Mercury' && !headlessUrl.searchParams.has('callback_url'))
  headless.cancel('shape leg done')
  await headless.result.catch(() => {})
}

{
  const seen: ExchangeSeen[] = []
  const handles = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: exchangeFetch(seen) })
  const challenge = (await opened(handles)).searchParams.get('code_challenge') ?? ''
  handles.completeWithRedirect('http://localhost:1456/auth/callback?code=FIXTURE-CODE-1')
  const ref = await handles.result
  check('exchange POSTed to the PINNED api base /auth/keys', seen.length === 1 && seen[0]!.url === 'https://fixture.invalid/api/v1/auth/keys')
  check('exchange body carries code + verifier + S256', seen[0]!.body.code === 'FIXTURE-CODE-1' && typeof seen[0]!.body.code_verifier === 'string' && seen[0]!.body.code_challenge_method === 'S256')
  const verifier = String(seen[0]!.body.code_verifier)
  check(
    'the challenge in the URL IS S256(verifier) — the PKCE binding',
    createHash('sha256').update(verifier).digest('base64url') === challenge,
  )
  check('resolved ref: oauth-key kind, no secret in the label', ref.kind === 'oauth-key' && !ref.label.includes(FIXTURE_KEY))
  const minted = readMintedOpenrouterKey()
  check('minted key persisted with mintedAtMs', minted?.key === FIXTURE_KEY && typeof minted?.mintedAtMs === 'number')
  if (posixFileModesApply()) {
    const mode = statSync(openrouterAuthPathForDisplay()).mode & 0o777
    check('auth store mode 600', mode === 0o600, `mode ${mode.toString(8)}`)
  } else console.log('  [SKIP] auth store mode 600 — POSIX file modes do not apply on this platform (posixFileModesApply)')
  check('resolution source is oauth', resolveOpenrouterApiKey()?.source === 'oauth')
  const auth = resolveOpenrouterRequestAuth()
  check('request auth: pinned base + bearer header', auth?.baseUrl === 'https://fixture.invalid/api/v1' && auth?.headers.authorization === `Bearer ${FIXTURE_KEY}`)
}

{
  secrets.writeStoredOpenrouterApiKey('sk-or-v1-STOREDKEY000000000000')
  check('oauth outranks the stored manual key', resolveOpenrouterApiKey()?.source === 'oauth')
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-ENVKEY0000000000000000'
  check('env outranks everything (the louder word)', resolveOpenrouterApiKey()?.source === 'env')
  check('account ref labels the env source, never the value', resolveOpenrouterAccount()?.label === 'OpenRouter API key (env)')
  delete process.env.OPENROUTER_API_KEY
  disconnectOpenrouterOauthKey()
  check('disconnect drops ONLY the minted key — stored key still resolves', resolveOpenrouterApiKey()?.source === 'stored' && readMintedOpenrouterKey() === undefined)
  secrets.writeStoredOpenrouterApiKey(null)
  check('cleared store resolves to nothing', resolveOpenrouterApiKey() === undefined)
}

{
  const seen: ExchangeSeen[] = []
  const handles = beginOpenrouterConnect({ mode: 'headless', skipBrowserOpen: true, fetchImpl: exchangeFetch(seen) })
  handles.completeWithRedirect('  FIXTURE-CODE-2  ')
  await handles.result
  check('bare-code paste exchanges (trimmed)', seen[0]?.body.code === 'FIXTURE-CODE-2')
  disconnectOpenrouterOauthKey()
}

{
  const rejecting = exchangeFetch([], () => new Response('{}', { status: 403 }))
  const handles = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: rejecting })
  handles.completeWithRedirect('http://localhost:1456/auth/callback?code=EXPIRED')
  const outcome = await handles.result.then(
    () => 'resolved',
    (error: Error) => error.message,
  )
  check('403 ⇒ rejected with the 10-minute expiry copy', typeof outcome === 'string' && outcome.includes('10 minutes'), String(outcome))
  check('nothing persisted on a failed exchange', readMintedOpenrouterKey() === undefined)
}

{
  const seen: ExchangeSeen[] = []
  const notices: string[] = []
  const selectiveExchange: typeof fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    seen.push({ url: String(url), body })
    return body.code === 'REAL-CODE'
      ? new Response(JSON.stringify({ key: FIXTURE_KEY }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      : new Response('{}', { status: 403 })
  }) as unknown as typeof fetch
  const handles = beginOpenrouterConnect({
    skipBrowserOpen: true,
    fetchImpl: selectiveExchange,
    onListenerIssue: message => notices.push(message),
  })
  let port: number | undefined
  for (let i = 0; i < 100 && port === undefined; i++) {
    port = handles.boundLoopbackPort()
    if (port === undefined) await new Promise(resolve => setTimeout(resolve, 10))
  }
  check('listener bound on a free port of its own, never the old fixed one', typeof port === 'number' && port! > 0 && port !== 1456)
  const junk = await fetch(`http://127.0.0.1:${port}/auth/callback?code=JUNK-SCAN-HIT`)
  check('junk hit answers 400 with the still-waiting copy', junk.status === 400 && (await junk.text()).includes('<dt>Terminal</dt><dd>Still waiting; retry or paste the redirected URL</dd>'))
  check('the junk refusal surfaces as a listener note, not a flow abort', notices.length === 1 && notices[0]!.includes('still listening'))
  const real = await fetch(`http://127.0.0.1:${port}/auth/callback?code=REAL-CODE`)
  check('the REAL redirect then completes the SAME flow (200 connected)', real.status === 200 && (await real.text()).includes('connected'))
  const ref = await handles.result
  check('flow settles on the minted identity after surviving the junk hit', ref.kind === 'oauth-key')
  check('both codes exchanged in order against the pinned base', seen.length === 2 && seen[0]!.body.code === 'JUNK-SCAN-HIT' && seen[1]!.body.code === 'REAL-CODE' && seen.every(s => s.url.startsWith('https://fixture.invalid/')))
  check('the successful mint persisted', readMintedOpenrouterKey()?.key === FIXTURE_KEY)
  const dead = await fetch(`http://127.0.0.1:${port}/auth/callback?code=LATE`).then(
    () => 'answered',
    () => 'refused',
  )
  check('the listener closes after success (no lingering socket)', dead === 'refused')
  disconnectOpenrouterOauthKey()
}

{
  const told: string[] = []
  let release: () => void = () => {}
  const released = new Promise<void>(resolve => { release = resolve })
  const heldExchange: typeof fetch = async () => {
    await released
    return new Response(JSON.stringify({ key: FIXTURE_KEY }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const handles = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: heldExchange, onAuthorizeUrl: address => told.push(address) })
  handles.completeWithRedirect('PASTED-BEFORE-THE-LISTENER-BOUND')
  await new Promise(resolve => setTimeout(resolve, 150))
  check('a sign-in finished by a pasted code before its listener bound hands out no address after it', told.length === 0 && handles.authorizeUrl === '', JSON.stringify(told))
  release()
  await handles.result
  disconnectOpenrouterOauthKey()

  const lateTold: string[] = []
  const lateIssues: string[] = []
  const cancelled = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: exchangeFetch([]), onAuthorizeUrl: address => lateTold.push(address), onListenerIssue: message => lateIssues.push(message) })
  cancelled.cancel('cancelled in the tick it began')
  await cancelled.result.catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 150))
  check('a connect cancelled in the tick it began hands out no address and names no listener', lateTold.length === 0 && lateIssues.length === 0 && cancelled.authorizeUrl === '' && cancelled.boundLoopbackPort() === undefined, JSON.stringify({ lateTold, lateIssues }))
}

{
  const seen: ExchangeSeen[] = []
  const handles = beginOpenrouterConnect({ skipBrowserOpen: true, fetchImpl: exchangeFetch(seen) })
  handles.completeWithRedirect('   ')
  const outcome = await handles.result.then(
    () => 'resolved',
    (error: Error) => error.message,
  )
  check('empty paste ⇒ honest rejection, zero exchange calls', outcome !== 'resolved' && seen.length === 0)
}

{
  const file = ((): string => {
    try {
      return readFileSync(openrouterAuthPathForDisplay(), 'utf8')
    } catch {
      return ''
    }
  })()
  check('display path accessor returns the path, not contents', openrouterAuthPathForDisplay().endsWith('.openrouter-auth.json'))
  check('post-disconnect store carries no minted key', !file.includes(FIXTURE_KEY))
}

for (const [key, value] of Object.entries(savedEnv)) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

console.log('============================================================')
if (failures > 0) {
  console.error(`❌ ${failures} openrouter-oauth proof(s) failed`)
  process.exit(1)
}
console.log('✅ OPENROUTER PKCE CONNECT PROVEN (fixture rig; the listener takes a free port of its own — a real browser against openrouter.ai = DEFERRED-LIVE)')
