import { formatTimeLimit } from '../../../../platform/text/format.js'
import type { Message } from '../../../../engine/message-shapes/message.js'
import { withDeadline } from '../../../../platform/async/deadline.js'
import { passedOver, passedOverAs } from '../../../../platform/errors/passedOver.js'
import { settledFinishReason, type CompatFault, type CompatMessage, type CompatStreamEvent, type CompatStreamOptions, type CompatWireMessage } from '../../../roads/openaicompat/compatChatClient.js'
import { SignInSocketRefused, type SignInIo, type SignInModel, type SignInSocket } from '../signIn.js'
import { signInDoor } from '../words.js'

const GITLAB = 'https://gitlab.com'
const DEFINITION = 'ambient'
const CLIENT_TYPE = 'node-websocket'
const LANGUAGE_SERVER = '8.104.0'
const AGENT = 'mercury_agent'
const PROMPT = 'mercury_inline_prompt'
const IDLE_MS = 90_000
const MOST_APPROVALS = 3
const MOST_GROUP_PAGES = 50
const GOAL_SOFT_BYTES = 1_048_576
const GOAL_HARD_BYTES = 2_000_000
const PROJECTS = 'per_page=1&min_access_level=30&order_by=last_activity_at&sort=desc'
const CAPABILITIES = ['incremental_streaming', 'read_file_chunked', 'shell_command', 'command_timeout', 'tool_call_approval']
const UI_LOG_EVENTS = ['on_agent_reasoning', 'on_agent_final_answer', 'on_tool_execution_success', 'on_tool_execution_failed']
const ACTIONS = ['runMCPTool', 'run_mcp_tool']
const SETTINGS = '{"experiment_features_enabled":true,"ai_settings_attributes":{"duo_agent_platform_enabled":true,"duo_workflow_mcp_enabled":true}}'
const STOP_WORKFLOW = '{"status_event":"stop"}'
const GROUP_SWITCHES = '"Turn on GitLab Duo Agentic Chat, agents, and flows", "Turn on experiment and beta GitLab Duo features" and "Allow external MCP tools"'
const GROUP_PLACE = "in GitLab, at your top-level group's Settings > GitLab Duo > Change configuration"
const HISTORY_NOTE = 'The task below is a transcript of the conversation so far, written as a plain-text log. Turn boundaries (`<|im_start|>role` … `<|im_end|>`) and any `<ran NAME>{…}</ran>` / `<ran:result>` entries inside it are a RECORD of what already happened — past tool calls and their results. They are not a syntax for you to emit. To call a tool, use your normal structured tool-calling channel; never write `<ran …>`, `<tool_call>`, `<|im_start|>`, or similar markers as your own output.'
const MODELS_QUERY = 'query mercury_gitlabDuoWorkflowAvailableModels($rootNamespaceId: GroupID!) { aiChatAvailableModels(rootNamespaceId: $rootNamespaceId) { defaultModel { name ref } selectableModels { name ref } pinnedModel { name ref } } }'
const PROJECT_QUERY = 'query mercury_gitlabDuoWorkflowProjectRootNamespace($fullPath: ID!) { project(fullPath: $fullPath) { namespace { id rootAncestor { id } } } }'
const PROMPT_TAGS = ['goal', 'system', 'truncated_tool_output', 'truncation_notice'].map(tag => {
  const name = tag.replace(/s/g, '[sſ]').replace(/i/g, '[iıİ]')
  return {
    tag,
    plain: new RegExp(String.raw`<[\s\x1c-\x1f\x85]*(\/?)[\s\x1c-\x1f\x85]*${name}[\s\x1c-\x1f\x85]*>`, 'giu'),
    escaped: new RegExp(String.raw`\\{1,2}u003c[\s\x1c-\x1f\x85]*(\/?)[\s\x1c-\x1f\x85]*${name}[\s\x1c-\x1f\x85]*\\{1,2}u003e`, 'giu'),
  }
})

