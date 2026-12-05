import { createHash } from 'node:crypto'
import type { StandIn } from '../../lib/signInStandIn.ts'

const CLIENT = 'da4edff2e6ebd2bc3208611e2768bc1c1dd7be791dc5ff26ca34ca9ee44f7d4b'
const ROUTING = { 'x-gitlab-instance-id': 'walker-instance', 'x-gitlab-realm': 'saas', 'x-gitlab-global-user-id': 'walker-user' }
const held = { code: '', challenge: '', redirect: '', access: '', refresh: '', duo: '' }

export const standIn: StandIn = {
  id: 'gitlab-duo',
  answer(seen, state, tools) {
    const form = new URLSearchParams(seen.body)
    const tokens = (): Response => {
      held.access = tools.mint('access')
      held.refresh = tools.mint('refresh')
      return Response.json({ access_token: held.access, token_type: 'Bearer', expires_in: 7200, refresh_token: held.refresh, scope: 'api', created_at: Math.floor(Date.now() / 1000) })
    }
    if (seen.host === 'gitlab.com' && seen.path === '/oauth/authorize') {
      if (seen.query.get('client_id') !== CLIENT || seen.query.get('scope') !== 'api' || seen.query.get('response_type') !== 'code' || seen.query.get('code_challenge_method') !== 'S256') return new Response('The client is not authorized', { status: 400 })
      held.code = tools.mint('code')
      held.challenge = seen.query.get('code_challenge') ?? ''
      held.redirect = seen.query.get('redirect_uri') ?? ''
      const back = new URL(held.redirect)
      back.searchParams.set('code', held.code)
      back.searchParams.set('state', seen.query.get('state') ?? '')
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (seen.host === 'gitlab.com' && seen.method === 'POST' && seen.path === '/oauth/token') {
      if (form.get('client_id') !== CLIENT) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (form.get('grant_type') === 'refresh_token') return state.ended || form.get('refresh_token') !== held.refresh || form.get('redirect_uri') !== held.redirect ? Response.json({ error: 'invalid_grant', error_description: 'The provided authorization grant is invalid, expired, revoked' }, { status: 400 }) : tokens()
      const verified = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === held.challenge
      return form.get('grant_type') === 'authorization_code' && form.get('code') === held.code && form.get('redirect_uri') === held.redirect && verified ? tokens() : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    const bearer = tools.bearer(seen)
    if (seen.host === 'gitlab.com') {
      if (bearer === undefined || bearer !== held.access || state.ended) return Response.json({ message: '401 Unauthorized' }, { status: 401 })
      if (seen.method === 'GET' && seen.path === '/api/v4/user') return Response.json({ id: 1, username: 'walker-tanuki' })
      if (seen.method === 'POST' && seen.path === '/api/v4/ai/third_party_agents/direct_access') {
        if (JSON.stringify(JSON.parse(seen.body)) !== JSON.stringify({ feature_flags: { DuoAgentPlatformNext: true } })) return Response.json({ message: 'feature_flags is invalid' }, { status: 400 })
        held.duo = tools.mint('duo')
        return Response.json({ token: held.duo, headers: ROUTING })
      }
      return undefined
    }
    if (seen.host !== 'cloud.gitlab.com') return undefined
    if (bearer === undefined || bearer !== held.duo || state.rejected.has(bearer)) return Response.json({ error: 'No authorization header presented' }, { status: 401 })
    if (Object.entries(ROUTING).some(([name, value]) => seen.headers.get(name) !== value)) return Response.json({ error: 'missing x-gitlab headers' }, { status: 400 })
    if (seen.method === 'POST' && (seen.path === '/ai/v1/proxy/openai/v1/chat/completions' || seen.path === '/ai/v1/proxy/openai/v1/responses')) return tools.chat(seen)
    return undefined
  },
}
