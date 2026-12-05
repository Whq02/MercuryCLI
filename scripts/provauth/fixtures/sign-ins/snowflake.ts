import { createHash } from 'node:crypto'
import type { StandIn } from '../../lib/signInStandIn.ts'

const ACCOUNT = 'walker-org-walker-acct.snowflakecomputing.com'
const REFUSED_FIELDS = ['max_tokens', 'store', 'service_tier']
const own = { code: '', challenge: '', redirectUri: '', access: '', refresh: '' }
const json = (body: unknown, status = 200): Response => Response.json(body, { status })
const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url')

export const standIn: StandIn = {
  id: 'snowflake',
  typed: { account: 'Walker-Org-Walker_Acct' },
  env: { SNOWFLAKE_ACCOUNT: 'https://walker-org-walker-acct.snowflakecomputing.com' },
  answer(seen, state, tools) {
    if (seen.host !== ACCOUNT) return undefined
    const form = new URLSearchParams(seen.body)
    const tokens = (): Response => {
      own.access = tools.mint('access')
      own.refresh = tools.mint('refresh')
      return json({ access_token: own.access, refresh_token: own.refresh, token_type: 'Bearer', expires_in: state.shortLived ? 60 : 600 })
    }
    if (seen.path === '/oauth/authorize' && seen.method === 'GET') {
      if (seen.query.get('client_id') !== 'LOCAL_APPLICATION' || seen.query.get('scope') !== 'refresh_token' || seen.query.get('code_challenge_method') !== 'S256') return json({ error: 'invalid_request' }, 400)
      own.code = tools.mint('code')
      own.challenge = seen.query.get('code_challenge') ?? ''
      own.redirectUri = seen.query.get('redirect_uri') ?? ''
      const back = new URL(own.redirectUri)
      back.searchParams.set('code', own.code)
      back.searchParams.set('state', seen.query.get('state') ?? '')
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (seen.path === '/oauth/token-request' && seen.method === 'POST') {
      if (form.get('client_id') !== 'LOCAL_APPLICATION') return json({ error: 'invalid_client' }, 401)
      const grant = form.get('grant_type')
      if (grant === 'authorization_code') return form.get('code') === own.code && form.get('redirect_uri') === own.redirectUri && s256(form.get('code_verifier') ?? '') === own.challenge ? tokens() : json({ error: 'invalid_grant' }, 400)
      if (grant === 'refresh_token') return state.ended || form.get('refresh_token') !== own.refresh ? json({ error: 'invalid_grant' }, 400) : tokens()
      return json({ error: 'unsupported_grant_type' }, 400)
    }
    if (seen.path === '/api/v2/cortex/v1/chat/completions' && seen.method === 'POST') {
      const bearer = tools.bearer(seen)
      if (bearer === undefined || bearer !== own.access || state.rejected.has(bearer)) return json({ error: { message: 'the walker refuses this token' } }, 401)
      const refused = REFUSED_FIELDS.filter(name => name in (JSON.parse(seen.body) as Record<string, unknown>))
      if (refused.length > 0) return json({ error: { message: `the walker refuses ${refused.join(', ')}, as Snowflake's chart does` } }, 400)
      return tools.chat(seen)
    }
    return undefined
  },
}