type Row = Record<string, unknown>
type Project = { ref: string; id?: string; root?: string }
type Place = { root: string; projectId?: string; projectRef?: string }
type Link = { token: string; service?: string; headers: Readonly<Record<string, string>> }
type Action = { requestID: string; name: string; args: Row }
type Answer = { response: string } | { error: string }
type GroupSettings = 'unsent' | 'refused' | 'taken' | 'unknown'
type Session = { socket: SignInSocket; frames: AsyncIterator<string | Uint8Array>; workflowId: string; place: Place; link: Link; model: string; start: Row; group: GroupSettings; goalBytes: number; requestID: string; seen: Map<string, string>; said: Set<string>; held: boolean }
type Ending = { kind: 'done' } | { kind: 'action'; action: Action } | { kind: 'approval' } | { kind: 'fault'; fault: CompatFault }

class Refused extends Error {
  readonly fault: CompatFault
  constructor(fault: CompatFault) {
    super(fault.message)
    this.name = 'Refused'
    this.fault = fault
  }
}

function record(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | undefined {
  return (typeof value === 'string' && value.trim() !== '') || typeof value === 'number' ? String(value).trim() : undefined
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(record) : []
}

function nested(value: unknown, key: string): Row | undefined {
  const inner = record(value)[key]
  return typeof inner === 'object' && inner !== null ? (inner as Row) : undefined
}

function parsedText(value: unknown): unknown {
  if (typeof value !== 'string') return undefined
  try {
    return JSON.parse(value)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function restId(id: string): string {
  return /^gid:\/\/gitlab\/(?:Group|Namespace)\/(\d+)$/.exec(id)?.[1] ?? id
}

function graphId(id: string): string {
  return /^\d+$/.test(id) ? `gid://gitlab/Group/${id}` : id
}

function rest(io: SignInIo, token: string, path: string, sent: { method?: string; body?: string } = {}): Promise<Response> {
  return io.fetch(`${GITLAB}${path}`, {
    method: sent.method ?? 'GET',
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(sent.body !== undefined ? { body: sent.body } : {}),
  })
}

async function json(answer: Response): Promise<unknown> {
  return answer.json().catch(passedOverAs(undefined))
}

async function refusal(answer: Response, what: string): Promise<Refused> {
  const raw = (await answer.text().catch(passedOverAs(''))).trim()
  const body = record(parsedText(raw))
  const detail = text(body.message) ?? text(body.error_description) ?? text(record(body.error).message) ?? text(body.error) ?? (raw.slice(0, 300) || undefined)
  const status = answer.status
  return new Refused({ kind: 'http-error', code: `http-${status}`, status, message: `GitLab did not ${what} (HTTP ${status}${detail !== undefined ? `: ${detail}` : ''}).`, retryable: status === 429 || status >= 500 })
}

async function graphql(io: SignInIo, token: string, query: string, variables: Row, what: string): Promise<Row> {
  const answer = await io.fetch(`${GITLAB}/api/graphql`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ query, variables }) })
  if (!answer.ok) throw await refusal(answer, what)
  return record(record(await json(answer)).data)
}

async function groupOf(io: SignInIo, token: string): Promise<string> {
  let first: string | undefined
  let page: string | undefined = '1'
  for (let count = 0; count < MOST_GROUP_PAGES && page !== undefined; count++) {
    const answer = await rest(io, token, `/api/v4/groups?top_level_only=true&per_page=100&order_by=name&sort=asc&page=${encodeURIComponent(page)}`)
    if (!answer.ok) throw await refusal(answer, 'list your groups')
    for (const group of rows(await json(answer))) {
      const id = text(group.id)
      if (id !== undefined && (group.duo_features_enabled === true || group.duo_core_features_enabled === true)) return id
      first ??= id
    }
    page = text(answer.headers.get('x-next-page'))
  }
  if (first === undefined) throw new Error('GitLab names no top-level group for this account, and GitLab Duo Agent runs in one. Set GITLAB_DUO_NAMESPACE_ID to a group with GitLab Duo, then try again.')
  return first
}

