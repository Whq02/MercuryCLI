import { createServer, type Server } from 'node:http'
import { withDeadline } from '../../../platform/async/deadline.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { createSignInResultSlot } from '../../../platform/network/signInResultSlot.js'
import { signInPageLook } from '../../../screen/widgets/signInPageLook.js'
import { generateCodeChallenge, generateCodeVerifier, generateState } from '../oauth/crypto.js'
import { awaitGrant, loginOfAnswer, positive, post, refusedWith, signInRenewals, type Renewal } from './renewals.js'
import { SignInStopped, type BrowserGrant, type CodeGrant, type DeviceGrant, type GrantAnswer, type GrantCode, type Loopback, type SignInFlows, type SignInUi } from './signIn.js'

const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const DEVICE_INTERVAL_SECONDS = 5
const DEVICE_LIFETIME_SECONDS = 300

export interface SignInLanding {
  ok: boolean
  who?: string
}

interface Flow extends Renewal {
  ui: SignInUi
  landed: Promise<SignInLanding>
}

async function deviceGrant(run: Flow, grant: DeviceGrant): Promise<GrantAnswer> {
  const { label, io } = run
  const opts = grant.headers ? { headers: grant.headers } : {}
  const verifier = grant.pkce === true ? generateCodeVerifier() : undefined
  if (verifier !== undefined) io.secret(verifier)
  const started = await post(io, grant.deviceUrl, {
    client_id: grant.clientId,
    ...(grant.scope ? { scope: grant.scope } : {}),
    ...(verifier !== undefined ? { code_challenge: generateCodeChallenge(verifier), code_challenge_method: 'S256' } : {}),
  }, opts)
  const { device_code: deviceCode, user_code: userCode, verification_uri: page, verification_uri_complete: pageWithCode } = started.body
  if (started.status !== 200 || typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof page !== 'string') {
    throw new Error(`${label} did not start the sign-in (${refusedWith(started)}); try again.`)
  }
  io.secret(deviceCode)
  run.ui.open({ url: typeof pageWithCode === 'string' ? pageWithCode : page, code: userCode })
  const body = await awaitGrant<Record<string, unknown>>(run, {
    intervalMs: (positive(started.body.interval) ? started.body.interval : DEVICE_INTERVAL_SECONDS) * 1000,
    expiresInMs: (positive(started.body.expires_in) ? started.body.expires_in : DEVICE_LIFETIME_SECONDS) * 1000,
    poll: async () => {
      const polled = await post(io, grant.tokenUrl, { grant_type: DEVICE_CODE_GRANT, client_id: grant.clientId, device_code: deviceCode, ...(verifier !== undefined ? { code_verifier: verifier } : {}) }, opts)
      const error = polled.body.error
      if (polled.status === 200 && error === undefined) return { state: 'granted', value: polled.body }
      if (error === 'authorization_pending') return { state: 'pending' }
      if (error === 'slow_down') return { state: 'slow-down', ...(positive(polled.body.interval) ? { intervalMs: polled.body.interval * 1000 } : {}) }
      if (error === 'expired_token') throw new Error(`${label}'s code ran out before it was approved; start the sign-in again.`)
      if (error === 'access_denied') throw new Error(`${label} sign-in was declined in the browser; nothing was stored.`)
      throw new Error(`${label} refused the sign-in (${refusedWith(polled)}); start it again.`)
    },
  })
  return { login: loginOfAnswer(run, body), body }
}

function bound(server: Server, host: string, ports: readonly number[]): Promise<number | undefined> {
  return new Promise(resolve => {
    const [port, ...others] = ports
    if (port === undefined) return resolve(undefined)
    const taken = (): void => void bound(server, host, others).then(resolve)
    server.once('error', taken)
    server.listen(port, host, () => {
      server.removeListener('error', taken)
      const address = server.address()
      resolve(typeof address === 'object' && address !== null ? address.port : port)
    })
  })
}

interface Arrival {
  code: Promise<string>
  take(code: string): void
  fail(error: unknown): void
}

function arrival(): Arrival {
  let take!: (code: string) => void
  let fail!: (error: unknown) => void
  const code = new Promise<string>((resolve, reject) => {
    take = resolve
    fail = reject
  })
  code.catch(passedOver)
  return { code, take, fail }
}

