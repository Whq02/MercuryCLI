import type { StandIn } from '../../lib/signInStandIn.ts'

const CLIENT = 'client_P8X5CMWmlaRO9gyO-KSqtg'
const REDIRECT = 'zcode://zai-auth/callback'
const held = { code: '', state: '', oauth: '', biz: '', apiKey: '', secretKey: '' }
const keys: { apiKey: string; name: string }[] = []
const ok = (data: unknown): Response => Response.json({ code: 200, msg: 'success', success: true, data })

export const standIn: StandIn = {
  id: 'zai-coding-plan',
  answer(seen, _state, tools) {
    if (seen.host === 'chat.z.ai' && seen.path === '/api/oauth/authorize') {
      if (seen.query.get('client_id') !== CLIENT || seen.query.get('response_type') !== 'code' || seen.query.get('redirect_uri') !== REDIRECT || seen.query.has('code_challenge')) return new Response('invalid client', { status: 400 })
      held.code = tools.mint('code')
      held.state = seen.query.get('state') ?? ''
      return new Response(null, { status: 302, headers: { location: `${REDIRECT}?code=${held.code}&state=${held.state}` } })
    }
    if (seen.host === 'zcode.z.ai' && seen.method === 'POST' && seen.path === '/api/v1/oauth/token') {
      const body = JSON.parse(seen.body) as Record<string, unknown>
      if (body.provider !== 'zai' || body.code !== held.code || body.redirect_uri !== REDIRECT || body.state !== held.state) return Response.json({ code: 40001, msg: 'invalid code' })
      held.oauth = tools.mint('oauth')
      return Response.json({ code: 0, msg: 'ok', data: { zai: { access_token: held.oauth }, user: { email: 'walker@z.invalid', id: 'walker-user' } } })
    }
    if (seen.host !== 'api.z.ai') return undefined
    if (seen.method === 'POST' && seen.path === '/api/auth/z/login') {
      if ((JSON.parse(seen.body) as { token?: unknown }).token !== held.oauth) return Response.json({ code: 401, msg: 'token is invalid', success: false })
      held.biz = tools.mint('biz')
      return ok({ access_token: held.biz })
    }
    if (tools.bearer(seen) !== held.biz) return Response.json({ code: 401, msg: 'not signed in', success: false }, { status: 401 })
    if (seen.method === 'GET' && seen.path === '/api/biz/customer/getCustomerInfo') return ok({ organizations: [{ organizationId: 'org-walker', isDefault: true, projects: [{ projectId: 'proj-walker', isDefault: true }] }] })
    const listing = '/api/biz/v1/organization/org-walker/projects/proj-walker/api_keys'
    if (seen.path === listing && seen.method === 'GET') return ok(keys.map(key => ({ ...key, secretKey: '*****' })))
    if (seen.path === listing && seen.method === 'POST') {
      const name = (JSON.parse(seen.body) as { name?: unknown }).name
      if (typeof name !== 'string') return Response.json({ code: 400, msg: 'name is required', success: false })
      held.apiKey = tools.mint('key-id')
      held.secretKey = tools.mint('key-secret')
      keys.push({ apiKey: held.apiKey, name })
      return ok({ apiKey: held.apiKey, name })
    }
    if (seen.method === 'GET' && seen.path === `${listing}/copy/${held.apiKey}`) return ok({ secretKey: held.secretKey })
    return undefined
  },
}
