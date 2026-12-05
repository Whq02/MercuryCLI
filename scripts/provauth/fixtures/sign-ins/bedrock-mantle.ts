import type { StandIn } from '../../lib/signInStandIn.ts'

const HOST = 'bedrock-mantle.us-east-1.api.aws'
const KEY = 'walker-bedrock-mantle-typed-key-0001-zz'
const LISTED = ['openai.gpt-6.2-sol', 'openai.gpt-6.1-terra', 'openai.gpt-oss-120b', 'anthropic.claude-walker-5']
const refused = (message: string): Response => Response.json({ error: { code: 'invalid_api_key', message, param: null, type: 'permission_denied_error' } }, { status: 401 })

export const standIn: StandIn = {
  id: 'bedrock-mantle',
  typed: { region: ' US-East-1 ', key: KEY },
  env: { AWS_REGION: 'us-east-1' },
  shared: { AWS_BEARER_TOKEN_BEDROCK: KEY },
  isTurn: seen => seen.method === 'POST' && seen.path === '/openai/v1/responses',
  answer(seen, state, tools) {
    if (seen.host === 'console.aws.amazon.com') return new Response('<title>Amazon Bedrock</title>', { headers: { 'content-type': 'text/html' } })
    if (seen.host !== HOST) return undefined
    const bearer = tools.bearer(seen)
    if (bearer === undefined) return refused("Missing 'authorization' or 'x-api-key' header")
    if (bearer !== KEY || state.rejected.has(bearer)) return refused('the walker refuses this key')
    if (seen.path === '/v1/models' && seen.method === 'GET') return Response.json({ object: 'list', data: LISTED.map(id => ({ id, object: 'model', created: 0, owned_by: 'walker' })) })
    if (seen.path === '/openai/v1/responses' && seen.method === 'POST') {
      const model = (JSON.parse(seen.body) as { model?: unknown }).model
      return typeof model === 'string' && model.startsWith('openai.gpt-') ? tools.chat(seen) : Response.json({ error: { message: `model ${String(model)} isn't supported on this route` } }, { status: 400 })
    }
    return undefined
  },
}