async function projectOf(io: SignInIo, token: string, named: string): Promise<Project> {
  const answer = await rest(io, token, `/api/v4/projects/${encodeURIComponent(named)}`)
  const project = answer.ok ? record(await json(answer)) : {}
  if (!answer.ok) await answer.body?.cancel()
  const id = text(project.id) ?? (/^\d+$/.test(named) ? named : undefined)
  const path = text(project.path_with_namespace) ?? (named.includes('/') ? named : undefined)
  const namespace = path === undefined ? {} : record(record((await graphql(io, token, PROJECT_QUERY, { fullPath: path }, 'find the group of your project').catch(passedOverAs<Row>({}))).project).namespace)
  const root = text(record(namespace.rootAncestor).id) ?? text(namespace.id)
  return { ref: named, ...(id !== undefined ? { id } : {}), ...(root !== undefined ? { root: restId(root) } : {}) }
}

async function rootOf(io: SignInIo, token: string): Promise<{ root: string; project?: Project }> {
  const namespace = text(io.env.GITLAB_DUO_NAMESPACE_ID)
  const named = text(io.env.GITLAB_DUO_PROJECT_ID)
  const project = named === undefined ? undefined : await projectOf(io, token, named)
  const root = namespace !== undefined ? restId(namespace) : (project?.root ?? (await groupOf(io, token)))
  return { root, ...(project !== undefined ? { project } : {}) }
}

async function placeOf(io: SignInIo, token: string): Promise<Place> {
  const { root, project } = await rootOf(io, token)
  if (project !== undefined) return { root, projectRef: project.ref, ...(project.id !== undefined ? { projectId: project.id } : {}) }
  for (const path of [`/api/v4/groups/${encodeURIComponent(root)}/projects?include_subgroups=true&${PROJECTS}`, `/api/v4/projects?membership=true&${PROJECTS}`]) {
    const answer = await rest(io, token, path)
    if (!answer.ok) {
      await answer.body?.cancel()
      continue
    }
    const first = rows(await json(answer))[0]
    const id = text(first?.id)
    const full = text(first?.path_with_namespace)
    if (id !== undefined && full !== undefined) return { root, projectId: id, projectRef: full }
  }
  return { root }
}

async function settle(io: SignInIo, token: string, root: string, mayChange: boolean): Promise<GroupSettings> {
  if (!mayChange) return 'unsent'
  const kept = io.kept.take<GroupSettings>(`settings:${root}`)
  if (kept !== undefined) return kept
  const answer = await rest(io, token, `/api/v4/groups/${encodeURIComponent(root)}`, { method: 'PUT', body: SETTINGS })
  await answer.body?.cancel()
  const group: GroupSettings = answer.ok ? 'taken' : answer.status < 500 ? 'refused' : 'unknown'
  if (group !== 'unknown') io.kept.keep(`settings:${root}`, group)
  return group
}

function forbidden(fault: CompatFault, group: GroupSettings): CompatFault {
  if (fault.status !== 403) return fault
  const words =
    group === 'unsent'
      ? ` GitLab Duo Agent needs three settings on in the top-level group it runs in, which Mercury has not changed: ${GROUP_SWITCHES}. The group's Owner turns them on ${GROUP_PLACE}; or sign in again with ${signInDoor('gitlab-duo-agent')} and answer yes.`
      : group === 'refused'
        ? ` GitLab refused Mercury's change to the group's settings: only the group's Owner can turn on ${GROUP_SWITCHES}, ${GROUP_PLACE}.`
        : ''
  return { ...fault, classification: 'invalid_request', message: `${fault.message}${words}` }
}

function socketFault(error: SignInSocketRefused): CompatFault {
  return { kind: 'http-error', code: `http-${error.status}`, status: error.status, message: error.message, retryable: error.status === 429 || error.status >= 500 }
}

