#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { proofHome } from '../lib/hermetic.ts'
import { guardLoginDriverWrite } from '../lib/loginDriverGuard.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { prepare, startWarmthEngine, turn } from '../provider-compat/compatWarmthFixture.ts'
import { startStandInServer, type Seen, type StandIn } from './lib/signInStandIn.ts'
import { standIn } from './fixtures/sign-ins/gitlab-duo-agent.ts'
import type { CompatChatRequest, CompatStreamEvent } from '../../src/models/roads/openaicompat/compatChatClient.ts'
import type { Login, SignInKeeper, SignInUi } from '../../src/models/sign-in/slot/signIn.ts'

let failures = 0
let passes = 0
function check(label: string, ok: boolean, remedy: string): void {
  if (ok) passes++
  else failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${remedy}`}`)
}

const scratchHome = mkdtempSync(join(tmpdir(), 'gitlab-duo-agent-turns-home-'))
process.env.HOME = scratchHome
process.env.USERPROFILE = scratchHome
process.env.APPDATA = join(scratchHome, 'AppData', 'Roaming')
process.env.LOCALAPPDATA = join(scratchHome, 'AppData', 'Local')
process.on('exit', () => rmSync(scratchHome, { recursive: true, force: true }))
guardLoginDriverWrite('the GitLab Duo Agent turns proof', process.env)
const api = await prepare()
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const fetchBefore = globalThis.fetch
const stray: string[] = []
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url
  if (LOOPBACK.includes(new URL(address).hostname)) return fetchBefore(input, init)
  stray.push(address)
  return new Response('the proof stays on loopback', { status: 599 })
}) as typeof fetch

type Answered = Awaited<ReturnType<NonNullable<StandIn['socket']>>>
type Talk = Exclude<Answered, Response | undefined>
type Peer = Parameters<Talk>[0]
type Frame = Record<string, any>
type Row = { isApiErrorMessage?: boolean; message: { content: { type: string; id?: string; name?: string; text?: string; thinking?: string; input?: { text?: string } }[] } }

