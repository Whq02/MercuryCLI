import { passedOverAs } from '../../../../platform/errors/passedOver.js'
import type { SignIn, SignInIo } from '../signIn.js'

const SITE = 'https://www.perplexity.ai'
const APP_VERSION = '2.18'
const APP_USER_AGENT = 'Perplexity/641 CFNetwork/1568 Darwin/25.2.0'
const SESSION_COOKIES: readonly string[] = ['__Secure-next-auth.session-token', 'next-auth.session-token']
const EXPIRY_MARGIN_MS = 5 * 60_000

type Answer = { ok: boolean; status: number; data: Record<string, unknown> }

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function words(data: Record<string, unknown>): string {
  return [data.text, data.error_code, data.status].find((value): value is string => typeof value === 'string' && value !== '') ?? 'no reason given'
}

function expiryOf(token: string): number | undefined {
  const payload = token.split('.')[1]
  if (token.split('.').length !== 3 || payload === undefined) return undefined
  try {
    const exp = record(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 - EXPIRY_MARGIN_MS : undefined
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

function session(io: SignInIo): { send(path: string, body?: unknown): Promise<Answer>; cookie(name: string): string | undefined } {
  const jar = new Map<string, string>()
  return {
    cookie: name => jar.get(name),
    send: async (path, body) => {
      const headers: Record<string, string> = { 'user-agent': APP_USER_AGENT, 'x-app-apiversion': APP_VERSION, accept: 'application/json' }
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (jar.size > 0) headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
      const answer = await io.fetch(`${SITE}${path}`, { method: body === undefined ? 'GET' : 'POST', headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
      for (const line of answer.headers.getSetCookie()) {
        const [pair = '', ...attributes] = line.split(';')
        const at = pair.indexOf('=')
        if (at <= 0) continue
        const name = pair.slice(0, at).trim()
        const value = pair.slice(at + 1).trim()
        const gone = attributes.some(attribute => /^\s*max-age\s*=\s*(?:0|-\d+)\s*$/i.test(attribute)) || value === ''
        if (gone) jar.delete(name)
        else {
          jar.set(name, value)
          if (SESSION_COOKIES.includes(name)) io.secret(value)
        }
      }
      return { ok: answer.ok, status: answer.status, data: record(await answer.json().catch(passedOverAs(undefined))) }
    },
  }
}

export const signIn: SignIn = {
  id: 'perplexity',
  label: 'Perplexity',
  how: 'Pro or Max, by an emailed code, for web search',
  hosts: () => ['www.perplexity.ai', 'api.perplexity.ai'],
  env: ['PERPLEXITY_API_KEY'],
  feeds: 'web-search',
  sources: [
    { url: 'https://www.perplexity.ai/pro', read: '2026-12-04' },
    { url: 'https://docs.perplexity.ai/docs/getting-started/quickstart', read: '2026-12-05' },
    { url: 'https://docs.perplexity.ai/docs/search/quickstart', read: '2026-12-05' },
    { url: 'https://docs.perplexity.ai/docs/search/overview', read: '2026-12-05' },
  ],
  start: async (ui, io) => {
    const email = (await ui.ask({ name: 'email', label: 'Your Perplexity email address', hint: 'Perplexity emails a sign-in code to it' })).trim()
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error(`${email} is not an email address; nothing was stored.`)
    const site = session(io)
    const csrf = await site.send('/api/auth/csrf')
    const csrfToken = csrf.data.csrfToken
    if (!csrf.ok || typeof csrfToken !== 'string' || csrfToken === '') throw new Error(`Perplexity did not start the sign-in (HTTP ${csrf.status}); try again.`)
    io.secret(csrfToken)
    const sent = await site.send('/api/auth/signin-email', { email, csrfToken })
    if (!sent.ok) throw new Error(`Perplexity did not send a code to ${email} (HTTP ${sent.status}); nothing was stored.`)
    const code = (await ui.ask({ name: 'code', label: 'The code Perplexity emailed you', secret: 'one-time-code' })).trim()
    let verified = await site.send('/api/auth/signin-otp', { email, otp: code, csrfToken })
    if (!verified.ok) throw new Error(`Perplexity did not take the code (HTTP ${verified.status}, ${words(verified.data)}); nothing was stored.`)
    if (verified.data.status === 'totp_challenge_required' && typeof verified.data.challenge_token === 'string') {
      io.secret(verified.data.challenge_token)
      const second = (await ui.ask({ name: 'authenticator', label: 'The code from your authenticator app', secret: 'one-time-code' })).trim()
      verified = await site.send('/api/auth/totp/challenge-verify', { token: verified.data.challenge_token, code: second })
      if (!verified.ok) throw new Error(`Perplexity did not take the authenticator code (HTTP ${verified.status}, ${words(verified.data)}); nothing was stored.`)
      if (typeof verified.data.token !== 'string') {
        const cookie = SESSION_COOKIES.map(name => site.cookie(name)).find(value => value !== undefined)
        if (cookie !== undefined) verified = { ...verified, data: { token: cookie, status: 'success' } }
      }
    }
    const token = verified.data.token ?? verified.data.challenge_token
    if (typeof token !== 'string' || token === '' || verified.data.error_code !== undefined || (verified.data.status !== undefined && verified.data.status !== 'success')) {
      throw new Error(`Perplexity did not sign you in (${words(verified.data)}); nothing was stored.`)
    }
    const expiresAtMs = expiryOf(token)
    return { accessToken: token, who: email, ...(expiresAtMs !== undefined ? { expiresAtMs } : {}) }
  },
}