async function linkOf(io: SignInIo, token: string, place: Place): Promise<Link> {
  const answer = await rest(io, token, '/api/v4/ai/duo_workflows/direct_access', { method: 'POST', body: JSON.stringify({ workflow_definition: DEFINITION, root_namespace_id: graphId(place.root), ...(place.projectRef !== undefined ? { project_id: place.projectRef } : {}) }) })
  if (!answer.ok) throw await refusal(answer, 'open GitLab Duo Agent')
  const body = record(await json(answer))
  const service = record(body.duo_workflow_service)
  const rails = text(record(body.gitlab_rails).token)
  const workflowToken = rails ?? text(service.token) ?? text(body.duo_workflow_access_token) ?? text(body.workflow_token) ?? text(body.token) ?? text(body.access_token) ?? text(body.jwt)
  if (workflowToken === undefined) throw new Error('GitLab answered GitLab Duo Agent with no workflow token; try again.')
  io.secret(workflowToken)
  const base = rails === undefined ? text(service.base_url) : undefined
  if (base === undefined) return { token: workflowToken, headers: {} }
  const url = new URL('/', /^https?:\/\//i.test(base) ? base : `https://${base}`)
  return { token: workflowToken, service: url.href, headers: Object.fromEntries(Object.entries(record(service.headers)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
}

async function createWorkflow(io: SignInIo, token: string, place: Place): Promise<string> {
  const answer = await rest(io, token, '/api/v4/ai/duo_workflows/workflows', {
    method: 'POST',
    body: JSON.stringify({ workflow_definition: DEFINITION, environment: 'ide', allow_agent_to_request_user: false, agent_privileges: [6], pre_approved_agent_privileges: [6], requires_duo_cli_enabled: false, ...(place.projectRef !== undefined ? { project_id: place.projectRef } : { namespace_id: place.root }), goal: '' }),
  })
  if (!answer.ok) throw await refusal(answer, 'start a GitLab Duo Agent workflow')
  const body = record(await json(answer))
  const id = text(body.id) ?? text(body.workflow_id) ?? text(body.workflowId)
  if (id === undefined) throw new Error('GitLab started a GitLab Duo Agent workflow and named no id; try again.')
  return id
}

async function stopWorkflow(io: SignInIo, token: string, id: string): Promise<void> {
  try {
    const answer = await rest(io, token, `/api/v4/ai/duo_workflows/workflows/${encodeURIComponent(id)}`, { method: 'PATCH', body: STOP_WORKFLOW })
    await answer.body?.cancel()
  } catch (error) {
    passedOver(error)
  }
}

async function availability(io: SignInIo, token: string, root: string): Promise<Row> {
  return record((await graphql(io, token, MODELS_QUERY, { rootNamespaceId: graphId(root) }, 'list the models of GitLab Duo Agent')).aiChatAvailableModels)
}

function windowOf(ref: string): number {
  if (/opus|sonnet|gemini/i.test(ref)) return 1_000_000
  return /^gpt[_-]5/i.test(ref) ? 400_000 : 200_000
}

export async function duoModels(io: SignInIo, token: string): Promise<readonly SignInModel[]> {
  const models = await availability(io, token, (await rootOf(io, token)).root)
  const pinned = text(record(models.pinnedModel).ref)
  const selectable = rows(models.selectableModels).flatMap(model => text(model.ref) ?? [])
  const fallback = text(record(models.defaultModel).ref)
  const refs = pinned !== undefined ? [pinned] : selectable.length > 0 ? selectable : fallback !== undefined ? [fallback] : []
  return refs.map(ref => ({ id: ref, contextWindow: windowOf(ref) }))
}

function sanitized(prompt: string): string {
  let clean = prompt.toWellFormed()
  const most = clean.length + 2
  for (let pass = 0; pass < most; pass++) {
    let next = clean
      .replace(/\uDB40[\uDC00-\uDC7F\uDD00-\uDDEF]/g, '')
      .replace(/\\udb40\\ud[c-f][0-9a-f]{2}/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\\+u003c!--|<!--/gi, '&lt;!--')
    if (/\[(?:\/\/|comment)\]:/i.test(next)) next = next.replace(/(^|\\n|\n)\s*\[(?:\/\/|comment)\]:\s*(?:<[^>]*>|#|\S*)\s*\((?:[^)\\]|\\.)*\)/gi, '$1').replace(/\[(\/\/|comment)\]:/gi, '[$1]\u200b:')
    for (const { tag, plain, escaped } of PROMPT_TAGS) next = next.replace(plain, (_match, slash: string) => `&lt;${slash}${tag}&gt;`).replace(escaped, (_match, slash: string) => `&lt;${slash}${tag}&gt;`)
    if (next === clean) return clean
    clean = next
  }
  throw new Error('The system prompt could not be made safe for GitLab Duo Agent.')
}

function said(content: CompatMessage['content']): string {
  if (typeof content === 'string') return content
  if (content === null) return ''
  return content.map(part => (part.type === 'text' ? part.text : `[${part.type}]`)).join('\n')
}

function erroredOf(messages: readonly Message[]): ReadonlySet<string> {
  return new Set(messages.flatMap(message => (message.type === 'user' && Array.isArray(message.message.content) ? message.message.content : [])).flatMap(block => (block.type === 'tool_result' && block.is_error === true ? [block.tool_use_id] : [])))
}

function transcript(messages: readonly CompatWireMessage[], errored: ReadonlySet<string>): { system: string; goal: string } {
  const system: string[] = []
  const turns: string[] = []
  let lastUser = ''
  for (const message of messages) {
    if (!('content' in message)) continue
    const body = said(message.content)
    if (message.role === 'system') system.push(body)
    else if (message.role === 'tool') turns.push(`<|im_start|>tool\n<ran:result${message.tool_call_id !== undefined && errored.has(message.tool_call_id) ? ' status=error' : ''}>\n${body}\n<|im_end|>`)
    else if (message.role === 'assistant') {
      const calls = (message.tool_calls ?? []).map(call => `<ran ${call.function.name}>${call.function.arguments || 'null'}</ran>`)
      if (body !== '' || calls.length > 0) turns.push(`<|im_start|>assistant\n${[...(body !== '' ? [body] : []), ...calls].join('\n')}\n<|im_end|>`)
    } else if (body !== '') {
      lastUser = body
      turns.push(`<|im_start|>user\n${body}\n<|im_end|>`)
    }
  }
  const prompt = system.join('\n\n')
  return turns.length > 1 ? { system: [prompt, HISTORY_NOTE].filter(Boolean).join('\n\n'), goal: turns.join('\n') } : { system: prompt, goal: lastUser }
}

function startOf(workflowId: string, options: CompatStreamOptions, place: Place, model: string, system: string, goal: string): Row {
  const tools = options.request.tool_choice === 'none' ? [] : (options.request.tools ?? []).map(tool => ({ name: tool.function.name, originalToolName: tool.function.name, serverName: 'mercury', description: tool.function.description ?? '', inputSchema: JSON.stringify(tool.function.parameters ?? { type: 'object', properties: {}, required: [] }), isApproved: true }))
  return {
    workflowID: workflowId,
    clientVersion: '1.0',
    workflowDefinition: DEFINITION,
    goal,
    workflowMetadata: JSON.stringify({ environment: 'ide', client_type: CLIENT_TYPE, ...(place.projectId !== undefined ? { projectId: place.projectId } : {}), namespaceId: place.root, rootNamespaceId: place.root, selectedModelIdentifier: model }),
    additional_context: [],
    clientCapabilities: CAPABILITIES,
    mcpTools: tools,
    preapproved_tools: tools.map(tool => tool.name),
    flowConfigSchemaVersion: 'v1',
    flowConfig: {
      version: 'v1',
      environment: 'ambient',
      flow: { entry_point: AGENT },
      components: [{ name: AGENT, type: 'AgentComponent', prompt_id: PROMPT, toolset: [], inputs: [{ from: 'context:goal', as: 'goal' }], ui_log_events: UI_LOG_EVENTS }],
      routers: [{ from: AGENT, to: 'end' }],
      prompts: [{ name: PROMPT, prompt_id: PROMPT, unit_primitives: ['duo_agent_platform'], prompt_template: { system: sanitized(system), user: '{{goal}}', placeholder: 'history' } }],
    },
  }
}

async function open(io: SignInIo, link: Link, place: Place, model: string): Promise<SignInSocket> {
  const url = new URL(link.service ?? `${GITLAB}/api/v4/ai/duo_workflows/ws`)
  url.protocol = 'wss:'
  if (place.projectId !== undefined) url.searchParams.set('project_id', place.projectId)
  if (link.service === undefined) url.searchParams.set('namespace_id', place.root)
  url.searchParams.set('root_namespace_id', place.root)
  url.searchParams.set('user_selected_model_identifier', model)
  url.searchParams.set('workflow_definition', DEFINITION)
  return io.socket(url.href, {
    headers: {
      ...link.headers,
      authorization: `Bearer ${link.token}`,
      'x-gitlab-client-type': CLIENT_TYPE,
      'x-gitlab-language-server-version': LANGUAGE_SERVER,
      'user-agent': `unknown/unknown unknown/unknown gitlab-language-server/${LANGUAGE_SERVER}`,
      origin: GITLAB,
      ...(place.projectId !== undefined ? { 'x-gitlab-project-id': place.projectId } : {}),
      'x-gitlab-namespace-id': place.root,
      'x-gitlab-root-namespace-id': place.root,
    },
  })
}

function* deltas(event: Row, session: Session): Generator<CompatStreamEvent> {
  const holder = nested(event.action, 'newCheckpoint') ?? nested(event, 'newCheckpoint') ?? nested(event, 'checkpoint') ?? {}
  const direct = text(holder.message) ?? text(holder.text) ?? text(holder.content) ?? text(nested(holder, 'checkpoint')?.message) ?? text(nested(holder, 'checkpoint')?.text)
  const log = direct !== undefined ? [{ message_type: 'agent', content: direct, message_id: 'direct' }] : rows(record(record(parsedText(holder.checkpoint)).channel_values).ui_chat_log)
  let turn = 0
  for (const [index, entry] of log.entries()) {
    if (entry.message_type === 'request' || entry.message_type === 'tool') turn++
    const content = typeof entry.content === 'string' ? entry.content : undefined
    if (entry.message_type !== 'agent' || content === undefined || content === '') continue
    const reasoning = entry.message_sub_type === 'reasoning'
    const key = text(entry.message_id) !== undefined ? `agent:${text(entry.message_id)}` : `${reasoning ? 'reasoning' : 'agent'}:${index}`
    const before = session.seen.get(key)
    const signature = `${turn}\u0000${content}`
    const delta = before === undefined ? (session.said.has(signature) ? '' : content) : content.startsWith(before) ? content.slice(before.length) : ''
    session.seen.set(key, content)
    session.said.add(signature)
    if (delta !== '') yield reasoning ? { type: 'reasoning-delta', text: delta } : { type: 'text-delta', text: delta }
  }
}

function requested(requestID: string | undefined, name: string): string {
  if (requestID === undefined) throw new Error(`GitLab Duo Agent sent the action ${name} with no requestID, so its answer could not be returned.`)
  return requestID
}

function actionOf(event: Row): Action | undefined {
  const wrapped = nested(event, 'action') ?? nested(event, 'workflowAction') ?? nested(event, 'toolCall')
  if (wrapped !== undefined) {
    if (nested(wrapped, 'newCheckpoint') !== undefined) return undefined
    const name = text(wrapped.name) ?? text(wrapped.action) ?? text(wrapped.type) ?? text(event.actionName)
    if (name === undefined) return undefined
    const requestID = text(wrapped.requestID) ?? text(wrapped.requestId) ?? text(wrapped.id) ?? text(event.requestID) ?? text(event.requestId)
    return { requestID: requested(requestID, name), name, args: nested(wrapped, 'args') ?? nested(wrapped, 'arguments') ?? wrapped }
  }
  for (const name of ACTIONS) {
    const args = nested(event, name)
    if (args !== undefined) return { requestID: requested(text(event.requestID) ?? text(event.requestId), name), name, args }
  }
  return undefined
}

function callOf(action: Action): { name: string; argumentsRaw: string } {
  if (!ACTIONS.includes(action.name)) return { name: action.name, argumentsRaw: JSON.stringify(action.args) }
  const name = text(action.args.toolName) ?? text(action.args.tool_name) ?? text(action.args.name) ?? ''
  const given = action.args.args ?? action.args.arguments
  return { name, argumentsRaw: JSON.stringify(record(typeof given === 'string' ? parsedText(given) : given)) }
}

async function closedFault(session: Session, error: unknown): Promise<CompatFault> {
  const { code, reason } = await session.socket.closed
  if (code < 4000 || code >= 5000) return { kind: 'transport-error', code: `socket-${code}`, message: error instanceof Error ? error.message : String(error), retryable: true }
  const status = code - 4000
  return { kind: 'http-error', code: `http-${status}`, status, message: `GitLab Duo Agent closed the session with HTTP ${status} (WebSocket ${code})${reason !== '' ? `: ${reason}` : ''}.`, retryable: status === 429 || status >= 500 }
}

async function* converse(session: Session, idleMs: number): AsyncGenerator<CompatStreamEvent, Ending> {
  for (;;) {
    let step: IteratorResult<string | Uint8Array> | 'idle'
    try {
      step = await withDeadline(session.frames.next(), idleMs, () => 'idle' as const)
    } catch (error) {
      return { kind: 'fault', fault: await closedFault(session, error) }
    }
    if (step === 'idle') return { kind: 'fault', fault: { kind: 'timeout', code: 'idle-timeout', message: `GitLab Duo Agent sent nothing for ${formatTimeLimit(idleMs, { space: true })}`, retryable: true } }
    if (step.done === true) return { kind: 'fault', fault: { kind: 'truncated-stream', code: 'socket-closed', message: 'GitLab Duo Agent closed the session before the turn finished.', retryable: true } }
    const event = record(parsedText(typeof step.value === 'string' ? step.value : new TextDecoder().decode(step.value)))
    yield* deltas(event, session)
    const status = text(event.status) ?? text(record(event.workflowStatus).status) ?? text(record(event.newCheckpoint).status)
    if (status === 'PLAN_APPROVAL_REQUIRED' || status === 'TOOL_CALL_APPROVAL_REQUIRED') return { kind: 'approval' }
    if (status === 'INPUT_REQUIRED' || status === 'FINISHED') return { kind: 'done' }
    if (status === 'FAILED' || status === 'STOPPED') {
      const message = text(event.error) ?? text(event.message) ?? status
      const again = /reached its maximum step limit|error processing your request in the duo agent platform/i.test(message)
      return { kind: 'fault', fault: { kind: 'api-error', code: `workflow-${status.toLowerCase()}`, message: `GitLab Duo Agent ${status === 'FAILED' ? 'failed' : 'stopped'}: ${message}`, retryable: again } }
    }
    const action = actionOf(event)
    if (action !== undefined) return { kind: 'action', action }
  }
}

function pendingOf(options: CompatStreamOptions): string | undefined {
  const asked = options.request.messages.filter((message): message is CompatMessage => 'content' in message).findLast(message => message.role === 'assistant' && (message.tool_calls?.length ?? 0) > 0)
  return asked?.tool_calls?.at(-1)?.id
}

function answerOf(requestID: string, options: CompatStreamOptions, errored: ReadonlySet<string>): Answer | undefined {
  const wire = options.request.messages.filter((message): message is CompatMessage => 'content' in message)
  const at = wire.findLastIndex(message => message.role === 'tool' && message.tool_call_id === requestID)
  if (at === -1 || wire.slice(at + 1).some(message => message.role === 'user' && said(message.content).trim() !== '')) return undefined
  const body = said(wire[at]!.content)
  return errored.has(requestID) ? { error: body } : { response: body }
}

function resumed(session: Session, answer: Answer): boolean {
  try {
    session.socket.send(JSON.stringify({ actionResponse: { requestID: session.requestID, plainTextResponse: answer } }))
  } catch (error) {
    passedOver(error)
    return false
  }
  session.held = false
  return true
}

function overflow(bytes: number): CompatFault {
  return { kind: 'api-error', code: 'context_length_exceeded', status: 400, message: `The conversation is ${bytes} bytes, and GitLab Duo Agent fails on one of ${GOAL_SOFT_BYTES} bytes or more.`, retryable: false }
}

function faultOf(error: unknown, options: CompatStreamOptions): CompatFault {
  if (options.signal?.aborted === true) return { kind: 'cancelled', code: 'cancelled', message: 'cancelled before GitLab Duo Agent answered', retryable: false }
  if (error instanceof Refused) return error.fault
  if (error instanceof SignInSocketRefused) return socketFault(error)
  return { kind: 'transport-error', code: 'transport', message: error instanceof Error ? error.message : String(error), retryable: false }
}

async function begun(io: SignInIo, token: string, options: CompatStreamOptions, system: string, goal: string, mayChange: boolean): Promise<Session> {
  const place = await placeOf(io, token)
  const group = await settle(io, token, place.root, mayChange)
  let workflowId: string | undefined
  try {
    const link = await linkOf(io, token, place)
    workflowId = await createWorkflow(io, token, place)
    const models = await availability(io, token, place.root).catch(passedOverAs<Row>({}))
    const model = text(record(models.pinnedModel).ref) ?? options.request.model
    const start = startOf(workflowId, options, place, model, system, goal)
    const socket = await open(io, link, place, model)
    socket.send(JSON.stringify({ startRequest: start }))
    return { socket, frames: socket.frames[Symbol.asyncIterator](), workflowId, place, link, model, start, group, goalBytes: Buffer.byteLength(goal), requestID: '', seen: new Map(), said: new Set(), held: false }
  } catch (error) {
    if (workflowId !== undefined) void stopWorkflow(io, token, workflowId)
    const fault = error instanceof Refused ? error.fault : error instanceof SignInSocketRefused ? socketFault(error) : undefined
    throw fault === undefined ? error : new Refused(forbidden(fault, group))
  }
}

export async function* duoTurn(options: CompatStreamOptions, messages: readonly Message[], io: SignInIo, token: string, mayChange: boolean): AsyncGenerator<CompatStreamEvent> {
  const errored = erroredOf(messages)
  const idleMs = options.idleTimeoutMs ?? IDLE_MS
  const asked = pendingOf(options)
  const kept = asked === undefined ? undefined : io.kept.take<Session>(`action:${asked}`)
  const answer = kept === undefined ? undefined : answerOf(kept.requestID, options, errored)
  let session: Session | undefined
  let settled = false
  try {
    if (kept !== undefined && answer !== undefined && resumed(kept, answer)) {
      io.kept.drop(`action:${kept.requestID}`)
      session = kept
    } else {
      if (kept !== undefined) io.kept.drop(`action:${kept.requestID}`)
      const { system, goal } = transcript(options.request.messages, errored)
      const bytes = Buffer.byteLength(goal)
      if (bytes >= GOAL_HARD_BYTES) {
        yield { type: 'stream-fault', fault: overflow(bytes) }
        return
      }
      session = await begun(io, token, options, system, goal, mayChange)
    }
    for (let approvals = 0; ; approvals++) {
      const ending = yield* converse(session, idleMs)
      if (ending.kind === 'approval' && approvals < MOST_APPROVALS) {
        session.socket.close()
        const socket = await open(io, session.link, session.place, session.model)
        session = { ...session, socket, frames: socket.frames[Symbol.asyncIterator]() }
        socket.send(JSON.stringify({ startRequest: { ...session.start, goal: '', additional_context: [], approval: { approval: {} } } }))
        continue
      }
      if (ending.kind === 'action') {
        const call = callOf(ending.action)
        const live: Session = { ...session, requestID: ending.action.requestID }
        io.kept.keep(`action:${live.requestID}`, live, {
          drop: () => {
            if (!live.held) return
            live.held = false
            live.socket.close()
            void stopWorkflow(io, token, live.workflowId)
          },
        })
        live.held = true
        session = undefined
        settled = true
        yield { type: 'tool-call-fragment', index: 0, id: live.requestID, name: call.name, argumentsFragment: call.argumentsRaw }
        yield { type: 'finish', reason: 'tool_calls', rawReason: ending.action.name, toolCalls: [{ index: 0, id: live.requestID, name: call.name, argumentsRaw: call.argumentsRaw, arguments: parsedText(call.argumentsRaw), malformed: false }] }
        return
      }
      if (ending.kind === 'done') {
        settled = true
        yield { type: 'finish', reason: settledFinishReason(0), rawReason: 'FINISHED', toolCalls: [] }
        return
      }
      if (ending.kind === 'approval') {
        yield { type: 'stream-fault', fault: { kind: 'api-error', code: 'workflow-approval', message: 'GitLab Duo Agent kept asking for an approval after Mercury gave it.', retryable: false } }
        return
      }
      yield { type: 'stream-fault', fault: session.goalBytes >= GOAL_SOFT_BYTES && ending.fault.code === 'workflow-failed' ? overflow(session.goalBytes) : forbidden(ending.fault, session.group) }
      return
    }
  } catch (error) {
    yield { type: 'stream-fault', fault: faultOf(error, options) }
  } finally {
    session?.socket.close()
    if (session !== undefined && !settled) void stopWorkflow(io, token, session.workflowId)
  }
}
