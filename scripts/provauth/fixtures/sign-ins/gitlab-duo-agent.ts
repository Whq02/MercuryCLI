import { createHash } from 'node:crypto'
import type { StandIn } from '../../lib/signInStandIn.ts'

const CLIENT = '36f2a70cddeb5a0889d4fd8295c241b7e9848e89cf9e599d0eed2d8e5350fbf5'
const REDIRECT = 'vscode://gitlab.gitlab-workflow/authentication'
const PLAIN_GROUP = { id: 4400, full_path: 'walker-plain', duo_features_enabled: false }
const GROUP = { id: 4401, full_path: 'walker-group', duo_features_enabled: true }
const PROJECT = { id: 7701, path_with_namespace: 'walker-group/walker-project' }
const SETTINGS = JSON.stringify({ experiment_features_enabled: true, ai_settings_attributes: { duo_agent_platform_enabled: true, duo_workflow_mcp_enabled: true } })
const MODELS = { defaultModel: { name: 'Claude Sonnet 4.6', ref: 'claude_sonnet_4_6_vertex' }, selectableModels: [{ name: 'Claude Sonnet 4.6', ref: 'claude_sonnet_4_6_vertex' }, { name: 'GPT-5 Codex', ref: 'gpt_5_codex' }], pinnedModel: null }
const held = { code: '', challenge: '', access: '', refresh: '', workflow: '', workflows: 0, actions: 0 }

function checkpoint(status: string, log: readonly Record<string, string>[]): string {
  return JSON.stringify({ newCheckpoint: { status, checkpoint: JSON.stringify({ channel_values: { ui_chat_log: log } }) } })
}

function refused(message: string, status = 400): Response {
  return Response.json({ message }, { status })
}

