import type { StandIn } from '../../lib/signInStandIn.ts'

let code: string | undefined
let token: string | undefined

export const standIn: StandIn = {
  id: 'kilo',
  answer(seen, state, tools) {
    if (seen.host === 'api.kilo.ai' && seen.path === '/api/device-auth/codes' && seen.method === 'POST') {
      code = tools.mint('code')
      return Response.json({ code, verificationUrl: `https://app.kilo.ai/device-auth?code=${code}`, expiresIn: 600 })
    }
    if (seen.host === 'app.kilo.ai' && seen.path === '/device-auth' && code !== undefined && seen.query.get('code') === code) {
      state.approved = true
      return new Response('approved')
    }
    if (seen.host === 'api.kilo.ai' && seen.path.startsWith('/api/device-auth/codes/') && seen.method === 'GET') {
      if (code === undefined || seen.path !== `/api/device-auth/codes/${code}`) return Response.json({ status: 'expired' }, { status: 410 })
      if (!state.approved) return new Response(null, { status: 202 })
      token = tools.mint('token')
      return Response.json({ status: 'approved', token })
    }
    if (seen.host !== 'ai-gateway.kilo.ai') return undefined
    if (seen.path === '/api/v1/models' && seen.method === 'GET') {
      return Response.json({ data: [
        { id: 'kilo-auto/frontier', context_length: 1000000, architecture: { input_modalities: ['text', 'image'] } },
        { id: 'walker/live-only', context_length: 4096, architecture: { input_modalities: ['text'] } },
      ] })
    }
    if (seen.path === '/api/v1/chat/completions' && seen.method === 'POST') {
      const bearer = tools.bearer(seen)
      if (bearer === undefined || bearer !== token || state.rejected.has(bearer)) return Response.json({ error: { message: 'Invalid or missing token', code: 401 } }, { status: 401 })
      return tools.chat(seen)
    }
    return undefined
  },
}
