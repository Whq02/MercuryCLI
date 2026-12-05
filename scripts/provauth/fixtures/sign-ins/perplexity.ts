import type { Seen, StandIn } from '../../lib/signInStandIn.ts'

const SITE = 'www.perplexity.ai'
const EMAIL = 'walker@example.com'
const APP_USER_AGENT = 'Perplexity/641 CFNetwork/1568 Darwin/25.2.0'

let csrf: string | undefined
let challenge: string | undefined
let mailed = false

function json(seen: Seen): Record<string, unknown> {
  try {
    return JSON.parse(seen.body) as Record<string, unknown>
  } catch {
    return {}
  }
}

function asTheApp(seen: Seen): boolean {
  return seen.headers.get('user-agent') === APP_USER_AGENT && seen.headers.get('x-app-apiversion') === '2.18'
}

export const standIn: StandIn = {
  id: 'perplexity',
  typed: { email: EMAIL, code: '424242', authenticator: '135790' },
  answer(seen, _state, tools) {
    if (seen.host !== SITE || !asTheApp(seen)) return undefined
    const body = json(seen)
    if (seen.method === 'GET' && seen.path === '/api/auth/csrf') {
      csrf = tools.mint('csrf')
      mailed = false
      return Response.json({ csrfToken: csrf }, { headers: { 'set-cookie': '__Host-next-auth.csrf-token=walker-csrf-cookie; Path=/; Secure; HttpOnly' } })
    }
    const jarred = (seen.headers.get('cookie') ?? '').includes('__Host-next-auth.csrf-token=walker-csrf-cookie')
    if (seen.method === 'POST' && seen.path === '/api/auth/signin-email') {
      if (!jarred || body.email !== EMAIL || body.csrfToken !== csrf) return Response.json({ error_code: 'INVALID_CSRF' }, { status: 403 })
      mailed = true
      return Response.json({ status: 'sent' })
    }
    if (seen.method === 'POST' && seen.path === '/api/auth/signin-otp') {
      if (!mailed || body.otp !== '424242' || body.csrfToken !== csrf) return Response.json({ status: 'failed', error_code: 'INVALID_OTP', text: 'That code is not right.' }, { status: 400 })
      challenge = tools.mint('challenge')
      return Response.json({ status: 'totp_challenge_required', challenge_token: challenge })
    }
    if (seen.method === 'POST' && seen.path === '/api/auth/totp/challenge-verify') {
      if (challenge === undefined || body.token !== challenge || body.code !== '135790') return Response.json({ status: 'failed', error_code: 'INVALID_TOTP' }, { status: 400 })
      challenge = undefined
      return Response.json({ status: 'success' }, { headers: { 'set-cookie': `__Secure-next-auth.session-token=${tools.mint('session')}; Path=/; Secure; HttpOnly; SameSite=Lax` } })
    }
    return undefined
  },
}
