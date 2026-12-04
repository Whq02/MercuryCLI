#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod/v4'

process.env.MERCURY_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'queued-message-turn-'))
process.env.MERCURY_DAEMON_DIR = mkdtempSync(join(tmpdir(), 'queued-message-turn-daemon-'))
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_DESKTOP_DRIVER = 'none'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
for (const k of ['MERCURY_BARE', 'MERCURY_EFFORT_LEVEL', 'MERCURY_MAX_OUTPUT_TOKENS', 'MERCURY_COMPACT', 'MERCURY_AUTO_COMPACT', 'NODE_ENV', 'MERCURY_HOME']) delete process.env[k]

const { turnDoor } = await import('../../src/engine/turnDoor.ts')
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setIsInteractive(false)
const work = join(process.env.MERCURY_CONFIG_DIR, 'work')
mkdirSync(work, { recursive: true })
bootstrap.setOriginalCwd(work)
bootstrap.setCwdState(work)
bootstrap.setProjectRoot(work)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
await import('../../src/engine/tasks/tasks.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { queueOperatorMessage, takeOperatorMessages } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const seam = await import('../../src/crew/board/seam.ts')
const { ResumeCrewmateTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
import type { AppState } from '../../src/screen/app-state/AppStateStore.ts'

let failures = 0
let checks = 0
function check(label: string, cond: boolean, detail = ''): void {
  checks++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 600)}` : ''}`)
  if (!cond) failures++
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — queued-message turn prover exceeded 120s')
  process.exit(1)
}, 120_000)
guard.unref?.()

type AnyMsg = Record<string, unknown> & { type?: string }
const MODEL = 'claude-opus-4-8'
const agentTask = (id: string, status = 'running'): Record<string, unknown> => ({ id, type: 'local_agent', status, description: `Lane ${id}`, agentId: id, agentType: 'mercury-crew', prompt: '', startTime: Date.now(), isBackgrounded: true, outputFile: '', outputOffset: 0, notified: false })

function makeTool(name: string): never {
  return {
    name,
    async description() { return 'rig tool' },
    async prompt() { return 'rig tool' },
    inputSchema: z.object({ text: z.string().optional() }),
    userFacingName: () => name,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isMcp: false,
    needsPermissions: () => false,
    async validateInput() { return { result: true } },
    async call(input: Record<string, unknown>) { return { data: `echo:${(input?.text as string) ?? ''}` } },
    mapToolResultToToolResultBlockParam: (data: unknown, toolUseId: string) => ({ type: 'tool_result', tool_use_id: toolUseId, content: String(data) }),
  } as never
}