async function listenForCode(run: Flow, redirect: Loopback, state: string, arrives: Arrival): Promise<{ port: number; end(): void } | undefined> {
  const answers = createSignInResultSlot({
    roadKind: 'sign-in',
    look: signInPageLook(),
    providerName: run.label,
    callbackPath: redirect.path,
    expectedState: () => state,
    redeem: async taken => {
      arrives.take(taken)
      const landing = await run.landed
      return landing.ok ? { outcome: 'connected', ...(landing.who !== undefined ? { accountLabel: landing.who } : {}) } : { outcome: 'exchange-failed', failure: new Error(`${run.label} sign-in did not finish`) }
    },
    refused: ({ word }) => {
      arrives.fail(new Error(`${run.label} refused the sign-in in the browser (${word}); start it again.`))
      return {}
    },
    shut: () => server.close(),
  })
  const server = createServer((request, response) => answers.handle(request, response))
  const port = await bound(server, redirect.host, redirect.anyPort === true ? [redirect.port, 0] : [redirect.port])
  if (port === undefined) return undefined
  server.on('error', passedOver)
  server.unref()
  return { port, end: () => answers.end() }
}

function codeOf(pasted: string, state: string, label: string, pkce: boolean): string {
  const text = pasted.trim()
  const query = !text.includes('://') && /(?:^|[?&])(?:code|error)=/.test(text) ? text.replace(/^\?/, '') : undefined
  const url = query !== undefined ? new URL(`https://pasted.invalid/?${query}`) : /:\/\/|\?/.test(text) && URL.canParse(text) ? new URL(text) : undefined
  const refused = url?.searchParams.get('error')
  if (refused) throw new Error(`${label} refused the sign-in in the browser (${refused}); start it again.`)
  if (url === undefined && !pkce && !text.includes('#')) throw new Error(`Paste the whole address the browser ended on: a code alone does not say which sign-in it belongs to. Start the ${label} sign-in again.`)
  const code = url === undefined ? text.split('#')[0]! : url.searchParams.get('code') ?? ''
  const echoed = url === undefined ? text.split('#')[1] ?? state : url.searchParams.get('state')
  if (code === '') throw new Error(`No code was found in what was pasted; start the ${label} sign-in again.`)
  if (echoed !== state) throw new Error(`What was pasted belongs to another sign-in; start the ${label} sign-in again.`)
  return code
}

async function browserCode<T>(run: Flow, grant: CodeGrant, redeem: (taken: GrantCode) => Promise<T>): Promise<T> {
  const { label, io, ui } = run
  const state = generateState()
  const verifier = grant.pkce === false ? undefined : generateCodeVerifier()
  if (verifier !== undefined) io.secret(verifier)
  const arrives = arrival()
  const listener = 'uri' in grant.redirect ? undefined : await listenForCode(run, grant.redirect, state, arrives)
  const redirectUri = 'uri' in grant.redirect ? grant.redirect.uri : `http://${grant.redirect.host}:${listener?.port ?? grant.redirect.port}${grant.redirect.path}`
  const page = new URL(grant.authorizeUrl)
  const asked = {
    ...grant.authorizeParams,
    response_type: 'code',
    client_id: grant.clientId,
    redirect_uri: redirectUri,
    state,
    ...(grant.scope ? { scope: grant.scope } : {}),
    ...(verifier !== undefined ? { code_challenge: generateCodeChallenge(verifier), code_challenge_method: 'S256' } : {}),
  }
  for (const [name, value] of Object.entries(asked)) page.searchParams.set(name, value)
  const withdrawn = new AbortController()
  const stopped = (): never => {
    throw new SignInStopped()
  }
  try {
    ui.open({ url: page.href })
    ui
      .ask({ name: 'redirected', label: listener === undefined ? 'Paste the address the browser ended on, or its code' : 'If the browser cannot return here, paste the address it ended on', secret: 'masked', optional: listener !== undefined }, withdrawn.signal)
      .then(text => {
        if (text.trim() !== '') arrives.take(codeOf(text, state, label, verifier !== undefined))
      })
      .catch(arrives.fail)
    const code = await withDeadline(arrives.code, Number.POSITIVE_INFINITY, stopped, { signal: ui.signal, onAbort: stopped })
    io.secret(code)
    return await redeem({ code, state, redirectUri, ...(verifier !== undefined ? { verifier } : {}) })
  } finally {
    withdrawn.abort()
    listener?.end()
  }
}

function browserGrant(run: Flow, grant: BrowserGrant): Promise<GrantAnswer & { redirectUri: string }> {
  return browserCode(run, grant, async ({ code, redirectUri, verifier }) => {
    const answer = await post(run.io, grant.tokenUrl, {
      ...grant.tokenParams,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: grant.clientId,
      ...(verifier !== undefined ? { code_verifier: verifier } : {}),
    }, { json: grant.tokenBody === 'json' })
    if (answer.status !== 200 || answer.body.error !== undefined) throw new Error(`${run.label} refused the code (${refusedWith(answer)}); start the sign-in again.`)
    return { login: loginOfAnswer(run, answer.body), body: answer.body, redirectUri }
  })
}

export function signInFlows(run: Flow): SignInFlows {
  return {
    ...signInRenewals(run),
    device: grant => deviceGrant(run, grant),
    browser: grant => browserGrant(run, grant),
    code: grant => browserCode(run, grant, async taken => taken),
  }
}
