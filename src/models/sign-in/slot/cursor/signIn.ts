import { passedOver, passedOverAs } from '../../../../platform/errors/passedOver.js'
import { SignInEnded, SignInStopped, type Login, type SignIn, type SignInIo } from '../signIn.js'
import { API, claims, LOGIN_PAGE, RENEWAL_CLIENT, ROUTES } from './identity.js'

const POLL_FIRST_MS = 1_000
const POLL_LONGEST_MS = 10_000
const POLL_GROWTH = 1.2
const POLL_TRIES = 150
const POLL_FAULTS = 3
const POLL_WINDOW_MS = 30 * 60_000
const PROFILE_DEADLINE_MS = 3_000
const EXPIRY_MARGIN_MS = 5 * 60_000
const UNSTATED_LIFETIME_MS = 3_600_000

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function expiryOf(token: string, now: number): number {
  const exp = claims(token).exp
  return exp !== undefined ? exp * 1000 - EXPIRY_MARGIN_MS : now + UNSTATED_LIFETIME_MS
}

async function emailOf(io: SignInIo, token: string): Promise<string | undefined> {
  const subject = claims(token).sub
  if (subject === undefined) return undefined
  const answer = await io.fetch(`${API}${ROUTES.me}`, {
    method: 'POST',
    headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'connect-protocol-version': '1', 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(PROFILE_DEADLINE_MS),
  })
  if (!answer.ok) {
    await answer.body?.cancel()
    return undefined
  }
  const profile = record(await answer.json())
  return profile.authId === subject && typeof profile.email === 'string' && profile.email.trim() !== '' ? profile.email.trim() : undefined
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(96))).toString('base64url')
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url')
  return { verifier, challenge }
}

export const signIn: SignIn = {
  id: 'cursor',
  label: 'Cursor',
  how: 'your Cursor account, approved in the browser',
  hosts: () => ['cursor.com', 'api2.cursor.sh'],
  env: ['CURSOR_ACCESS_TOKEN'],
  sources: [
    { url: 'https://cursor.com/cli', read: '2026-12-04' },
    { url: 'https://grok.com/news/cursor-is-now-grok-build', read: '2026-12-04' },
    { url: 'https://cursor.com/terms-of-service', read: '2026-12-04' },
    { url: 'https://connectrpc.com/docs/protocol/', read: '2026-12-05' },
  ],
  start: async (ui, io, flows) => {
    const { verifier, challenge } = await pkce()
    const uuid = crypto.randomUUID()
    io.secret(verifier)
    ui.open({ url: `${LOGIN_PAGE}?${new URLSearchParams({ challenge, uuid, mode: 'login', redirectTarget: 'cli' })}` })
    ui.say('Waiting for the browser to approve the sign-in…')
    let interval = POLL_FIRST_MS
    let tries = 0
    let faults = 0
    const tokens = await flows.wait<{ accessToken: string; refreshToken: string }>({
      intervalMs: POLL_FIRST_MS,
      expiresInMs: POLL_WINDOW_MS,
      poll: async () => {
        if (++tries > POLL_TRIES) throw new Error('Cursor did not see the sign-in approved in time; start it again.')
        let answer: Response
        try {
          answer = await io.fetch(`${API}${ROUTES.poll}?${new URLSearchParams({ uuid, verifier })}`)
        } catch (error) {
          passedOver(error)
          if (error instanceof SignInStopped || ++faults >= POLL_FAULTS) throw error
          return { state: 'pending' }
        }
        if (answer.status === 404) {
          await answer.body?.cancel()
          faults = 0
          interval = Math.min(interval * POLL_GROWTH, POLL_LONGEST_MS)
          return { state: 'slow-down', intervalMs: interval }
        }
        if (!answer.ok) {
          await answer.body?.cancel()
          if (++faults >= POLL_FAULTS) throw new Error(`Cursor's sign-in answered HTTP ${answer.status} three times in a row; start it again.`)
          return { state: 'pending' }
        }
        const body = record(await answer.json())
        if (typeof body.accessToken !== 'string' || body.accessToken === '' || typeof body.refreshToken !== 'string' || body.refreshToken === '') throw new Error('Cursor approved the sign-in but sent no token; start it again.')
        io.secret(body.accessToken)
        io.secret(body.refreshToken)
        return { state: 'granted', value: { accessToken: body.accessToken, refreshToken: body.refreshToken } }
      },
    })
    const who = await emailOf(io, tokens.accessToken).catch(passedOverAs(undefined))
    return { ...tokens, expiresAtMs: expiryOf(tokens.accessToken, io.now()), ...(who !== undefined ? { who } : {}) }
  },
  refresh: async (login, io) => {
    if (login.refreshToken === undefined) throw new SignInEnded('Cursor gave this sign-in no refresh token')
    const answer = await io.fetch(`${API}${ROUTES.token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', client_id: RENEWAL_CLIENT, refresh_token: login.refreshToken }),
    })
    if (!answer.ok) {
      await answer.body?.cancel()
      throw new Error(`Cursor did not renew the sign-in (HTTP ${answer.status})`)
    }
    const body = record(await answer.json())
    if (body.shouldLogout === true) throw new SignInEnded('Cursor ended this session')
    if (typeof body.access_token !== 'string' || body.access_token === '') throw new Error('Cursor renewed the sign-in with no token')
    io.secret(body.access_token)
    const refreshToken = typeof body.refresh_token === 'string' && body.refresh_token !== '' ? body.refresh_token : login.refreshToken
    io.secret(refreshToken)
    const renewed: Login = { ...login, accessToken: body.access_token, refreshToken, expiresAtMs: expiryOf(body.access_token, io.now()) }
    if (login.who !== undefined) return renewed
    const who = await emailOf(io, renewed.accessToken).catch(passedOverAs(undefined))
    return who === undefined ? renewed : { ...renewed, who }
  },
  wire: login => ({
    baseUrl: API,
    dialect: 'chat-completions',
    models: [],
    liveList: true,
    list: async io => {
      const { usableModels } = await import('./models.js')
      return (await usableModels(io, login.accessToken)).map(usable => usable.model)
    },
    stream: async function* (options, messages, io) {
      const { cursorTurn } = await import('./turn.js')
      yield* cursorTurn(login, options, messages, io)
    },
  }),
}
