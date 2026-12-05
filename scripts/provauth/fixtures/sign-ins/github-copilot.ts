import type { StandIn } from '../../lib/signInStandIn.ts'

const PLAN = 'api.business.githubcopilot.com'
const PERSONAL = 'api.githubcopilot.com'
const SHARED = 'walker-github-copilot-shared-token-0001-zz'
const ROWS = [
  {
    id: 'gpt-6.1-sol',
    policy: { state: 'unconfigured' },
    capabilities: { type: 'chat', limits: { max_context_window_tokens: 1050000, max_prompt_tokens: 922000, max_output_tokens: 128000 }, supports: { vision: true, streaming: true, tool_calls: true, reasoning_effort: ['low', 'medium', 'high', 'xhigh'] } },
    billing: { token_prices: { default: { max_prompt_tokens: 272000 }, long_context: { max_prompt_tokens: 922000 } } },
    supported_endpoints: ['/responses'],
  },
  {
    id: 'gemini-4-neon',
    policy: { state: 'enabled' },
    capabilities: { type: 'chat', limits: { max_context_window_tokens: 1000000, max_output_tokens: 65536 }, supports: { vision: true, streaming: true, tool_calls: true } },
    supported_endpoints: ['/chat/completions'],
  },
  {
    id: 'claude-sonnet-5.5',
    policy: { state: 'unconfigured' },
    capabilities: { type: 'chat', limits: { max_context_window_tokens: 1000000, max_output_tokens: 64000 }, supports: { vision: true, streaming: true, tool_calls: true } },
    supported_endpoints: ['/v1/messages'],
  },
  { id: 'gpt-6-astra', policy: { state: 'disabled' }, capabilities: { type: 'chat' }, supported_endpoints: ['/responses'] },
  { id: 'text-embedding-3-small', capabilities: { type: 'embeddings' } },
]

let deviceCode: string | undefined
let token: string | undefined
const consented = new Set<string>()
const refused = (message: string, code: string): Response => Response.json({ error: { message, code } }, { status: 400 })

export const standIn: StandIn = {
  id: 'github-copilot',
  typed: { domain: '' },
  shared: { COPILOT_GITHUB_TOKEN: SHARED },
  answer(seen, state, tools) {
    const form = new URLSearchParams(seen.body)
    if (seen.host === 'github.com' && seen.method === 'POST' && seen.path === '/login/device/code') {
      if (form.get('client_id') !== 'Ov23li8tweQw6odWQebz' || form.get('scope') !== 'read:user') return Response.json({ error: 'incorrect_client_credentials' })
      deviceCode = tools.mint('device')
      state.approved = false
      return Response.json({ device_code: deviceCode, user_code: tools.mint('user'), verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 })
    }
    if (seen.host === 'github.com' && seen.path === '/login/device') {
      state.approved = true
      return new Response('the walker approves')
    }
    if (seen.host === 'github.com' && seen.method === 'POST' && seen.path === '/login/oauth/access_token') {
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:device_code' || deviceCode === undefined || form.get('device_code') !== deviceCode) return Response.json({ error: 'incorrect_device_code' })
      if (!state.approved) return Response.json({ error: 'authorization_pending' })
      token = tools.mint('token')
      return Response.json({ access_token: token, token_type: 'bearer', scope: 'read:user' })
    }
    const bearer = tools.bearer(seen)
    const accepted = bearer !== undefined && bearer === token && !state.rejected.has(bearer)
    if (seen.host === 'api.github.com' && seen.method === 'GET' && seen.path === '/copilot_internal/user') {
      return token !== undefined && seen.headers.get('authorization') === `token ${token}` ? Response.json({ copilot_plan: 'business', endpoints: { api: `https://${PLAN}` } }) : Response.json({ message: 'Bad credentials' }, { status: 401 })
    }
    if (seen.host === 'api.github.com' && seen.method === 'GET' && seen.path === '/user') {
      return accepted ? Response.json({ login: 'walker-octocat' }) : Response.json({ message: 'Bad credentials' }, { status: 401 })
    }
    if (seen.host !== PLAN && seen.host !== PERSONAL) return undefined
    if (seen.host === PLAN ? !accepted : bearer !== SHARED) return Response.json({ error: { message: 'unauthorized: token expired or invalid', code: 'unauthorized' } }, { status: 401 })
    if (seen.method === 'GET' && seen.path === '/models') return Response.json({ data: ROWS.map(row => (consented.has(row.id) ? { ...row, policy: { state: 'enabled' } } : row)) })
    const policy = /^\/models\/([^/]+)\/policy$/.exec(seen.path)
    if (seen.method === 'POST' && policy !== null) {
      consented.add(decodeURIComponent(policy[1]!))
      return Response.json({ state: 'enabled' })
    }
    if (seen.method === 'POST' && (seen.path === '/chat/completions' || seen.path === '/responses')) {
      const surface = seen.headers.get('copilot-integration-id')
      const initiator = seen.headers.get('x-initiator')
      if (seen.headers.get('editor-version') !== 'copilot/1.0.82' || (surface !== 'copilot-chat' && surface !== 'copilot-developer-cli')) return refused('the Copilot client identity is missing', 'missing_identity')
      if (surface === 'copilot-chat' && seen.host === PLAN) return refused('this organization does not allow the model on this client', 'model_not_supported')
      if ((initiator !== 'user' && initiator !== 'agent') || seen.headers.get('x-interaction-type') !== `conversation-${initiator}`) return refused('X-Initiator and X-Interaction-Type are missing', 'invalid_request_body')
      const model = (JSON.parse(seen.body) as { model?: unknown }).model
      const row = ROWS.find(each => each.id === model)
      if (row === undefined || row.policy?.state === 'disabled' || (row.policy?.state === 'unconfigured' && !consented.has(row.id))) return refused(`model ${String(model)} is not enabled for this account`, 'model_not_supported')
      return tools.chat(seen)
    }
    return undefined
  },
}
