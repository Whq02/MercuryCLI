import type { StandIn } from '../../lib/signInStandIn.ts'

const CLIENT = 'client_01HNM792M5G5G1A2THWPXKFMXB'
const ORG = 'walker-factory-org'
const WORKOS_ORG = 'org_walker_workos'
const DROID = 'You are Droid, an AI software engineering agent built by Factory.'
const held = { deviceCode: '', access: '', refresh: '' }
const encoded = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const claimsOf = (token: string): Record<string, unknown> => JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8') || '{}') as Record<string, unknown>

export const standIn: StandIn = {
  id: 'factory-droid',
  answer(seen, state, tools) {
    const form = new URLSearchParams(seen.body)
    const tokens = (scoped: boolean): Response => {
      held.access = `${encoded({ alg: 'RS256', typ: 'JWT' })}.${encoded({ sub: 'user_walker', email: 'walker@factory.invalid', exp: Math.floor(Date.now() / 1000) + (state.shortLived ? 60 : 3600), ...(scoped ? { external_org_id: ORG } : {}) })}.${tools.mint('access')}`
      held.refresh = tools.mint('refresh')
      return Response.json({ user: { id: 'user_walker', email: 'walker@factory.invalid' }, ...(scoped ? { organization_id: WORKOS_ORG } : {}), access_token: held.access, refresh_token: held.refresh })
    }
    if (seen.host === 'api.workos.com' && seen.method === 'POST' && seen.path === '/user_management/authorize/device') {
      if (form.get('client_id') !== CLIENT) return Response.json({ error: 'invalid_client' }, { status: 400 })
      held.deviceCode = tools.mint('device')
      state.approved = false
      const userCode = tools.mint('user')
      return Response.json({ device_code: held.deviceCode, user_code: userCode, verification_uri: 'https://auth.factory.ai/device', verification_uri_complete: `https://auth.factory.ai/device?user_code=${userCode}`, expires_in: 300, interval: 5 })
    }
    if (seen.host === 'auth.factory.ai' && seen.path === '/device') {
      state.approved = true
      return new Response('the walker approves')
    }
    if (seen.host === 'api.workos.com' && seen.method === 'POST' && seen.path === '/user_management/authenticate') {
      if (form.get('client_id') !== CLIENT) return Response.json({ error: 'invalid_client' }, { status: 400 })
      if (form.get('grant_type') === 'refresh_token') {
        if (state.ended || form.get('refresh_token') !== held.refresh) return Response.json({ error: 'invalid_grant', error_description: 'The refresh token is invalid.' }, { status: 400 })
        return tokens(form.get('organization_id') === WORKOS_ORG)
      }
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code' || form.get('device_code') !== held.deviceCode) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return state.approved ? tokens(false) : Response.json({ error: 'authorization_pending' }, { status: 400 })
    }
    if (seen.host !== 'api.factory.ai') return undefined
    const bearer = tools.bearer(seen)
    if (bearer === undefined || bearer !== held.access || state.rejected.has(bearer)) return Response.json({ detail: 'Invalid or expired token', status: 401, title: 'Unauthorized' }, { status: 401 })
    const org = claimsOf(bearer).external_org_id
    if (seen.method === 'GET' && seen.path === '/api/cli/whoami') {
      return org === ORG && seen.headers.get('x-factory-whoami-extended') === 'true' ? Response.json({ orgId: ORG, region: 'global', inferenceRegion: 'global' }) : Response.json({ detail: 'This token names no organization', status: 403, title: 'Forbidden' }, { status: 403 })
    }
    if (seen.method === 'GET' && seen.path === '/api/cli/org') return Response.json({ workosOrgIds: [WORKOS_ORG] })
    if (seen.method === 'POST' && (seen.path === '/api/llm/o/v1/chat/completions' || seen.path === '/api/llm/o/v1/responses')) {
      const body = JSON.parse(seen.body) as { model?: string; messages?: { role?: string; content?: unknown }[]; instructions?: unknown; temperature?: unknown }
      const chat = seen.path.endsWith('/chat/completions')
      const system = chat ? body.messages?.[0]?.content : body.instructions
      const provider = body.model?.startsWith('gpt-') ? 'openai' : body.model?.startsWith('grok-') ? 'xai' : 'fireworks'
      const identified = seen.headers.get('user-agent') === 'factory-cli/1.7.1' && seen.headers.get('x-factory-client') === 'cli' && seen.headers.get('x-factory-org-id') === ORG && seen.headers.get('x-api-provider') === provider && /^[0-9a-f-]{36}$/.test(seen.headers.get('x-session-id') ?? '') && /^[0-9a-f-]{36}$/.test(seen.headers.get('x-assistant-message-id') ?? '')
      if (!identified || org !== ORG || typeof system !== 'string' || !system.startsWith(DROID) || (chat && body.temperature !== 1)) return Response.json({ detail: 'Request is not from a Factory client', status: 403, title: 'Forbidden' }, { status: 403 })
      return tools.chat(seen)
    }
    return undefined
  },
}