type Store = { state: Record<string, unknown>; set: (f: (prev: AppState) => AppState) => void; get: () => AppState }
function makeStore(tasks: Record<string, unknown>): Store {
  const store: Store = {
    state: { ...(getDefaultAppState() as unknown as Record<string, unknown>), effortValue: 'high', tasks, crewmateNameRegistry: new Map<string, string>() },
    set(f) { store.state = f(store.state as unknown as AppState) as unknown as Record<string, unknown> },
    get: () => store.state as unknown as AppState,
  }
  return store
}
function makeCtx(store: Store, agentId: string | undefined): { ctx: Record<string, unknown>; abortController: AbortController } {
  const abortController = new AbortController()
  const ctx: Record<string, unknown> = {
    abortController,
    options: {
      commands: [], tools: [makeTool('EchoTool')], engineModel: MODEL, thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {},
      isNonInteractiveSession: true, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: store.get,
    setAppState: store.set,
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(100),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    agentId,
  }
  return { ctx, abortController }
}

type CallRecord = { messages: unknown[] }
function makeModel(script: unknown[][], onCall: (index: number) => void): { calls: CallRecord[]; callModel: unknown } {
  const calls: CallRecord[] = []
  async function* callModel(req: { messages: unknown[] }): AsyncGenerator<never, void> {
    const idx = calls.length
    calls.push({ messages: [...req.messages] })
    onCall(idx)
    const steps = script[idx]
    if (!steps) throw new Error(`model script exhausted at call ${idx}`)
    for (const s of steps) yield s as never
  }
  return { calls, callModel }
}
const allowAll = async (_tool: unknown, input: Record<string, unknown>) => ({ behavior: 'allow', updatedInput: input, decisionReason: { type: 'other', reason: 'rig' } }) as never
const textTurn = (text: string): unknown => {
  const m = createAssistantMessage({ content: text })
  m.message.stop_reason = 'end_turn'
  return m
}

async function run(store: Store, agentId: string | undefined, script: unknown[][], onCall: (index: number) => void): Promise<{ yields: AnyMsg[]; calls: CallRecord[]; terminal: Record<string, unknown> }> {
  const rig = makeCtx(store, agentId)
  const { calls, callModel } = makeModel(script, onCall)
  const gen = turnDoor({
    messages: [createUserMessage({ content: 'write the spec' })] as never,
    systemPrompt: ['rig system prompt'] as never,
    userContext: {},
    systemContext: {},
    canUseTool: allowAll as never,
    toolUseContext: rig.ctx as never,
    querySource: 'agent:mercury-crew' as never,
    deps: {
      callModel: callModel as never,
      autoFold: (async () => ({ wasFolded: false })) as never,
      prune: (async (messages: unknown[]) => ({ messages })) as never,
      uuid: (() => { let n = 0; return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` })(),
    },
  })
  const yields: AnyMsg[] = []
  let r = await gen.next()
  while (!r.done) {
    yields.push(r.value as AnyMsg)
    r = await gen.next()
  }
  await new Promise(resolve => setTimeout(resolve, 5))
  return { yields, calls, terminal: r.value as Record<string, unknown> }
}
const textsOf = (msgs: unknown[]): string[] => {
  const out: string[] = []
  for (const m of msgs as AnyMsg[]) {
    if (m?.type === 'attachment') {
      const att = m.attachment as { prompt?: unknown } | undefined
      if (typeof att?.prompt === 'string') out.push(att.prompt)
      continue
    }
    if (m?.type !== 'user') continue
    const c = (m.message as { content?: unknown } | undefined)?.content
    if (typeof c === 'string') out.push(c)
    else if (Array.isArray(c)) for (const b of c as AnyMsg[]) if (b?.type === 'text' && typeof b.text === 'string') out.push(b.text)
  }
  return out
}
const RULE = 'the queued_message rule in src/engine/loop/turn/noToolReply.ts hands a seat the posts that name it (getSwarmAttachments in src/engine/attachments/queuedCommands.ts, swarmBoundary in src/crew/board/seam.ts, boundary in src/crew/board/store/reading.ts)'
let serial = 0
const board = () => seam.swarmStore()!
const seated = (id: string, name = id): void => seam.latchSwarmCrewmate(id, name)
function post(text: string, mentions: string[], from = 'main'): void {
  const receipt = board().post(seam.swarmPrincipal(from)!, { clientOpId: `rig-${++serial}`, kind: 'ask', text, mentions })
  assert(receipt.ok, JSON.stringify(receipt))
}
const waitingFor = (id: string): string => seam.swarmBoundary(id, new Set()).map(packet => packet.text).join('\n')
let lanes = 0
const lane = (): string => `agent-q${++lanes}`

section('§1 a post that names the seat, written while its turn runs, starts a new turn before the run ends')
{
  const id = lane()
  const store = makeStore({ [id]: agentTask(id) })
  seated(id)
  const r = await run(store, id, [[textTurn('I have written and verified docs/18.')], [textTurn('docs/18 now conforms to docs/21 §0.')]], index => {
    if (index === 0) post('The shared Runtime Contract is now written in docs/21 §0. Read it now and make docs/18 conform exactly.', [id])
  })
  check('the run made two model calls: the post became the next turn', r.calls.length === 2, `${r.calls.length} — ${RULE}`)
  check('the run ended completed, after the second turn, never between', r.terminal.reason === 'completed', `${JSON.stringify(r.terminal)} — the run must end only after the post is answered; ${RULE}`)
  const second = textsOf(r.calls[1]?.messages ?? [])
  check('the second call carries the post as its newest row', second.at(-1)?.includes('make docs/18 conform exactly') === true, `${JSON.stringify(second.slice(-2)).slice(0, 400)} — ${RULE}`)
  check('the first call carried no such row', !textsOf(r.calls[0]?.messages ?? []).some(text => text.includes('conform exactly')), 'the post is written during call 0, so only a later call may carry it')
  check('the post reached the transcript as a row that names its board event', r.yields.some(m => m.type === 'attachment' && Array.isArray((m.attachment as { boardEventIds?: unknown }).boardEventIds) && textsOf([m]).some(text => text.includes('conform exactly'))), `${RULE}; the row is a queued_command attachment that carries boardEventIds`)
  const assistantTexts = r.yields.filter(m => m.type === 'assistant').map(m => JSON.stringify((m.message as { content: unknown }).content))
  check('both replies stand in the transcript', assistantTexts.some(t => t.includes('verified docs/18')) && assistantTexts.some(t => t.includes('conforms to docs/21')), 'the run must yield the assistant replies of both turns; see the turn loop in src/engine/loop/turn-machine.ts')
}

section('§2 nothing that names the seat, nothing invented: a quiet run ends on its first reply, and so does one that only hears the crew')
{
  const id = lane()
  const other = lane()
  const store = makeStore({ [id]: agentTask(id), [other]: agentTask(other) })
  seated(id)
  seated(other)
  const quiet = await run(store, id, [[textTurn('done')]], () => {})
  check('one call, completed', quiet.calls.length === 1 && quiet.terminal.reason === 'completed', `${quiet.calls.length} ${JSON.stringify(quiet.terminal)} — with nothing posted the rule must decide nothing and let the reply stand; ${RULE}`)
  const heard = await run(store, id, [[textTurn('done')]], index => {
    if (index === 0) {
      post('a word for the whole crew', [])
      post('a word for the other seat', [other])
    }
  })
  check('a post that names no seat, and one that names another, never keep a seat running', heard.calls.length === 1 && heard.terminal.reason === 'completed', `${heard.calls.length} ${JSON.stringify(heard.terminal)} — only a post that names the seat is handed over at its turn's end (boardNamesSeat in src/crew/board/waits.ts)`)
  check('they wait for its next tool boundary all the same', waitingFor(id).includes('a word for the whole crew') && waitingFor(id).includes('a word for the other seat'), `${waitingFor(id).slice(0, 300)} — boundary in src/crew/board/store/reading.ts keeps every post for the seat's next boundary`)
  const lead = await run(store, undefined, [[textTurn('done')]], index => {
    if (index === 0) post('for the seat, not for the lead', [other])
  })
  check("the lead's own run is never handed a seat's post", lead.calls.length === 1 && waitingFor(other).includes('for the seat, not for the lead'), `${lead.calls.length} — a run with no agent id takes nothing at its turn's end (getSwarmAttachments in src/engine/attachments/queuedCommands.ts)`)
}

section('§3 two posts written in one turn ride one new turn, in order; a third written during that turn rides a third')
{
  const id = lane()
  const store = makeStore({ [id]: agentTask(id) })
  seated(id)
  const r = await run(store, id, [[textTurn('first reply')], [textTurn('second reply')], [textTurn('third reply')]], index => {
    if (index === 0) {
      post('guidance one', [id])
      post('guidance two', [id])
    }
    if (index === 1) post('guidance three', [id])
  })
  check('three calls', r.calls.length === 3, `${r.calls.length} — each reply that ends without tool calls and finds a post that names the seat must start another turn; ${RULE}`)
  const second = textsOf(r.calls[1]?.messages ?? []).join('\n')
  check('the second call carries both earlier posts in order', second.indexOf('guidance one') >= 0 && second.indexOf('guidance two') > second.indexOf('guidance one') && !second.includes('guidance three'), `${second.slice(-400)} — ${RULE}`)
  check('the third call carries the third', textsOf(r.calls[2]?.messages ?? []).some(text => text.includes('guidance three')), `a post written during the second turn must ride a third turn; ${RULE}`)
  check('completed, and no post is handed over twice', r.terminal.reason === 'completed' && textsOf(r.calls[2]?.messages ?? []).join('\n').split('guidance one').length === 2, `${JSON.stringify(r.terminal)} — a post a turn already carries is not handed over again (swarmEventIds in src/crew/board/seam.ts)`)
}

section("§4 the operator's own queue to a seat drains by count")
{
  const store = makeStore({ a1: agentTask('a1') })
  queueOperatorMessage('a1', 'operator one', store.set)
  queueOperatorMessage('a1', 'operator two', store.set)
  const taken = takeOperatorMessages('a1', store.get, store.set, 1)
  const left = ((store.state.tasks as Record<string, { operatorMessages?: string[] }>).a1?.operatorMessages ?? [])
  check('takeOperatorMessages takes the first of two and leaves the second', JSON.stringify(taken) === JSON.stringify(['operator one']) && JSON.stringify(left) === JSON.stringify(['operator two']), `${JSON.stringify([taken, left])} — takeOperatorMessages in src/engine/tasks/local-agent/crewmateTask.tsx must honour its limit`)
}

section('§5 ResumeCrewmate on a running crewmate posts the message to it on the board, even with a model or effort named, and says so')
{
  const TOOL = 'the running branch of call in src/tools/resume-crewmate/ResumeCrewmateTool.ts (swarmAsk in src/crew/board/seam.ts)'
  const store = makeStore({ addbsftfg: agentTask('addbsftfg'), peer0001: agentTask('peer0001'), done0001: agentTask('done0001', 'completed'), adrift01: agentTask('adrift01'), wait0001: agentTask('wait0001') })
  ;(store.state.crewmateNameRegistry as Map<string, string>).set('opus-consistency-c2', 'addbsftfg')
  seated('addbsftfg', 'opus-consistency-c2')
  seated('peer0001', 'peer')
  seated('done0001', 'finished-seat')
  const rig = makeCtx(store, undefined)
  const parent = createAssistantMessage({ content: 'resuming' })
  type Answer = { data: { success: boolean; message: string } }
  const asks = (text: string): number => board().view().events.filter(event => event.kind === 'ask' && event.text === text && event.mentions.includes('addbsftfg')).length
  const first = (await ResumeCrewmateTool.call({ to: 'opus-consistency-c2', effort: 'medium', message: 'Director rulings on your four decision items.' } as never, rig.ctx as never, allowAll as never, parent as never)) as Answer
  check('the call succeeds: the message is posted, nothing is refused', first.data.success === true, `${JSON.stringify(first.data)} — ${TOOL}`)
  check('the answer says the message was posted on the crew board and when it is read', first.data.message.includes('your message was posted to it on the crew board') && first.data.message.includes('next tool boundary'), `${first.data.message} — ${TOOL}`)
  check('the answer says the effort was not applied and where it would be', first.data.message.includes('effort medium was not applied') && first.data.message.includes('once it has finished'), `${first.data.message} — the kept-overrides sentence in src/tools/resume-crewmate/ResumeCrewmateTool.ts`)
  check('the board holds the message once, as an ask from the lead that names the seat', asks('Director rulings on your four decision items.') === 1 && board().view().events.find(event => event.text === 'Director rulings on your four decision items.')?.author.agentId === 'main', `${asks('Director rulings on your four decision items.')} — ${TOOL}`)
  const second = (await ResumeCrewmateTool.call({ to: 'addbsftfg', message: 'And one more.' } as never, rig.ctx as never, allowAll as never, parent as never)) as Answer
  check('a second message, by the id, is a second post and names no override', second.data.success === true && asks('And one more.') === 1 && !second.data.message.includes('not applied'), `${second.data.message} — ${TOOL}`)
  const waiting = waitingFor('addbsftfg')
  check('the seat reads both at its next boundary, in order', waiting.indexOf('Director rulings') >= 0 && waiting.indexOf('And one more.') > waiting.indexOf('Director rulings'), `${waiting.slice(0, 300)} — boundary in src/crew/board/store/reading.ts`)
  const both = (await ResumeCrewmateTool.call({ to: 'addbsftfg', model: 'claude-opus-4-8', effort: 'max', message: 'Third.' } as never, rig.ctx as never, allowAll as never, parent as never)) as Answer
  check('model and effort together are both named as kept for a finished resume', both.data.success === true && both.data.message.includes('model claude-opus-4-8 and effort max were not applied'), `${both.data.message} — the kept-overrides sentence in src/tools/resume-crewmate/ResumeCrewmateTool.ts`)
  const adrift = (await ResumeCrewmateTool.call({ to: 'adrift01', message: 'Are you there?' } as never, rig.ctx as never, allowAll as never, parent as never)) as Answer
  check('a running crewmate that holds no seat on the board is not told quietly: the answer says the post was refused and why', adrift.data.success === false && adrift.data.message.includes('could not be posted to it on the crew board') && adrift.data.message.includes('no seat named adrift01'), `${adrift.data.message} — ${TOOL}`)

  const release = seam.reserveSwarmLaunch('wait0001', { name: 'waiting-seat', description: 'Lane wait0001' })
  const early = (await ResumeCrewmateTool.call({ to: 'wait0001', message: 'An early word.' } as never, rig.ctx as never, allowAll as never, parent as never)) as Answer
  check('a running crewmate whose launch has not joined the board yet is put on it at that moment, under the name its launch reserved, and the message is posted to it', early.data.success === true && early.data.message.includes('your message was posted to it on the crew board') && board().seats().some(each => each.agent === 'wait0001' && each.name === 'waiting-seat'), `${early.data.message} · seats ${board().seats().map(each => each.name).join(', ')} — swarmAsk in src/crew/board/seam.ts enrols a launch the board holds only as reserved (reservedName in src/crew/board/store/enrollment.ts)`)
  seated('wait0001', 'waiting-seat')
  const joins = board().screenEvents(0).filter(event => event.author.agentId === 'wait0001' && event.lifecycle?.kind === 'joined').length
  check('…and when its run starts it reads the message at its first boundary, having joined once', waitingFor('wait0001').includes('An early word.') && joins === 1, `${joins} joined row(s) · ${waitingFor('wait0001').slice(0, 200)} — latchSwarmCrewmate in src/crew/board/seam.ts finds the seat already on the board`)
  release()

  const LEAD_ONLY = 'Only the lead can interrupt a seat or change its model or effort. Ask the lead on its next active turn.'
  const POST_IT = 'Only the lead resumes a seat with ResumeCrewmate. A CrewBoard post that names a finished seat gives it a turn; a seat that was stopped or paused waits for the lead, so ask the lead on its next active turn.'
  const seat = makeCtx(store, 'peer0001')
  const note = (await ResumeCrewmateTool.call({ to: 'addbsftfg', message: 'A note from a peer.' } as never, seat.ctx as never, allowAll as never, parent as never)) as Answer
  check('a crewmate\'s ResumeCrewmate to a running peer is a post of its own', note.data.success === true && board().view().events.find(event => event.text === 'A note from a peer.')?.author.agentId === 'peer0001', `${note.data.message} — ${TOOL}`)
  for (const [label, input, words] of [['interrupt it', { to: 'addbsftfg', message: 'Stop.', interrupt: true }, LEAD_ONLY], ['change its model', { to: 'addbsftfg', message: 'Switch.', model: 'claude-opus-4-8' }, LEAD_ONLY], ['resume a finished one, and is told to post to it', { to: 'done0001', message: 'Once more.' }, POST_IT]] as const) {
    const refused = (await ResumeCrewmateTool.call(input as never, seat.ctx as never, allowAll as never, parent as never)) as Answer
    check(`a crewmate cannot ${label}`, refused.data.success === false && refused.data.message === words, `${refused.data.message} — the peer rule in src/tools/resume-crewmate/ResumeCrewmateTool.ts holds for every crewmate and says what to do next`)
  }
  seam.settleSwarmCrewmate('done0001')
  seam.mirrorSwarmNotice('done0001', 'the finished seat ended', 'finished-seat completed', 'completed')
  const told = board().post(seam.swarmPrincipal('peer0001')!, { clientOpId: 'peer-names-finished', kind: 'ask', text: 'Once more, from a peer.', mentions: ['done0001'] })
  check('and the post it is told to write does give the finished seat a turn: a wake is queued for it', told.ok && board().pendingWakes().some(wake => wake.agent === 'done0001'), `${JSON.stringify(told)} — wakeState.posted in src/crew/board/wakeState.ts queues a wake for a parked seat a post names`)
}

section('§6 a board packet handed over speaks one task row for each post between the lead and a crewmate, and none for a post between two crewmates')
{
  const FRAMES = 'speakBoardMessageFrames in src/engine/tasks/local-agent/crewmateTask.tsx, called where getSwarmAttachments in src/engine/attachments/queuedCommands.ts hands a packet over (boundary in src/crew/board/store/reading.ts names each post\'s author)'
  const { getSwarmAttachments } = await import('../../src/engine/attachments/queuedCommands.ts')
  const { drainRows } = await import('../../src/daemon/runner/sdkEventQueue.ts')
  const { getIsInteractive, setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
  const wasInteractive = getIsInteractive()
  setIsInteractive(false)
  const store = makeStore({ frame0001: agentTask('frame0001'), frame0002: agentTask('frame0002') })
  seated('frame0001', 'frame-one')
  seated('frame0002', 'frame-two')
  type Spoken = { type?: string; state?: string; task_id?: string; summary?: string; status?: string }
  const spoken = (): Spoken[] => (drainRows() as Spoken[]).filter(row => row.type === 'task' && row.state === 'progress' && typeof row.summary === 'string')
  post('F-LEAD-ONE', ['frame0001'])
  post('F-LEAD-TWO', ['frame0001'])
  post('F-PEER', ['frame0001'], 'frame0002')
  spoken()
  const handed = getSwarmAttachments(makeCtx(store, 'frame0001').ctx as never, [])
  const toSeat = spoken()
  check('a crewmate handed two posts of the lead and one of a peer in one packet: two rows, each under its own id, "The main agent sent a message", no status', handed.length === 1 && toSeat.length === 2 && toSeat.every(row => row.task_id === 'frame0001' && row.summary === 'The main agent sent a message' && !('status' in row)), `${handed.length} packet(s) · ${JSON.stringify(toSeat)} — ${FRAMES}`)
  post('F-TO-MAIN', ['main'], 'frame0002')
  getSwarmAttachments(makeCtx(store, undefined).ctx as never, [])
  const toLead = spoken().filter(row => row.task_id === 'frame0002')
  check('the lead handed a crewmate\'s post: one row under that crewmate\'s id, its description in the summary', toLead.length === 1 && toLead[0]!.summary === 'Crewmate "Lane frame0002" sent a message' && !('status' in toLead[0]!), `${JSON.stringify(toLead)} — ${FRAMES}`)
  setIsInteractive(wasInteractive)
}

seam.swarmStore(false)?.close()
rmSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true, force: true })
rmSync(process.env.MERCURY_DAEMON_DIR!, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${checks - failures}/${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
