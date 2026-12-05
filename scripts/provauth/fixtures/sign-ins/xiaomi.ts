import type { StandIn } from '../../lib/signInStandIn.ts'

const KEY = 'tp-walker-xiaomi-key-0001-zz'
const KEPT_BY = 'token-plan-ams.xiaomimimo.com'
const API_HOSTS = new Set(['api.xiaomimimo.com', 'token-plan-sgp.xiaomimimo.com', 'token-plan-ams.xiaomimimo.com', 'token-plan-cn.xiaomimimo.com'])
const LISTED = ['mimo-v2.6-pro', 'mimo-v2.6-flash', 'mimo-v2.5-asr', 'mimo-v2.5-tts', 'mimo-v2.5-tts-voiceclone']

export const standIn: StandIn = {
  id: 'xiaomi',
  typed: { key: KEY },
  isTurn: seen => seen.method === 'POST' && seen.path === '/v1/chat/completions',
  answer(seen, state, tools) {
    if (seen.host === 'platform.xiaomimimo.com' && seen.method === 'GET') return new Response('the API Keys page of the Xiaomi MiMo console')
    if (!API_HOSTS.has(seen.host)) return undefined
    const bearer = tools.bearer(seen)
    if (seen.host !== KEPT_BY || bearer !== KEY || state.rejected.has(bearer)) return Response.json({ error: { message: 'Invalid API Key', type: 'invalid_key' } }, { status: 401 })
    if (seen.path === '/v1/models' && seen.method === 'GET') return Response.json({ object: 'list', data: LISTED.map(id => ({ id, object: 'model', owned_by: 'xiaomi' })) })
    if (seen.path === '/v1/chat/completions' && seen.method === 'POST') return tools.chat(seen)
    return undefined
  },
}