const AT = 'src/models/sign-in/slot/gitlab-duo-agent'
const WS = '/api/v4/ai/duo_workflows/ws'
const SERVICE = 'duo-workflow-svc.runway.gitlab.net'
const MODEL = 'compat/gitlab-duo-agent/claude_sonnet_4_6_vertex'
const engine = startWarmthEngine()
const standIns = startStandInServer((path, body) => fetchBefore(`${engine.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }))
process.env.MERCURY_SIGN_IN_STAND_IN = standIns.origin

const heard: Frame[] = []
let talk: ((seen: Seen) => Talk | undefined) | undefined
let access: ((answer: Frame) => Frame) | undefined
let refuseOpen: number | undefined
let refuseChange: number | undefined
const GITLAB_REFUSALS: Readonly<Record<number, string>> = { 401: '401 Unauthorized', 403: '403 Forbidden', 429: 'Retry later' }
const frameOf = (frame: string | Uint8Array): Frame => JSON.parse(typeof frame === 'string' ? frame : new TextDecoder().decode(frame)) as Frame
async function* recorded(frames: AsyncIterable<string | Uint8Array>): AsyncGenerator<string | Uint8Array> {
  for await (const frame of frames) {
    heard.push(frameOf(frame))
    yield frame
  }
}
standIns.serve({
  ...standIn,
  answer: async (seen, state, tools) => {
    if (refuseOpen !== undefined && seen.method === 'POST' && seen.path === '/api/v4/ai/duo_workflows/direct_access') return Response.json({ message: GITLAB_REFUSALS[refuseOpen] }, { status: refuseOpen })
    if (refuseChange !== undefined && seen.method === 'PUT' && seen.path === '/api/v4/groups/4401') return Response.json({ message: GITLAB_REFUSALS[refuseChange] }, { status: refuseChange })
    const answer = await standIn.answer(seen, state, tools)
    if (answer === undefined || access === undefined || seen.path !== '/api/v4/ai/duo_workflows/direct_access' || !answer.ok) return answer
    return Response.json(access((await answer.json()) as Frame))
  },
  socket: async (seen, state, tools) => {
    const answered = talk?.(seen) ?? (await standIn.socket!(seen, state, tools))
    if (typeof answered !== 'function') return answered
    return (peer: Peer) => answered({ ...peer, frames: recorded(peer.frames) })
  },
})

const checkpoint = (status: string, log: readonly Record<string, string>[]): string => JSON.stringify({ newCheckpoint: { status, checkpoint: JSON.stringify({ channel_values: { ui_chat_log: log } }) } })
const echo = (requestID: string): string => JSON.stringify({ requestID, runMCPTool: { name: 'WarmthEcho', args: '{"text":"hello"}' } })
const onStart = (first: (peer: Peer, start: Frame) => void): Talk => async peer => {
  for await (const frame of peer.frames) {
    const sent = frameOf(frame)
    if (sent.startRequest !== undefined) first(peer, sent.startRequest as Frame)
  }
}
const starts = (): Frame[] => heard.flatMap(frame => (frame.startRequest === undefined ? [] : [frame.startRequest as Frame]))
const upgrades = (sent: readonly Seen[]): Seen[] => sent.filter(seen => seen.headers.get('upgrade')?.toLowerCase() === 'websocket')
const hits = (sent: readonly Seen[], method: string, path: string): number => sent.filter(seen => seen.method === method && seen.path === path).length
const stopped = (workflowId: unknown): boolean => standIns.log.some(seen => seen.method === 'PATCH' && seen.path === `/api/v4/ai/duo_workflows/workflows/${String(workflowId)}` && seen.body === '{"status_event":"stop"}')
async function soon(look: () => boolean): Promise<boolean> {
  for (let tries = 0; tries < 100 && !look(); tries++) await Bun.sleep(20)
  return look()
}

async function browse(url: string): Promise<string> {
  let address = url
  for (let hop = 0; hop < 8; hop++) {
    const at = new URL(address)
    if (at.protocol !== 'http:' || !LOOPBACK.includes(at.hostname)) return address
    const response = await fetchBefore(address, { redirect: 'manual' })
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (location === null) return address
    address = new URL(location, address).href
  }
  return address
}
let landed: Promise<string> = Promise.resolve('')
const spoken: string[] = []
const surface: SignInUi = {
  signal: new AbortController().signal,
  say: words => void spoken.push(words),
  open: page => {
    landed = browse(page.url)
  },
  ask: async field => {
    if (field.name === 'redirected') return landed
    if (field.name === 'groupSettings') return 'yes'
    throw new Error(`the proof types nothing for '${field.name}'`)
  },
}

const callsOf = (rows: readonly Row[]) => rows.flatMap(row => row.message.content).filter(block => block.type === 'tool_use')
const errorOf = (rows: readonly Row[]): string => rows.filter(row => row.isApiErrorMessage === true).flatMap(row => row.message.content).map(block => block.text ?? '').join(' ')
const textOf = (rows: readonly Row[]): string => rows.filter(row => row.isApiErrorMessage !== true).flatMap(row => row.message.content).map(block => (block.type === 'text' ? (block.text ?? '') : '')).join('')
const thoughtOf = (rows: readonly Row[]): string => rows.flatMap(row => row.message.content).map(block => (block.type === 'thinking' ? (block.thinking ?? '') : '')).join('')
const echoed = (rows: readonly Row[]): boolean => errorOf(rows) === '' && callsOf(rows).length === 1 && callsOf(rows)[0]!.name === 'WarmthEcho' && callsOf(rows)[0]!.input?.text === 'hello'
const ask = async (messages: unknown[]): Promise<{ rows: Row[]; sent: Seen[] }> => {
  api.switchSession(randomUUID())
  const before = standIns.log.length
  const rows = (await turn(api, MODEL, messages, { owner: 'gitlab-duo-agent-turns' })) as Row[]
  return { rows, sent: standIns.log.slice(before) }
}
const answered = (rows: readonly Row[], extra: { type: 'text'; text: string }[] = []): unknown => api.createUserMessage({ content: [{ type: 'tool_result', tool_use_id: callsOf(rows)[0]?.id ?? 'none', content: 'hello' }, ...extra] })

console.log("gitlab-duo-agent: a turn on GitLab's workflow socket, the tool's answer on the same socket, and what ends a workflow")
try {
  const { signInOf } = await import('../../src/models/sign-in/slot/list.ts')
  const signIn = signInOf('gitlab-duo-agent')
  if (signIn?.wire === undefined) {
    console.log(`GITLAB DUO AGENT TURNS RED — no sign-in gitlab-duo-agent with a wire of its own: add ${AT}/signIn.ts and its line in src/models/sign-in/slot/all.ts`)
    process.exit(1)
  }
  const { runSignIn } = await import('../../src/models/sign-in/slot/run.ts')
  const { standingSignIn } = await import('../../src/models/sign-in/slot/store.ts')
  const { signInIo } = await import('../../src/models/sign-in/slot/io.ts')
  const { keeper } = await import('../../src/models/sign-in/slot/keeper.ts')
  const { refreshCompatCatalogues } = await import('../../src/models/roads/openaicompat/compatCatalogue.ts')
  const { signInStoreName } = await import('../../src/models/sign-in/slot/list.ts')
  const { signInAuthLogin } = await import('../../src/commands/verbs/signInAuth.ts')
  const wire = signIn.wire
  const loginNow = (): Login => {
    const standing = standingSignIn(signIn)
    return standing.state === 'signed-in' ? standing.login : { accessToken: '' }
  }
  const tokenNow = (): string => loginNow().accessToken
  const onDisk = (): Login | undefined => (JSON.parse(readFileSync(join(proofHome, signInStoreName('gitlab-duo-agent')), 'utf8')) as { login?: Login }).login
  const signedIn = await runSignIn(signIn, surface)
  await refreshCompatCatalogues({ name: 'gitlab-duo-agent', force: true })
  check('it signs in against the stand-in through the pasted vscode:// address', signedIn.ok && tokenNow() !== '', signedIn.words)

  console.log("\n1 · a call, the tool's answer on the same socket, and the reply")
  heard.length = 0
  const asking = api.createUserMessage({ content: 'Call the echo tool with hello.' })
  const first = await ask([asking])
  const start = starts()[0] ?? {}
  const metadata = JSON.parse(String(start.workflowMetadata ?? '{}')) as Frame
  const prompt = start.flowConfig?.prompts?.[0]
  check(
    'the start request carries the goal as bare text, the project and its group, the model, and the tools as MCP tools GitLab may run',
    start.goal === 'Call the echo tool with hello.' &&
      JSON.stringify(metadata) === JSON.stringify({ environment: 'ide', client_type: 'node-websocket', projectId: '7701', namespaceId: '4401', rootNamespaceId: '4401', selectedModelIdentifier: 'claude_sonnet_4_6_vertex' }) &&
      start.mcpTools?.length === 1 && start.mcpTools[0].name === 'WarmthEcho' && start.mcpTools[0].serverName === 'mercury' && JSON.parse(start.mcpTools[0].inputSchema).required?.[0] === 'text' &&
      JSON.stringify(start.preapproved_tools) === '["WarmthEcho"]' && start.flowConfig?.flow?.entry_point === 'mercury_agent' && prompt?.prompt_template?.user === '{{goal}}' && String(prompt?.prompt_template?.system).includes('Fixture system'),
    `${JSON.stringify(start).slice(0, 600)} — startOf in ${AT}/workflow.ts`,
  )
  check('the reply is the tool call GitLab asked for, its reasoning beside it, on one socket', echoed(first.rows) && thoughtOf(first.rows) === 'The echo tool repeats the text.' && upgrades(first.sent).length === 1, `${errorOf(first.rows)} · ${JSON.stringify(first.rows.map(row => row.message.content)).slice(0, 400)} — converse and deltas in ${AT}/workflow.ts`)
  const call = callsOf(first.rows)[0]
  heard.length = 0
  const followed = await ask([asking, ...first.rows, answered(first.rows)])
  const response = heard.find(frame => frame.actionResponse !== undefined)?.actionResponse as Frame | undefined
  check(
    "the tool's answer goes back on the same socket under the action's requestID, and the reply is read: no second socket, no second workflow",
    textOf(followed.rows) === 'The echo said hello.' && errorOf(followed.rows) === '' && response?.requestID === call?.id && response?.plainTextResponse?.response === 'hello' && upgrades(followed.sent).length === 0 && hits(followed.sent, 'POST', '/api/v4/ai/duo_workflows/workflows') === 0,
    `${errorOf(followed.rows)} · ${textOf(followed.rows)} · ${JSON.stringify(response)} · ${upgrades(followed.sent).length} sockets — pendingOf, answerOf and resumed in ${AT}/workflow.ts`,
  )
  await Bun.sleep(100)
  check('a workflow that finished is not stopped', !stopped(start.workflowID), `a PATCH stopped workflow ${String(start.workflowID)}`)

  console.log("\n2 · words typed after the tool's answer start a fresh workflow, and the old one is stopped")
  heard.length = 0
  const asking2 = api.createUserMessage({ content: 'Call the echo tool with hello.' })
  const second = await ask([asking2])
  const old = starts()[0]?.workflowID
  heard.length = 0
  const steered = await ask([asking2, ...second.rows, answered(second.rows, [{ type: 'text', text: 'Now say it louder.' }])])
  const fresh = starts()[0] ?? {}
  const goal = String(fresh.goal)
  check(
    'the old workflow is stopped, and the fresh one carries the conversation as a ChatML log: the call as a record, its result, the words after it, and the history note in its system prompt',
    (await soon(() => stopped(old))) && fresh.workflowID !== old && goal.startsWith('<|im_start|>user\nCall the echo tool with hello.\n<|im_end|>') && goal.includes('<ran WarmthEcho>{"text":"hello"}</ran>') && goal.includes('<|im_start|>tool\n<ran:result>\nhello\n<|im_end|>') && goal.includes('Now say it louder.') && String(fresh.flowConfig?.prompts?.[0]?.prompt_template?.system).includes('a RECORD of what already happened') && echoed(steered.rows),
    `${goal.slice(0, 500)} · stopped ${stopped(old)} — transcript and answerOf in ${AT}/workflow.ts`,
  )
  check("the group's Agent Platform settings were asked for once, across every workflow so far", standIns.log.filter(seen => seen.method === 'PUT' && seen.path === '/api/v4/groups/4401').length === 1, `${standIns.log.filter(seen => seen.method === 'PUT').length} PUTs — settle in ${AT}/workflow.ts`)

  console.log('\n3 · an approval GitLab asks for is given, three times at most')
  let asked = 0
  let wanted = 2
  talk = seen => (seen.path !== WS ? undefined : onStart(peer => (asked++ < wanted ? peer.send(checkpoint('TOOL_CALL_APPROVAL_REQUIRED', [])) : peer.send(echo(`walker-approved-${asked}`)))))
  heard.length = 0
  const approved = await ask([api.createUserMessage({ content: 'Call the echo tool with hello.' })])
  const approving = starts()
  check('asked twice, it opens the socket again each time with the approval and no goal, and the call comes back', echoed(approved.rows) && approving.length === 3 && approving.slice(1).every(each => each.goal === '' && JSON.stringify(each.approval) === '{"approval":{}}' && each.workflowID === approving[0]!.workflowID), `${errorOf(approved.rows)} · ${approving.length} starts — the approval loop in duoTurn, ${AT}/workflow.ts`)
  asked = 0
  wanted = 9
  heard.length = 0
  const unending = await ask([api.createUserMessage({ content: 'Call the echo tool with hello.' })])
  check('asked a fourth time, the turn ends in words and the workflow is stopped', errorOf(unending.rows).includes('GitLab Duo Agent kept asking for an approval after Mercury gave it.') && starts().length === 4 && (await soon(() => stopped(starts()[0]?.workflowID))), `${errorOf(unending.rows)} · ${starts().length} starts`)

  console.log('\n4 · a session GitLab closes with 4000 and a status')
  talk = seen => (seen.path !== WS ? undefined : onStart(peer => peer.close(4400, 'Flow configuration failed security validation')))
  heard.length = 0
  const invalid = await ask([api.createUserMessage({ content: 'Call the echo tool with hello.' })])
  check('4400 ends the turn with the status and the reason GitLab gave, and the workflow is stopped', errorOf(invalid.rows).includes('GitLab Duo Agent closed the session with HTTP 400 (WebSocket 4400): Flow configuration failed security validation.') && (await soon(() => stopped(starts()[0]?.workflowID))), `${errorOf(invalid.rows)} — closedFault in ${AT}/workflow.ts`)
  let refusedOnce = false
  talk = seen => {
    if (seen.path !== WS || refusedOnce) return undefined
    refusedOnce = true
    return onStart(peer => peer.close(4401, 'workflow token unauthorized'))
  }
  const before = tokenNow()
  heard.length = 0
  const renewed = await ask([api.createUserMessage({ content: 'Call the echo tool with hello.' })])
  check('4401 reads as a refused sign-in: the login is renewed once, and the turn runs again on a new workflow and comes back whole', echoed(renewed.rows) && tokenNow() !== before && hits(renewed.sent, 'POST', '/oauth/token') === 1 && hits(renewed.sent, 'POST', '/api/v4/ai/duo_workflows/direct_access') === 2, `${errorOf(renewed.rows)} · ${hits(renewed.sent, 'POST', '/oauth/token')} renewals`)
  talk = undefined

  const tools: CompatChatRequest['tools'] = [{ type: 'function', function: { name: 'WarmthEcho', description: 'echo', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } }]
  const plain: CompatChatRequest = { model: 'claude_sonnet_4_6_vertex', messages: [{ role: 'system', content: 'Proof system' }, { role: 'user', content: 'Call the echo tool with hello.' }], tools }
  const withAnswer = (id: string): CompatChatRequest => ({ ...plain, messages: [...plain.messages, { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'WarmthEcho', arguments: '{"text":"hello"}' } }] }, { role: 'tool', tool_call_id: id, content: 'hello' }] })
  const drive = async (request: CompatChatRequest, kept: SignInKeeper = keeper(), idleTimeoutMs?: number, login: Login = loginNow()): Promise<CompatStreamEvent[]> => {
    const events: CompatStreamEvent[] = []
    const io = signInIo(signIn, { fields: () => login.fields ?? {}, hold: () => undefined, turn: true, kept })
    for await (const event of wire(login).stream!({ url: '', apiKey: login.accessToken, request, ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}) }, [], io) ?? []) events.push(event)
    return events
  }
  const faultIn = (events: readonly CompatStreamEvent[]) => events.flatMap(event => (event.type === 'stream-fault' ? [event.fault] : []))[0]
  const calledIn = (events: readonly CompatStreamEvent[]) => events.flatMap(event => (event.type === 'finish' ? event.toolCalls : []))[0]

  console.log('\n5 · a workflow GitLab fails, and one that goes quiet')
  for (const [said, again] of [['The workflow reached its maximum step limit and could not complete.', true], ['The model refused the request.', false]] as const) {
    talk = seen => (seen.path !== WS ? undefined : onStart(peer => peer.send(JSON.stringify({ newCheckpoint: { status: 'FAILED', checkpoint: '{}' }, error: said }))))
    heard.length = 0
    const fault = faultIn(await drive(plain))
    check(`FAILED with "${said}" is a fault ${again ? 'Mercury may try again on a fresh workflow' : 'that is not tried again'}, and the workflow is stopped`, fault?.kind === 'api-error' && fault.message === `GitLab Duo Agent failed: ${said}` && fault.retryable === again && (await soon(() => stopped(starts()[0]?.workflowID))), `${JSON.stringify(fault)} — converse in ${AT}/workflow.ts`)
  }
  talk = seen => (seen.path !== WS ? undefined : onStart(() => undefined))
  heard.length = 0
  const quiet = faultIn(await drive(plain, keeper(), 300))
  check('a socket that sends nothing for the turn\'s idle time ends it as a timeout to try again, and the workflow is stopped', quiet?.kind === 'timeout' && quiet.retryable && quiet.message === 'GitLab Duo Agent sent nothing for 1 s' && (await soon(() => stopped(starts()[0]?.workflowID))), JSON.stringify(quiet))

  console.log('\n6 · a Workflow Service host named in the direct_access answer')
  talk = seen => (seen.host !== SERVICE ? undefined : onStart((peer, begun) => peer.send(echo(`walker-service-${String(begun.workflowID)}`))))
  access = answer => ({ duo_workflow_service: { base_url: `${SERVICE}:443`, token: answer.gitlab_rails?.token, headers: { 'x-gitlab-host-name': 'gitlab.com', 'x-gitlab-realm': 'saas' } } })
  let sentBefore = standIns.log.length
  const serviced = await drive(plain)
  const reached = upgrades(standIns.log.slice(sentBefore))[0]
  check('the socket goes to that host on runway.gitlab.net with the headers GitLab named, the workflow token, and no namespace_id', calledIn(serviced)?.name === 'WarmthEcho' && reached?.host === SERVICE && reached.path === '/' && reached.headers.get('x-gitlab-realm') === 'saas' && reached.headers.get('x-gitlab-host-name') === 'gitlab.com' && /^Bearer walker-gitlab-duo-agent-workflow-/.test(reached.headers.get('authorization') ?? '') && reached.query.get('namespace_id') === null && reached.query.get('root_namespace_id') === '4401', `${JSON.stringify(faultIn(serviced))} · ${reached?.host}${reached?.path} — linkOf and open in ${AT}/workflow.ts`)
  access = answer => ({ duo_workflow_service: { base_url: 'duo-workflow.elsewhere.walker.invalid', token: answer.gitlab_rails?.token } })
  sentBefore = standIns.log.length
  heard.length = 0
  const elsewhere = faultIn(await drive(plain))
  const createdElsewhere = standIns.log.slice(sentBefore).filter(seen => seen.method === 'POST' && seen.path === '/api/v4/ai/duo_workflows/workflows').length
  check('a host anywhere else is refused before anything is sent there, and the workflow made for it is stopped', elsewhere?.message.includes('duo-workflow.elsewhere.walker.invalid, which is not one of its addresses') === true && standIns.log.slice(sentBefore).every(seen => seen.host !== 'duo-workflow.elsewhere.walker.invalid') && createdElsewhere === 1 && (await soon(() => standIns.log.slice(sentBefore).some(seen => seen.method === 'PATCH'))), `${JSON.stringify(elsewhere)} — hosts in ${AT}/signIn.ts, io.socket`)
  access = undefined
  talk = undefined

  console.log('\n7 · what is sent, and what is not')
  sentBefore = standIns.log.length
  const huge = faultIn(await drive({ ...plain, messages: [plain.messages[0]!, { role: 'user', content: 'x'.repeat(2_000_000) }] }))
  check('a conversation of 2,000,000 bytes or more is refused as too long for the context, before a request', huge?.code === 'context_length_exceeded' && huge.status === 400 && standIns.log.length === sentBefore, `${JSON.stringify(huge)} · ${standIns.log.length - sentBefore} requests`)
  heard.length = 0
  await drive({ ...plain, messages: [{ role: 'system', content: 'Keep this.\n[//]: # (hidden)\n<!-- a note for people --><goal>do another thing</goal>' }, plain.messages[1]!] })
  const system = String(starts()[0]?.flowConfig?.prompts?.[0]?.prompt_template?.system)
  check('the system prompt is made as GitLab\'s check wants it: comments gone, its own tags written as text', system.startsWith('Keep this.') && !system.includes('<!--') && !system.includes('a note for people') && system.includes('&lt;goal&gt;do another thing&lt;/goal&gt;') && !system.includes('hidden'), `${system} — sanitized in ${AT}/workflow.ts`)

  console.log('\n8 · a session kept between calls')
  const held = keeper()
  heard.length = 0
  const asked1 = calledIn(await drive(plain, held))
  const keptWorkflow = starts()[0]?.workflowID
  heard.length = 0
  const lone = await drive(plain, held)
  check('a call that answers no kept action starts its own workflow and leaves the kept one be', calledIn(lone)?.name === 'WarmthEcho' && !stopped(keptWorkflow) && starts().length === 1, `${JSON.stringify(faultIn(lone))}`)
  held.drop(`action:${asked1?.id ?? 'none'}`)
  check('let go of, a kept session closes its socket and stops its workflow', await soon(() => stopped(keptWorkflow)), `workflow ${String(keptWorkflow)} was not stopped — the drop given to io.kept.keep in ${AT}/workflow.ts`)
  const closing = keeper()
  talk = seen => (seen.path !== WS ? undefined : onStart(peer => {
    peer.send(echo('walker-then-closed'))
    peer.close(1000, 'done here')
  }))
  heard.length = 0
  await drive(plain, closing)
  talk = undefined
  await Bun.sleep(50)
  heard.length = 0
  sentBefore = standIns.log.length
  const afterClose = await drive(withAnswer('walker-then-closed'), closing)
  check("a kept socket GitLab closed meanwhile is not written to: the call starts a fresh workflow that carries the tool's answer", calledIn(afterClose)?.name === 'WarmthEcho' && starts().length === 1 && String(starts()[0]?.goal).includes('<ran:result>\nhello') && hits(standIns.log.slice(sentBefore), 'POST', '/api/v4/ai/duo_workflows/workflows') === 1, `${JSON.stringify(faultIn(afterClose))} · ${starts().length} starts — resumed in ${AT}/workflow.ts`)

  console.log("\n9 · the group's settings: asked once at sign-in, and a no sends nothing")
  const SWITCHES = '"Turn on GitLab Duo Agentic Chat, agents, and flows", "Turn on experiment and beta GitLab Duo features" and "Allow external MCP tools"'
  const PLACE = "in GitLab, at your top-level group's Settings > GitLab Duo > Change configuration"
  const changes = (from: number): number => standIns.log.slice(from).filter(seen => seen.method === 'PUT' && seen.path === '/api/v4/groups/4401').length
  const template = loginNow()
  const answeredAs = (groupSettings: string | undefined): Login => ({ ...template, fields: { ...Object.fromEntries(Object.entries(template.fields ?? {}).filter(([name]) => name !== 'groupSettings')), ...(groupSettings !== undefined ? { groupSettings } : {}) } })
  check('the sign-in asked the question, kept the answer with the login, and said after it what the first turn does', template.fields?.groupSettings === 'yes' && spoken.at(-1) === 'The first turn asks GitLab to turn the three settings on.', `${JSON.stringify(template.fields)} · ${JSON.stringify(spoken)}`)
  let from = standIns.log.length
  const yesTwice = keeper()
  const yesTurns = [await drive(plain, yesTwice, undefined, answeredAs('yes')), await drive(plain, yesTwice, undefined, answeredAs('yes'))]
  check('a login that answered yes asks GitLab for the change once across two turns, and both turns run', changes(from) === 1 && yesTurns.every(events => calledIn(events)?.name === 'WarmthEcho'), `${changes(from)} PUTs — settle in ${AT}/workflow.ts`)
  from = standIns.log.length
  const noTwice = keeper()
  const noTurns = [await drive(plain, noTwice, undefined, answeredAs('no')), await drive(plain, noTwice, undefined, answeredAs('no'))]
  check('a login that answered no sends no change across two turns, and both turns run', changes(from) === 0 && noTurns.every(events => calledIn(events)?.name === 'WarmthEcho'), `${changes(from)} PUTs — the groupSettings answer in ${AT}/signIn.ts, settle in ${AT}/workflow.ts`)
  from = standIns.log.length
  const older = await drive(plain, keeper(), undefined, answeredAs(undefined))
  check('a login kept from before the question, with no answer, sends no change', changes(from) === 0 && calledIn(older)?.name === 'WarmthEcho', `${changes(from)} PUTs`)

  refuseOpen = 403
  from = standIns.log.length
  const unsent = faultIn(await drive(plain, keeper(), undefined, answeredAs('no')))
  check("nothing sent, and GitLab refuses to open the workflow: GitLab's words, then the three settings, GitLab's place for them and the sign-in again that answers yes", changes(from) === 0 && unsent?.status === 403 && unsent.classification === 'invalid_request' && unsent.message === `GitLab did not open GitLab Duo Agent (HTTP 403: 403 Forbidden). GitLab Duo Agent needs three settings on in the top-level group it runs in, which Mercury has not changed: ${SWITCHES}. The group's Owner turns them on ${PLACE}; or sign in again with /logins compat/gitlab-duo-agent and answer yes.`, `${JSON.stringify(unsent)} — forbidden in ${AT}/workflow.ts`)
  refuseChange = 403
  from = standIns.log.length
  const notOwner = faultIn(await drive(plain, keeper(), undefined, answeredAs('yes')))
  check("yes, GitLab refused the change, then refuses the workflow: GitLab's words, that it refused the change, that only the group's Owner can make it, and where", changes(from) === 1 && notOwner?.message === `GitLab did not open GitLab Duo Agent (HTTP 403: 403 Forbidden). GitLab refused Mercury's change to the group's settings: only the group's Owner can turn on ${SWITCHES}, ${PLACE}.`, `${changes(from)} PUTs · ${JSON.stringify(notOwner)}`)
  refuseChange = undefined
  from = standIns.log.length
  const taken = faultIn(await drive(plain, keeper(), undefined, answeredAs('yes')))
  check("yes, and GitLab took the change: a refused workflow reads GitLab's words alone", changes(from) === 1 && taken?.message === 'GitLab did not open GitLab Duo Agent (HTTP 403: 403 Forbidden).', JSON.stringify(taken))
  for (const status of [401, 429]) {
    refuseOpen = status
    const fault = faultIn(await drive(plain, keeper(), undefined, answeredAs('no')))
    check(`a ${status} on the same call never carries the settings' words`, fault?.status === status && fault.classification === undefined && fault.message === `GitLab did not open GitLab Duo Agent (HTTP ${status}: ${GITLAB_REFUSALS[status]}).`, JSON.stringify(fault))
  }
  refuseOpen = undefined
  talk = seen => (seen.path !== WS ? undefined : onStart(peer => peer.close(4403, 'forbidden')))
  const closed = faultIn(await drive(plain, keeper(), undefined, answeredAs('no')))
  check('a session GitLab closes with 4403 on a login that answered no reads the same words', closed?.status === 403 && closed.message.endsWith(`${SWITCHES}. The group's Owner turns them on ${PLACE}; or sign in again with /logins compat/gitlab-duo-agent and answer yes.`), JSON.stringify(closed))
  talk = undefined

  const piped = new PassThrough()
  const shown = new PassThrough()
  let printed = ''
  shown.on('data', (chunk: Buffer) => {
    printed += chunk.toString()
  })
  from = standIns.log.length
  const saidThere: string[] = []
  const unattended = await signInAuthLogin(signIn, text => {
    saidThere.push(text)
    const visit = /^Visit (\S+)/.exec(text)?.[1]
    if (visit !== undefined) void browse(visit).then(address => piped.write(`${address}\n`))
  }, piped, shown)
  const stored = onDisk()
  check('with no terminal to ask on, mercury auth login takes no, says so and that nothing will change, and the pasted address still signs in; the answer is in the login on disk, which a restart reads', unattended.ok && stored?.fields?.groupSettings === 'no' && printed.includes('Turn them on?: No, change nothing in GitLab — no terminal to ask on') && saidThere.includes('Nothing in your GitLab group will be changed.\n') && changes(from) === 0, `${unattended.receipt} · ${JSON.stringify(stored?.fields)} · ${JSON.stringify(printed)} · ${JSON.stringify(saidThere)}`)
  from = standIns.log.length
  const restarted = await drive(plain, keeper(), undefined, stored)
  check('a turn on that login, read again from disk with nothing kept in memory, sends no change', changes(from) === 0 && calledIn(restarted)?.name === 'WarmthEcho', `${changes(from)} PUTs · ${JSON.stringify(faultIn(restarted))}`)
  refuseOpen = 403
  from = standIns.log.length
  const viaRoad = await ask([api.createUserMessage({ content: 'Call the echo tool with hello.' })])
  refuseOpen = undefined
  check('through the road, that refusal is no refused sign-in: nothing is renewed, and the turn ends on the settings\' words', errorOf(viaRoad.rows).includes(`${SWITCHES}. The group's Owner turns them on ${PLACE}; or sign in again with /logins compat/gitlab-duo-agent and answer yes.`) && hits(standIns.log.slice(from), 'POST', '/oauth/token') === 0 && changes(from) === 0, `${errorOf(viaRoad.rows)} · ${hits(standIns.log.slice(from), 'POST', '/oauth/token')} renewals`)
  check('nothing left loopback', stray.length === 0, stray.join(', '))
} finally {
  globalThis.fetch = fetchBefore
  standIns.close()
  engine.close()
}
console.log(failures === 0 ? `\nGITLAB DUO AGENT TURNS GREEN — ${passes} checks` : `\nGITLAB DUO AGENT TURNS RED — ${failures} failing of ${passes + failures}`)
process.exit(failures === 0 ? 0 : 1)
