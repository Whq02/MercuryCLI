import type { StandIn } from '../../lib/signInStandIn.ts'

const ACCOUNT = '9f8e7d6c5b4a39281706f5e4d3c2b1a0'
const GATEWAY = 'walker-gateway'
const TOKEN = 'walker-cloudflare-gateway-typed-token-0001-zz'
const ACCOUNT_API = `/client/v4/accounts/${ACCOUNT}/ai`
const envelope = (body: Record<string, unknown>, status = 200): Response => Response.json({ success: status === 200, errors: [], messages: [], result: null, ...body }, { status })

export const standIn: StandIn = {
  id: 'cloudflare-ai-gateway',
  typed: { token: TOKEN, account: ACCOUNT, gateway: ` ${GATEWAY} ` },
  env: { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_GATEWAY_ID: GATEWAY },
  isTurn: seen => seen.method === 'POST' && seen.path === `${ACCOUNT_API}/v1/chat/completions`,
  answer(seen, state, tools) {
    if (seen.host === 'dash.cloudflare.com') return new Response('<title>AI Gateway</title>', { headers: { 'content-type': 'text/html' } })
    if (seen.host !== 'api.cloudflare.com') return undefined
    const bearer = tools.bearer(seen)
    if (bearer === undefined) return envelope({ errors: [{ code: 9106, message: 'Missing X-Auth-Key, X-Auth-Email or Authorization headers' }] }, 400)
    if (bearer !== TOKEN || state.rejected.has(bearer)) return envelope({ errors: [{ code: 10000, message: 'Authentication error' }] }, 401)
    if (seen.path === `${ACCOUNT_API}/models/search` && seen.method === 'GET') return envelope({ result: [{ id: 'walker-row-0001', source: 1, name: '@cf/zai-org/glm-5.3', description: 'the walker\'s row', task: { id: 'walker-task-0001', name: 'Text Generation', description: '' }, tags: [], properties: [] }] })
    if (seen.path === `${ACCOUNT_API}/v1/chat/completions` && seen.method === 'POST') {
      return seen.headers.get('cf-aig-gateway-id') === GATEWAY ? tools.chat(seen) : envelope({ errors: [{ message: `the walker's gateway is ${GATEWAY}, not ${seen.headers.get('cf-aig-gateway-id') ?? 'none'}` }] }, 404)
    }
    return undefined
  },
}
