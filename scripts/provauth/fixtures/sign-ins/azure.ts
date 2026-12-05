import type { StandIn } from '../../lib/signInStandIn.ts'

const RESOURCE = 'walker-resource.openai.azure.com'
const KEY = 'walker-azure-typed-key-0001-zz'
const DEPLOYMENTS = ['walker-gpt', 'walker-mini']
const json = (body: unknown, status = 200): Response => Response.json(body, { status })

export const standIn: StandIn = {
  id: 'azure',
  typed: { endpoint: 'https://Walker-Resource.openai.azure.com/openai/v1/', key: KEY, deployments: ' walker-gpt, walker-mini ,walker-gpt' },
  env: { AZURE_OPENAI_ENDPOINT: 'https://walker-resource.openai.azure.com', AZURE_OPENAI_DEPLOYMENT: 'walker-gpt' },
  isTurn: seen => seen.method === 'POST' && seen.path === '/openai/v1/responses',
  answer(seen, state, tools) {
    if (seen.host !== RESOURCE) return undefined
    const bearer = tools.bearer(seen)
    if (bearer !== KEY || state.rejected.has(bearer)) return json({ error: { code: '401', message: 'the walker refuses this key' } }, 401)
    if (seen.path === '/openai/v1/models' && seen.method === 'GET') return json({ object: 'list', data: [{ id: 'walker-base-model', object: 'model', created: 0, owned_by: 'walker' }] })
    if (seen.path === '/openai/v1/responses' && seen.method === 'POST') {
      const model = (JSON.parse(seen.body) as { model?: unknown }).model
      return typeof model === 'string' && DEPLOYMENTS.includes(model) ? tools.chat(seen) : json({ error: { code: 'DeploymentNotFound', message: `the walker has no deployment ${String(model)}` } }, 404)
    }
    return undefined
  },
}
