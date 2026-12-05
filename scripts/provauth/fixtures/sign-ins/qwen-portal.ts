import { createHash } from 'node:crypto'
import type { StandIn } from '../../lib/signInStandIn.ts'

const CLIENT = 'f0304373b74a44d2b584a3fb70ca9e56'
const held = { challenge: '', deviceCode: '', access: '', refresh: '' }

export const standIn: StandIn = {
  id: 'qwen-portal',
  answer(seen, state, tools) {
    const form = new URLSearchParams(seen.body)
    const tokens = (): Response => {
      held.access = tools.mint('access')
      held.refresh = tools.mint('refresh')
      return Response.json({ access_token: held.access, refresh_token: held.refresh, token_type: 'Bearer', expires_in: state.shortLived ? 60 : 3600, scope: 'openid profile email model.completion', resource_url: 'portal.qwen.ai' })
    }
    if (seen.host === 'chat.qwen.ai' && seen.method === 'POST' && seen.path === '/api/v1/oauth2/device/code') {
      if (form.get('client_id') !== CLIENT || form.get('scope') !== 'openid profile email model.completion' || form.get('code_challenge_method') !== 'S256' || !form.get('code_challenge')) return Response.json({ error: 'invalid_request' }, { status: 400 })
      held.challenge = form.get('code_challenge')!
      held.deviceCode = tools.mint('device')
      state.approved = false
      const userCode = tools.mint('user')
      return Response.json({ device_code: held.deviceCode, user_code: userCode, verification_uri: 'https://chat.qwen.ai/authorize', verification_uri_complete: `https://chat.qwen.ai/authorize?user_code=${userCode}&client=qwen-code`, expires_in: 900 })
    }
    if (seen.host === 'chat.qwen.ai' && seen.path === '/authorize') {
      state.approved = true
      return new Response('the walker approves')
    }
    if (seen.host === 'chat.qwen.ai' && seen.method === 'POST' && seen.path === '/api/v1/oauth2/token') {
      if (form.get('client_id') !== CLIENT) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (form.get('grant_type') === 'refresh_token') return state.ended || form.get('refresh_token') !== held.refresh ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : tokens()
      const verifier = form.get('code_verifier') ?? ''
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code' || form.get('device_code') !== held.deviceCode || createHash('sha256').update(verifier).digest('base64url') !== held.challenge) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return state.approved ? tokens() : Response.json({ error: 'authorization_pending' }, { status: 400 })
    }
    if (seen.host === 'portal.qwen.ai' && seen.method === 'POST' && seen.path === '/v1/chat/completions') {
      const bearer = tools.bearer(seen)
      if (bearer === undefined || bearer !== held.access || state.rejected.has(bearer)) return Response.json({ error: { code: 'invalid_api_key', message: 'invalid access token or token expired' } }, { status: 401 })
      return tools.chat(seen)
    }
    return undefined
  },
}
