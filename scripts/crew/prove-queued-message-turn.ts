#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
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
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
await import('../../src/engine/tasks/tasks.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/messages/messages.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { queueOperatorMessage, takeOperatorMessages } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const { ResumeCrewmateTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
const board = await import('../../src/crew/board/seam.ts')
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
const BOARD_FIX = 'getSwarmAttachments in src/engine/attachments/queuedCommands.ts reads the posts that name the seat through swarmBoundary in src/crew/board/seam.ts'

const onBoard = (id: string): void => {
  bootstrap.regenerateSessionId()
  board.latchSwarmCrewmate(id, `Lane ${id}`)
}
const post = (id: string, text: string): void => {
  const lead = board.swarmPrincipal('main')
  const receipt = lead === null ? undefined : board.swarmStore()?.post(lead, { clientOpId: `proof:${randomUUID()}`, kind: 'ask', text, mentions: [id] })
  if (receipt?.ok !== true) throw new Error(`the lead's post to ${id} did not land (${JSON.stringify(receipt)}); see swarmStore and swarmPrincipal in src/crew/board/seam.ts`)
}
const waiting = (id: string): string => {
  const principal = board.swarmPrincipal(id)
  return principal === null ? '' : board.swarmStore()?.boundary(principal, new Set())?.text ?? ''
}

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
const inOrder = (text: string, words: string[]): boolean => words.every((word, i) => text.indexOf(word) >= 0 && (i === 0 || text.indexOf(word) > text.indexOf(words[i - 1]!)))

section('§1 the recorded sequence: a post that names the seat, made while its turn runs, starts a new turn before the run ends')
{
  const id = 'agent-q1'
  onBoard(id)
  const store = makeStore({ [id]: agentTask(id) })
  const r = await run(store, id, [[textTurn('I have written and verified docs/18.')], [textTurn('docs/18 now conforms to docs/21 §0.')]], index => {
    if (index === 0) post(id, 'The shared Runtime Contract is now written in docs/21 §0. Read it now and make docs/18 conform exactly.')
  })
  check('the run made two model calls: the post became the next turn', r.calls.length === 2, `${r.calls.length} — the queued_message rule in src/engine/loop/turn/noToolReply.ts must hand the posts that name a crewmate to a new turn when a reply ends without tool calls; ${BOARD_FIX}`)
  check('the run ended completed, after the second turn, never between', r.terminal.reason === 'completed', `${JSON.stringify(r.terminal)} — the run must end only after the posted turn is answered; see the queued_message rule in src/engine/loop/turn/noToolReply.ts`)
  const second = textsOf(r.calls[1]?.messages ?? [])
  check('the second call carries the post as its newest row, in a board packet', second.at(-1)?.includes('make docs/18 conform exactly') === true && second.at(-1)?.includes('crew-board-event:') === true, `${JSON.stringify(second.slice(-2))} — the queued_message rule in src/engine/loop/turn/noToolReply.ts must append the board packet as the last row of the next request`)
  check('the second call holds the post once', second.filter(text => text.includes('conform exactly')).length === 1, `${second.filter(text => text.includes('conform exactly')).length} rows — swarmEventIds in src/crew/board/seam.ts must keep a post already in the conversation out of the next packet`)
  check('the first call carried no such row', !textsOf(r.calls[0]?.messages ?? []).some(text => text.includes('conform exactly')), 'the post is made during call 0, so only a later call may carry it; check where the queued_message rule in src/engine/loop/turn/noToolReply.ts reads the board')
  check('the post reached the transcript as a row', r.yields.some(m => textsOf([m]).some(text => text.includes('conform exactly'))), 'the queued_message rule in src/engine/loop/turn/noToolReply.ts must also yield each packet it hands over as a row of the run')
  const assistantTexts = r.yields.filter(m => m.type === 'assistant').map(m => JSON.stringify((m.message as { content: unknown }).content))
  check('both replies stand in the transcript', assistantTexts.some(t => t.includes('verified docs/18')) && assistantTexts.some(t => t.includes('conforms to docs/21')), 'the run must yield the assistant replies of both turns; see the turn loop in src/engine/loop/turn-machine.ts')
}

section("§2 nothing posted, nothing invented: a quiet run ends on its first reply; the lead's own run never takes a crewmate's posts")
{
  const id = 'agent-q2'
  onBoard(id)
  const store = makeStore({ [id]: agentTask(id) })
  const r = await run(store, id, [[textTurn('done')]], () => {})
  check('one call, completed', r.calls.length === 1 && r.terminal.reason === 'completed', `${r.calls.length} ${JSON.stringify(r.terminal)} — with nothing posted the queued_message rule in src/engine/loop/turn/noToolReply.ts must decide nothing and let the reply stand`)
  const lead = await run(store, undefined, [[textTurn('done')]], index => {
    if (index === 0) post(id, 'for the crewmate, not for the lead')
  })
  check("the lead's own run never takes a crewmate's posts: one call, and the post still waits for the crewmate", lead.calls.length === 1 && waiting(id).includes('for the crewmate, not for the lead'), `${lead.calls.length} — a run with no agent id must read no post at the end of a turn; ${BOARD_FIX}`)
}

section('§3 two posts made in one turn ride one new turn, in one packet and in order; a third made during that turn rides a third')
{
  const id = 'agent-q3'
  onBoard(id)
  const store = makeStore({ [id]: agentTask(id) })
  const r = await run(store, id, [[textTurn('first reply')], [textTurn('second reply')], [textTurn('third reply')]], index => {
    if (index === 0) {
      post(id, 'guidance one')
      post(id, 'guidance two')
    }
    if (index === 1) post(id, 'guidance three')
  })
  check('three calls', r.calls.length === 3, `${r.calls.length} — each reply that ends without tool calls and finds posts that name the seat must start another turn (queued_message rule, src/engine/loop/turn/noToolReply.ts)`)
  const second = textsOf(r.calls[1]?.messages ?? [])
  const carrying = second.filter(text => text.includes('guidance one') || text.includes('guidance two'))
  check('the second call carries both earlier posts in one packet, in order, and not the third', carrying.length === 1 && inOrder(carrying[0]!, ['guidance one', 'guidance two']) && !second.some(text => text.includes('guidance three')), `${JSON.stringify(second.slice(-2))} — the board's boundary packet must hold every post made so far, in board order, and none made later; ${BOARD_FIX}`)
  const third = textsOf(r.calls[2]?.messages ?? [])
  check('the third call carries the third, and the first two not again', third.at(-1)?.includes('guidance three') === true && !third.at(-1)!.includes('guidance one') && third.filter(text => text.includes('guidance one')).length === 1, `${JSON.stringify(third.slice(-2))} — a post made during the second turn must ride a third, and swarmEventIds in src/crew/board/seam.ts must keep the two already handed over out of it`)
  check('completed', r.terminal.reason === 'completed', `${JSON.stringify(r.terminal)} — the run must end completed once every post that names the seat has ridden a turn (queued_message rule, src/engine/loop/turn/noToolReply.ts)`)
}

section("§4 the operator lane drains by count; the turn machine hands a crewmate's posts over at the natural end of a turn, in one packet")
{
  const store = makeStore({ a1: agentTask('a1') })
  queueOperatorMessage('a1', 'operator one', store.set)
  queueOperatorMessage('a1', 'operator two', store.set)
  const taken = takeOperatorMessages('a1', store.get, store.set, 1)
  const left = ((store.state.tasks as Record<string, { operatorMessages?: string[] }>).a1?.operatorMessages ?? [])
  check('the operator lane drains by count: the first is taken, the second waits', JSON.stringify(taken) === JSON.stringify(['operator one']) && JSON.stringify(left) === JSON.stringify(['operator two']), `${JSON.stringify([taken, left])} — takeOperatorMessages in src/engine/tasks/local-agent/crewmateTask.tsx must take only the first limit messages and leave the rest`)
  const t = await import('../core-runtime/turnScenarios.ts')
  const { NO_TOOL_RULES, readReply } = await import('../../src/engine/loop/turn/noToolReply.ts')
  const queuedRule = NO_TOOL_RULES.find(entry => entry.name === 'queued_message')!
  const atTheNaturalEnd = async (plan: Parameters<typeof t.plantReply>[0]) => {
    const planted = await t.plantReply(plan)
    const out = await t.drain(queuedRule.decide(planted.run as never, planted.iter as never, readReply(planted.iter as never)))
    planted.close()
    return out
  }
  const crew = await atTheNaturalEnd({ agentId: t.fixtures.agent(), querySource: 'agent:custom', appState: t.fixtures.crewTask(['read the contract', 'and conform to it']), script: [t.fixtures.yields(t.fixtures.says('the note is written.'))] })
  const lead = await atTheNaturalEnd({ appState: t.fixtures.crewTask(['read the contract', 'and conform to it']), script: [t.fixtures.yields(t.fixtures.says('the note is written.'))] })
  const handed = (crew.decision as { next?: { transition?: unknown; messages?: unknown[] } } | undefined)?.next
  check(
    "the turn machine reads a crewmate's posts at the natural end of a turn and continues with reason queued_message, both posts in one packet",
    t.reasonOf(crew.decision) === 'hand_over queued_message' && JSON.stringify(handed?.transition) === JSON.stringify({ reason: 'queued_message', count: 1 }) && crew.events.filter(event => event.kind === 'attachment').length === 1 && inOrder(textsOf(handed?.messages ?? []).at(-1) ?? '', ['read the contract', 'and conform to it']) && t.reasonOf(lead.decision) === 'nothing',
    `a crewmate with two posts that name it: ${t.reasonOf(crew.decision)} ${JSON.stringify(handed?.transition)}, ${crew.events.length} row(s); the lead's run over the same posts: ${t.reasonOf(lead.decision)}, ${lead.events.length} row(s) — the queued_message rule of src/engine/loop/turn/noToolReply.ts hands over one packet for the crewmate's own posts, and nothing for the lead; ${BOARD_FIX}`,
  )
}

section('§5 ResumeCrewmate on a running crewmate posts the message to it on the crew board, even with a model or effort named, and says so')
{
  const id = 'addbsftfg'
  onBoard(id)
  const store = makeStore({ [id]: agentTask(id) })
  ;(store.state.crewmateNameRegistry as Map<string, string>).set('opus-consistency-c2', id)
  const rig = makeCtx(store, undefined)
  const parent = createAssistantMessage({ content: 'resuming' })
  const RUNNING_FIX = 'the running branch of call in src/tools/resume-crewmate/ResumeCrewmateTool.ts'
  const first = await ResumeCrewmateTool.call({ to: 'opus-consistency-c2', effort: 'medium', message: 'Director rulings on your four decision items.' } as never, rig.ctx as never, allowAll as never, parent as never)
  const firstData = (first as { data: { success: boolean; message: string } }).data
  check('the call succeeds: the message is posted, nothing is refused', firstData.success === true, `${JSON.stringify(firstData)} — a running crewmate must take the message with model or effort named; see ${RUNNING_FIX}`)
  check('the answer says the message was posted on the crew board and when it is read', firstData.message.includes('your message was posted to it on the crew board') && firstData.message.includes('next tool boundary'), `${firstData.message} — the success text of ${RUNNING_FIX} must say where the message went and when it is read`)
  check('the answer says the effort was not applied and where it would be', firstData.message.includes('effort medium was not applied') && firstData.message.includes('once it has finished'), `${firstData.message} — the kept-overrides sentence in src/tools/resume-crewmate/ResumeCrewmateTool.ts must name each override as not applied and say to name it again once the crewmate has finished`)
  check('the old refusal is gone', !firstData.message.includes('nothing was queued'), `a running crewmate must not get the refusal text; see ${RUNNING_FIX}`)
  check('the board holds the message as a post that names the crewmate', waiting(id).includes('Director rulings on your four decision items.'), `${JSON.stringify(waiting(id).slice(0, 300))} — ${RUNNING_FIX} must post the message through swarmAsk in src/crew/board/seam.ts, naming the crewmate`)
  const second = await ResumeCrewmateTool.call({ to: id, message: 'And one more.' } as never, rig.ctx as never, allowAll as never, parent as never)
  const secondData = (second as { data: { success: boolean; message: string } }).data
  check('a second message is posted too, and names no override when none was given', secondData.success === true && secondData.message.includes('your message was posted to it on the crew board') && !secondData.message.includes('not applied'), `${secondData.message} — see ${RUNNING_FIX}`)
  check('both wait on the board in order', inOrder(waiting(id), ['Director rulings on your four decision items.', 'And one more.']), `${JSON.stringify(waiting(id).slice(0, 400))} — the board's boundary packet must hold both posts in the order they were made; see swarmAsk in src/crew/board/seam.ts`)
  const both = await ResumeCrewmateTool.call({ to: id, model: 'claude-opus-4-8', effort: 'max', message: 'Third.' } as never, rig.ctx as never, allowAll as never, parent as never)
  const bothData = (both as { data: { success: boolean; message: string } }).data
  check('model and effort together are both named as kept for a finished resume', bothData.success === true && bothData.message.includes('model claude-opus-4-8 and effort max were not applied'), `${bothData.message} — the kept-overrides sentence in src/tools/resume-crewmate/ResumeCrewmateTool.ts must name both overrides`)
}

rmSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true, force: true })
rmSync(process.env.MERCURY_DAEMON_DIR!, { recursive: true, force: true })
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${checks - failures}/${checks} checks`)
process.exit(failures === 0 ? 0 : 1)