export const standIn: StandIn = {
  id: 'gitlab-duo-agent',
  typed: { groupSettings: 'yes' },
  answer(seen, state, tools) {
    if (seen.host !== 'gitlab.com') return undefined
    const form = new URLSearchParams(seen.body)
    const tokens = (): Response => {
      held.access = tools.mint('access')
      held.refresh = tools.mint('refresh')
      return Response.json({ access_token: held.access, token_type: 'Bearer', expires_in: 7200, refresh_token: held.refresh, scope: 'api', created_at: Math.floor(Date.now() / 1000) })
    }
    if (seen.path === '/oauth/authorize') {
      if (seen.query.get('client_id') !== CLIENT || seen.query.get('scope') !== 'api' || seen.query.get('response_type') !== 'code' || seen.query.get('code_challenge_method') !== 'S256' || seen.query.get('redirect_uri') !== REDIRECT) return new Response('The client is not authorized', { status: 400 })
      held.code = tools.mint('code')
      held.challenge = seen.query.get('code_challenge') ?? ''
      const back = new URL(REDIRECT)
      back.searchParams.set('code', held.code)
      back.searchParams.set('state', seen.query.get('state') ?? '')
      return new Response(null, { status: 302, headers: { location: back.href } })
    }
    if (seen.method === 'POST' && seen.path === '/oauth/token') {
      if (form.get('client_id') !== CLIENT) return Response.json({ error: 'invalid_client' }, { status: 401 })
      if (form.get('grant_type') === 'refresh_token') return state.ended || form.get('refresh_token') !== held.refresh || form.get('redirect_uri') !== REDIRECT ? Response.json({ error: 'invalid_grant', error_description: 'The provided authorization grant is invalid, expired, revoked' }, { status: 400 }) : tokens()
      const verified = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === held.challenge
      return form.get('grant_type') === 'authorization_code' && form.get('code') === held.code && form.get('redirect_uri') === REDIRECT && verified ? tokens() : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    const bearer = tools.bearer(seen)
    if (bearer === undefined || bearer !== held.access || state.ended || state.rejected.has(bearer)) return refused('401 Unauthorized', 401)
    const body = (seen.body === '' ? {} : JSON.parse(seen.body)) as Record<string, unknown>
    if (seen.method === 'GET' && seen.path === '/api/v4/user') return Response.json({ id: 1, username: 'walker-tanuki' })
    if (seen.method === 'GET' && seen.path === '/api/v4/groups') {
      if (seen.query.get('top_level_only') !== 'true' || seen.query.get('per_page') !== '100') return refused('top_level_only and per_page were not asked')
      return seen.query.get('page') === '2' ? Response.json([GROUP], { headers: { 'x-next-page': '' } }) : Response.json([PLAIN_GROUP], { headers: { 'x-next-page': '2' } })
    }
    if (seen.method === 'GET' && seen.path === `/api/v4/groups/${GROUP.id}/projects`) return Response.json(seen.query.get('include_subgroups') === 'true' && seen.query.get('min_access_level') === '30' ? [PROJECT] : [])
    if (seen.method === 'PUT' && seen.path === `/api/v4/groups/${GROUP.id}`) return seen.body === SETTINGS ? Response.json(GROUP) : refused('the group settings were not the ones asked')
    if (seen.method === 'POST' && seen.path === '/api/graphql') {
      const variables = (body.variables ?? {}) as Record<string, unknown>
      if (!String(body.query).includes('aiChatAvailableModels') || variables.rootNamespaceId !== `gid://gitlab/Group/${GROUP.id}`) return Response.json({ errors: [{ message: 'not the query asked' }] }, { status: 400 })
      return Response.json({ data: { aiChatAvailableModels: MODELS } })
    }
    if (seen.method === 'POST' && seen.path === '/api/v4/ai/duo_workflows/direct_access') {
      if (body.workflow_definition !== 'ambient' || body.root_namespace_id !== `gid://gitlab/Group/${GROUP.id}` || body.project_id !== PROJECT.path_with_namespace) return refused('direct_access was not asked for the project')
      held.workflow = tools.mint('workflow')
      return Response.json({ gitlab_rails: { base_url: 'https://gitlab.com', token: held.workflow } })
    }
    if (seen.method === 'POST' && seen.path === '/api/v4/ai/duo_workflows/workflows') {
      if (body.workflow_definition !== 'ambient' || body.environment !== 'ide' || body.project_id !== PROJECT.path_with_namespace) return refused('the workflow was not asked for the project')
      return Response.json({ id: 9000 + ++held.workflows, status: 'created' }, { status: 201 })
    }
    if (seen.method === 'PATCH' && /^\/api\/v4\/ai\/duo_workflows\/workflows\/\d+$/.test(seen.path)) return body.status_event === 'stop' ? Response.json({ status: 'stopped' }) : refused('only a stop is taken')
    return undefined
  },
  socket(seen, _state, tools) {
    if (seen.host !== 'gitlab.com' || seen.path !== '/api/v4/ai/duo_workflows/ws') return undefined
    if (held.workflow === '' || tools.bearer(seen) !== held.workflow) return new Response(null, { status: 401 })
    const asked = { project_id: String(PROJECT.id), namespace_id: String(GROUP.id), root_namespace_id: String(GROUP.id), workflow_definition: 'ambient' }
    if (Object.entries(asked).some(([name, value]) => seen.query.get(name) !== value) || seen.headers.get('x-gitlab-client-type') !== 'node-websocket' || seen.headers.get('origin') !== 'https://gitlab.com') return new Response(null, { status: 400 })
    return async peer => {
      for await (const frame of peer.frames) {
        const sent = JSON.parse(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)) as { startRequest?: Record<string, unknown>; actionResponse?: { requestID?: string; plainTextResponse?: { response?: string } } }
        const start = sent.startRequest
        if (start !== undefined) {
          const tools = (start.mcpTools ?? []) as { name?: string; inputSchema?: string }[]
          const flow = (start.flowConfig ?? {}) as { flow?: { entry_point?: string } }
          if (!/^\d+$/.test(String(start.workflowID)) || !tools.some(tool => tool.name === 'WarmthEcho' && tool.inputSchema?.includes('"text"') === true) || typeof start.goal !== 'string' || !start.goal.includes('Call the echo tool with hello.') || flow.flow?.entry_point === undefined) {
            peer.close(4400, 'Flow configuration failed security validation')
            return
          }
          peer.send(checkpoint('RUNNING', [{ message_type: 'request', content: start.goal }, { message_type: 'agent', message_sub_type: 'reasoning', message_id: 'walker-thought', content: 'The echo tool repeats the text.' }]))
          peer.send(JSON.stringify({ requestID: `walker-action-${++held.actions}`, runMCPTool: { name: 'WarmthEcho', args: '{"text":"hello"}' } }))
          continue
        }
        if (sent.actionResponse !== undefined) {
          peer.send(checkpoint('FINISHED', [{ message_type: 'agent', message_id: 'walker-answer', content: `The echo said ${sent.actionResponse.plainTextResponse?.response ?? 'nothing'}.` }]))
          peer.close(1000, 'finished')
          return
        }
      }
    }
  },
}
