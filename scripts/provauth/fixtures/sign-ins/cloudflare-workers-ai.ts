import type { StandIn } from '../../lib/signInStandIn.ts'

const ACCOUNT = '0a1b2c3d4e5f60718293a4b5c6d7e8f9'
const TOKEN = 'walker-cloudflare-typed-token-0001-zz'
const ACCOUNT_API = `/client/v4/accounts/${ACCOUNT}/ai`
const envelope = (body: Record<string, unknown>, status = 200): Response => Response.json({ success: status === 200, errors: [], messages: [], result: null, ...body }, { status })

export const standIn: StandIn = {
  id: 'cloudflare-workers-ai',
  typed: { token: TOKEN, account: ` ${ACCOUNT} ` },
  env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT },
  shared: { CLOUDFLARE_API_TOKEN: TOKEN },
  isTurn: seen => seen.method === 'POST' && seen.path === `${ACCOUNT_API}/v1/chat/completions`,
  answer(seen, state, tools) {
    if (seen.host === 'dash.cloudflare.com') return new Response('<title>Workers AI</title>', { headers: { 'content-type': 'text/html' } })
    if (seen.host !== 'api.cloudflare.com') return undefined
    const bearer = tools.bearer(seen)
    if (bearer === undefined) return envelope({ errors: [{ code: 9106, message: 'Missing X-Auth-Key, X-Auth-Email or Authorization headers' }] }, 400)
    if (bearer !== TOKEN || state.rejected.has(bearer)) return envelope({ errors: [{ code: 10000, message: 'Authentication error' }] }, 401)
    if (seen.path === `${ACCOUNT_API}/models/search` && seen.method === 'GET') return envelope({ result: [{ id: 'walker-row-0001', source: 1, name: '@cf/zai-org/glm-5.3', description: 'the walker\'s row', task: { id: 'walker-task-0001', name: 'Text Generation', description: '' }, tags: [], properties: [] }] })
    if (seen.path === `${ACCOUNT_API}/v1/chat/completions` && seen.method === 'POST') return tools.chat(seen)
    return undefined
  },
}
