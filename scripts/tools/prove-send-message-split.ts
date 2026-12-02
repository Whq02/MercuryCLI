import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'send-message-split-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9'
process.env.NODE_ENV = 'test'
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
await import('../../src/engine/tasks/tasks.ts')
const { SendMessageTool } = await import('../../src/tools/send-message/SendMessageTool.ts')
const resumePath = join(import.meta.dir, '../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
const ResumeCrewmateTool = existsSync(resumePath) ? (await import(resumePath)).ResumeCrewmateTool as typeof SendMessageTool : undefined
const { getPrompt } = await import('../../src/tools/send-message/prompt.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
const { registerAsyncCrewmate, registerCrewmateName, killAsyncCrewmate } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const { generateTaskId } = await import('../../src/engine/tasks/taskBase.ts')
const { getCrewmateTranscriptPath, writeCrewmateMetadata } = await import('../../src/sessions/transcripts/paths.ts')
const { asAgentId } = await import('../../src/sessions/transcripts/ids.ts')
const { getSessionId } = await import('../../src/boot/process-state/processState.ts')
const { entryToRecord } = await import('../../src/sessions/fabric/entryCodec.ts')
const { ordinalOf } = await import('../../src/sessions/fabric/ordinal.ts')
const { zodToJsonSchema } = await import('../../src/platform/primitives/zodToJsonSchema.ts')
type AppState = import('../../src/screen/app-state/AppStateStore.ts').AppState
type Output = { success: boolean; message: string }
let failures = 0
let checks = 0
const check = (label: string, yes: boolean, detail = '') => {
  checks++
  if (!yes) failures++
  console.log(`[${yes ? 'PASS' : 'FAIL'}] ${label}${!yes && detail ? ` — ${detail}` : ''}${yes ? '' : splitFixHint}`)
}
const splitFixHint = ' | fix: delivery, refusals and validation are call and validateInput in src/tools/send-message/SendMessageTool.ts (SendMessage) and src/tools/resume-crewmate/ResumeCrewmateTool.ts (ResumeCrewmate); the SendMessage prompt is getPrompt in src/tools/send-message/prompt.ts'
let state = { ...getDefaultAppState(), toolPermissionContext: getEmptyToolPermissionContext() } as AppState
const setState = (update: (prev: AppState) => AppState) => { state = update(state) }
const context = (agentId?: string) => ({
  getAppState: () => state, setAppState: setState, setAppStateForTasks: setState,
  options: { tools: [], commands: [], mcpClients: [], engineModel: 'fixture-model' },
  messages: [], abortController: new AbortController(), readFileState: new Map(), agentId,
}) as never
const call = async (tool: typeof SendMessageTool, to: string, message = 'the unchanged message\nwith a second line', agentId?: string) => {
  const answer = await tool.call({ to, message }, context(agentId), undefined as never, { requestId: 'split-proof' } as never) as { data: Output }
  const mapped = tool.mapToolResultToToolResultBlockParam(answer.data, 'split-call')
  check(`${tool.name} maps words alone and flags only a refusal`, Array.isArray(mapped.content) && mapped.content.length === 1 && (mapped.content[0] as { text?: string }).text === answer.data.message && mapped.is_error === (answer.data.success ? undefined : true), JSON.stringify(mapped))
  return answer.data
}
const launch = (name: string) => {
  const id = generateTaskId('local_agent')
  registerAsyncCrewmate({ agentId: id, description: name, prompt: 'work', setAppState: setState as never })
  registerCrewmateName(name, id, setState as never)
  return id
}
const pending = (id: string) => (state.tasks[id] as unknown as { pendingMessages: string[] }).pendingMessages
const mark = (id: string, status: string, error?: string) => {
  state = { ...state, tasks: { ...state.tasks, [id]: { ...state.tasks[id], status, ...(error ? { error } : {}) } as never } }
}
let ordinal = 0
const seed = (id: string) => {
  const path = getCrewmateTranscriptPath(asAgentId(id))
  mkdirSync(dirname(path), { recursive: true })
  const sessionId = String(getSessionId())
  const first = crypto.randomUUID()
  const entries = [
    { type: 'user', uuid: first, parentUuid: null, message: { role: 'user', content: 'work' } },
    { type: 'assistant', uuid: crypto.randomUUID(), parentUuid: first, message: { id: 'msg_split', role: 'assistant', model: 'fixture', content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 1, output_tokens: 1 } } },
  ]
  writeFileSync(path, entries.map(entry => JSON.stringify(entryToRecord({ ...entry, isSidechain: true, agentId: id, sessionId, timestamp: new Date().toISOString() } as never, { sessionId, nextOrdinal: () => ordinalOf(++ordinal), observedAt: new Date().toISOString(), source: { channel: 'interactive' } } as never))).join('\n') + '\n')
}
const evict = (id: string) => {
  const tasks = { ...state.tasks }
  delete tasks[id]
  state = { ...state, tasks, crewmateNameRegistry: new Map([...state.crewmateNameRegistry].filter(([, value]) => String(value) !== id)) }
}
const stop = (id: string) => killAsyncCrewmate(id, setState as never)
const guard = setTimeout(() => { console.log('[FAIL] split proof exceeded 120 seconds; a SendMessage or ResumeCrewmate call (src/tools/send-message/SendMessageTool.ts, src/tools/resume-crewmate/ResumeCrewmateTool.ts) never settled, so look at the last line printed above'); process.exit(1) }, 120_000)
guard.unref()

check('ResumeCrewmate exists as a separate verb', ResumeCrewmateTool !== undefined)
const id = launch('researcher')
const delivered = await call(SendMessageTool, 'researcher')
const delivery = `Delivered to researcher (id ${id}); it reads it at its next tool boundary.`
check('running delivery has one canonical spelling', delivered.success && delivered.message === delivery, delivered.message)
check('the running road queues the unchanged receiver notice', pending(id).length === 1 && pending(id)[0]!.includes('<status>message</status>') && pending(id)[0]!.includes('<message>the unchanged message\nwith a second line</message>'))
check('the id prints the known name too', (await call(SendMessageTool, id)).message === delivery)
for (const tool of [SendMessageTool, ResumeCrewmateTool].filter(Boolean) as typeof SendMessageTool[]) {
  for (const to of [id, 'researcher']) check(`${tool.name} refuses self by ${to === id ? 'id' : 'name'}`, !(await call(tool, to, 'self', id)).success)
  for (const [input, words] of [
    [{ to: ' ', message: 'x' }, 'Recipient ("to") must not be empty.'],
    [{ to: 'researcher', message: ' \n ' }, 'The message must not be empty.'],
  ] as const) {
    const verdict = await tool.validateInput!(input, context())
    check(`${tool.name} validates blank fields`, verdict.result === false && verdict.message === words && verdict.errorCode === 9, JSON.stringify(verdict))
  }
  const socket = await tool.validateInput!({ to: 'uds:', message: 'x' }, context())
  check(`${tool.name} treats a socket spelling as an ordinary unknown name`, socket.result === true && !(await call(tool, 'uds:')).success)
  check(`${tool.name} refuses unknown with the session names`, !(await call(tool, 'nobody-here')).success)
}
check('main cannot deliver to itself', !(await call(SendMessageTool, 'MAIN')).success)
if (ResumeCrewmateTool) {
  for (const to of [id, 'researcher']) {
    const before = pending(id).length
    const controller = (state.tasks[id] as unknown as { abortController: AbortController }).abortController
    const refusal = await ResumeCrewmateTool.call({ to, message: 'do not interrupt myself', interrupt: true } as never, context(id))
    check('interrupt refuses self without aborting or queuing', !refusal.data.success && !controller.signal.aborted && pending(id).length === before)
  }
  const deaf = launch('ignores-interrupt')
  const controller = (state.tasks[deaf] as unknown as { abortController: AbortController }).abortController
  const refusal = await ResumeCrewmateTool.call({ to: 'ignores-interrupt', message: 'must not start twice', interrupt: true } as never, context())
  check('an interrupt that has not settled refuses without starting a second turn or queuing a hidden retry', !refusal.data.success && refusal.data.message.includes('has not ended') && controller.signal.aborted && state.tasks[deaf]?.status === 'running' && (pending(deaf) ?? []).length === 0)
  stop(deaf)
}
const sender = launch('sender')
check('a crewmate delivers to main with the exact timing words', (await call(SendMessageTool, 'MAIN', 'hello', sender)).message === 'Delivered to the main agent; it reads it at its next tool boundary, or between turns starts a turn for it.')
if (ResumeCrewmateTool) {
  check('main is never resumed', !(await call(ResumeCrewmateTool, 'main', 'hello', sender)).success)
  const before = pending(id).length
  const taskCount = Object.keys(state.tasks).length
  const running = await call(ResumeCrewmateTool, 'researcher')
  const queue = before === 0 ? 'it reads it at its next tool boundary, or as its next turn when the current one ends' : `${before} earlier ${before === 1 ? 'message is' : 'messages are'} queued ahead of it; it reads them in order at its next tool boundary, or as its next turn when the current one ends`
  check('a running receiver queues the message in order, never registered twice', running.message === `Crewmate researcher (id ${id}) is still running, so nothing was resumed: the message was queued and ${queue}.` && pending(id).length === before + 1 && Object.keys(state.tasks).length === taskCount, running.message)
}
seed(id)
mark(id, 'completed')
const finished = await call(SendMessageTool, 'researcher')
check('SendMessage to a completed task refuses without starting work', !finished.success && finished.message === `Not delivered: researcher (id ${id}) has completed, so no turn of it is running to read a message. To give it this message as a new turn, call ResumeCrewmate with the same to and message.` && state.tasks[id]?.status === 'completed', finished.message)
if (state.tasks[id]?.status === 'running') stop(id)
await writeCrewmateMetadata(asAgentId(id), { agentType: 'mercury-crew', name: 'architect', description: 'architect', launchedAt: Date.now() })
evict(id)
const disk = await call(SendMessageTool, 'architect')
check('an evicted id-shaped name resolves and delivery never resumes it', !disk.success && disk.message.includes(`architect (id ${id}) has completed`) && state.tasks[id] === undefined, disk.message)
if (ResumeCrewmateTool) {
  const resumed = await call(ResumeCrewmateTool, 'architect')
  check('the id-shaped name resumes the sidecar id from disk', resumed.success && resumed.message.startsWith(`Crewmate architect (id ${id}) had completed; it was resumed in the background with your message, and its completion notice will come to you. Output file: `) && state.tasks[id]?.status === 'running', resumed.message)
  stop(id)
  seed(id)
  registerCrewmateName('researcher', id, setState as never)
  mark(id, 'failed', 'fixture failed')
  const childResume = await call(ResumeCrewmateTool, 'researcher', 'retry', sender)
  check('failed crewmate resumes, and a crewmate sender is told where the completion goes', childResume.success && childResume.message.includes('had failed (fixture failed)') && childResume.message.includes('Its completion notice goes to the main agent, not to you.') && state.tasks[id]?.status === 'running', childResume.message)
  stop(id)
}
const missing = launch('missing-record')
mark(missing, 'completed')
evict(missing)
await writeCrewmateMetadata(asAgentId(missing), { name: 'missing-record', description: 'missing', launchedAt: Date.now() })
for (const tool of [SendMessageTool, ResumeCrewmateTool].filter(Boolean) as typeof SendMessageTool[]) {
  const absent = await call(tool, 'missing-record')
  check(`${tool.name} names a missing transcript`, !absent.success && absent.message.includes('no transcript on disk'), absent.message)
}
for (const status of ['failed', 'killed']) {
  const finishedId = launch(`ended-${status}`)
  mark(finishedId, status, status === 'failed' ? 'failure reason' : undefined)
  const answer = await call(SendMessageTool, `ended-${status}`)
  check(`SendMessage never resumes a ${status} task`, !answer.success && answer.message.includes(status === 'failed' ? 'has failed (failure reason)' : 'has stopped') && state.tasks[finishedId]?.status === status)
  if (ResumeCrewmateTool) {
    const failedResume = await call(ResumeCrewmateTool, `ended-${status}`)
    check('a resume exception is an error with a next step', !failedResume.success && failedResume.message.includes(`No transcript found for crewmate ${finishedId}`) && failedResume.message.endsWith('Launch a new crewmate with Crewmate if the work is still wanted.'), failedResume.message)
  }
}
const expectedSend = `Delivers a message to a running crewmate of this session; it never starts work, and a crewmate that has finished is refused. Plain output reaches no crewmate: words travel only as messages. A running crewmate reads the message at its next tool boundary, else at the end of its turn; the main agent reads it the same way, and between turns it starts a turn for it. A message relayed to you is already rendered to the user.`
check('SendMessage prompt equals the contract and names no other tool', getPrompt() === expectedSend && !/\b(?:ResumeCrewmate|TaskUpdate|Crewmate)\b/.test(expectedSend))
const expectedSchemas = [
  { type: 'object', properties: { to: { type: 'string', description: 'The crewmate to send to: the id its launch receipt names or the name its launch gave it (a name two launches carried reaches the newest); "main" from a background crewmate reaches the agent that launched it' }, message: { type: 'string', description: 'The message' }, payloads: { description: 'Typed records for the receiver, at most 8, each a JSON object as text: {"schema":1,"kind":…}. Kinds: changed_symbols, test_results, diagnostics, lease_handoff, merge_verdict, cited_source; a refusal names the kind\'s fields. Yours arrive as declared: Mercury alone stamps origin. {"schema":1,"from":"<crewmate, self or main>"} passes on the records Mercury observed of that agent\'s work.', type: 'array', items: { type: 'string' } } }, required: ['to', 'message'] },
  { type: 'object', properties: { to: { type: 'string', description: 'The crewmate to resume: the id its launch receipt names or the name its launch gave it, running or finished; a name two launches carried reaches the newest' }, message: { type: 'string', description: 'Its next turn: what to do, written as you would brief it' }, payloads: { description: 'Typed records for the receiver, at most 8, each a JSON object as text: {"schema":1,"kind":…}. Kinds: changed_symbols, test_results, diagnostics, lease_handoff, merge_verdict, cited_source; a refusal names the kind\'s fields. Yours arrive as declared: Mercury alone stamps origin. {"schema":1,"from":"<crewmate, self or main>"} passes on the records Mercury observed of that agent\'s work.', type: 'array', items: { type: 'string' } }, model: { description: 'Model for the resumed turn of a finished crewmate; omitted, its recorded model stays. Read mercury://models for available ids.', type: 'string' }, effort: { description: 'Effort for the resumed turn; omitted, its recorded effort stays. Max is admitted; an unsupported lower tier is refused, not clamped.', type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] }, interrupt: { description: 'Interrupt a running turn and start this message as its next turn; omitted or false, deliver it at the next tool boundary.', type: 'boolean' } }, required: ['to', 'message'] },
]
for (const [index, tool] of [SendMessageTool, ResumeCrewmateTool].entries()) {
  if (!tool) continue
  const schema = zodToJsonSchema(tool.inputSchema as never) as Record<string, unknown>
  delete schema.$schema
  check(`${tool.name} schema is byte-identical to the contract`, JSON.stringify(schema) === JSON.stringify(expectedSchemas[index]), JSON.stringify(schema))
  const description = await tool.prompt({ tools: [] } as never)
  const bytes = Buffer.byteLength(JSON.stringify({ name: tool.name, description, input_schema: schema, eager_input_streaming: true, defer_loading: true }))
  console.log(`${tool.name} definition bytes=${bytes}`)
  check(`${tool.name} definition has the specified byte budget`, bytes === [1359, 2042][index])
  check(`${tool.name} is deferred with a search hint`, tool.shouldDefer === true && Boolean(tool.searchHint))
}
for (const task of Object.values(state.tasks)) if (task.type === 'local_agent') stop(task.id)
clearTimeout(guard)
console.log(`send-message-split: ${checks} checks, ${failures} failed`)
rmSync(home, { recursive: true, force: true })
process.exit(failures === 0 ? 0 : 1)
