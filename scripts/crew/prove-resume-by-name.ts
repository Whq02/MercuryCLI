#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.NODE_ENV = 'test'
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const homeRoot = process.env.MERCURY_CONFIG_DIR ?? join(tmpdir(), 'mw')
mkdirSync(homeRoot, { recursive: true })
const home = mkdtempSync(join(homeRoot, 'resume-by-name-'))
process.env.MERCURY_CONFIG_DIR = home
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1'

let failures = 0
let checks = 0
const check = (label: string, cond: boolean, detail = '', hint = ''): void => {
  checks++
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 400)}` : ''}${!cond && hint ? ` | change: ${hint}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
const guard = setTimeout(() => {
  console.log('\nTIMEOUT — the resume-by-name proof exceeded 120s')
  process.exit(1)
}, 120_000)
guard.unref?.()

const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
await import('../../src/engine/tasks/tasks.ts')
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { generateTaskId } = await import('../../src/engine/tasks/taskBase.ts')
const { registerAsyncCrewmate, completeCrewmateTask, enqueueCrewmateNotification, killAsyncCrewmate, registerCrewmateName } = await import('../../src/engine/tasks/local-agent/crewmateTask.js')
const { applyTaskOffsetsAndEvictions } = await import('../../src/engine/task-framework/taskRegistry.ts')
const seam = await import('../../src/crew/board/seam.ts')
const { CrewmateTool } = await import('../../src/tools/crewmate/CrewmateTool.tsx')
const { getPrompt } = await import('../../src/tools/resume-crewmate/prompt.ts')
const { ResumeCrewmateTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
const lr = (await import('../../src/engine/tasks/local-agent/launchReceipts.ts')) as Record<string, unknown> & { BACKGROUND_LAUNCH_LINE: string }
const queue = await import('../../src/screen/composer/input-core/command-queue.ts')
const { getCrewmateTranscriptPath, getCrewmateMetadataPath, readCrewmateMetadata } = await import('../../src/sessions/transcripts/paths.ts')
const { asAgentId, toAgentId } = await import('../../src/sessions/transcripts/ids.ts')
const { entryToRecord } = await import('../../src/sessions/fabric/entryCodec.ts')
const { ordinalOf } = await import('../../src/sessions/fabric/ordinal.ts')
const { getSessionId } = await import('../../src/boot/process-state/processState.ts')
const { MERCURY_CREW_AGENT } = await import('../../src/tools/crewmate/built-in/mercuryCrewAgent.ts')
const { createFileStateCacheWithSizeLimit, READ_FILE_STATE_CACHE_SIZE } = await import('../../src/platform/files/fileStateCache.ts')
const { buildPostFoldMessages, createAsyncAgentAttachmentsIfNeeded } = await import('../../src/engine/compaction/foldConversation.ts')
const { getFoldUserSummaryMessage } = await import('../../src/engine/compaction/summariserPrompt.ts')
const { createFoldBoundaryMessage } = await import('../../src/engine/message-shapes/systemMessages.ts')
const { createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
type Message = import('../../src/engine/message-shapes/message.ts').Message
type AppState = import('../../src/screen/app-state/AppStateStore.ts').AppState
type NamedReceipt = { toolUseId: string; agentId: string; name: string; description: string; launchedAt: number }
type Reader = (messages: readonly Message[]) => NamedReceipt[]
type ByName = (messages: readonly Message[], name: string) => NamedReceipt[]
type Sidecar = { agentType?: string; description?: string; model?: string; name?: string; launchedAt?: number } | null

const FAKE_DEF = { agentType: 'mercury-crew', source: 'built-in', whenToUse: '', systemPrompt: '' } as never
type SendAnswer = { data: { success: boolean; message: string } }
type Store = { get: () => AppState; set: (u: (prev: AppState) => AppState) => void }
function makeStore(): Store {
  let st: AppState = getDefaultAppState()
  return { get: () => st, set: u => { st = u(st) } }
}
function makeCtx(store: Store, messages: Message[]): never {
  return {
    getAppState: () => store.get(),
    setAppState: store.set,
    setAppStateForTasks: store.set,
    options: { tools: [] },
    abortController: new AbortController(),
    messages,
  } as never
}
const TODAY = (to: string): string => `Cannot resume "${to}": no crewmate by that name or id exists in this session. Address a crewmate by the id its launch receipt names or by the name the launch gave it.`

let n = 0
const stamp = (): string => new Date(1_700_000_000_000 + ++n * 1000).toISOString()
const launchRow = (toolUseId: string, name: string | undefined, description: string): Message =>
  ({
    type: 'assistant',
    uuid: `a-${++n}`,
    timestamp: stamp(),
    requestId: undefined,
    message: {
      id: `msg_${toolUseId}`,
      model: 'claude-fable-5-1',
      role: 'assistant',
      content: [{ type: 'tool_use', id: toolUseId, name: 'Crewmate', input: { description, prompt: `work as ${description}`, crewmate_type: 'mercury-crew', run_in_background: true, ...(name !== undefined ? { name } : {}) } }],
      usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      stop_reason: 'tool_use',
    },
  }) as unknown as Message
const mintReceipt = (CrewmateTool as unknown as { mapToolResultToToolResultBlockParam: (o: unknown, id: string) => unknown }).mapToolResultToToolResultBlockParam
const receiptRow = (toolUseId: string, agentId: string, name: string | undefined, description: string): Message => {
  const block = mintReceipt({ isAsync: true, status: 'async_launched', agentId, description, prompt: `work as ${description}`, outputFile: join(home, `${agentId}.output`), canReadOutputFile: false, ...(name !== undefined ? { agentName: name } : {}) }, toolUseId)
  return { type: 'user', uuid: `u-${++n}`, timestamp: stamp(), message: { role: 'user', content: [block] } } as unknown as Message
}
const resultRow = (toolUseId: string, text: string): Message =>
  ({ type: 'user', uuid: `u-${++n}`, timestamp: stamp(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text }] }] } }) as unknown as Message
const textOf = (row: Message | undefined): string => {
  const content = (row as unknown as { message?: { content?: unknown } } | undefined)?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap(block => (block?.type === 'tool_result' && Array.isArray(block.content) ? block.content : [block]))
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text as string)
    .join('\n')
}

let ordinal = 0
const seedTranscript = (agentId: string, opening: string, reply: string): void => {
  const sessionId = String(getSessionId())
  const at = new Date(1_700_000_100_000).toISOString()
  const entry = (uuid: string, parentUuid: string | null, role: 'user' | 'assistant', text: string) => ({
    type: role, uuid, parentUuid, isSidechain: true, agentId, sessionId, timestamp: at,
    message: role === 'user' ? { role, content: text } : { id: `msg_${uuid.slice(-4)}`, role, model: 'fixture', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } },
  })
  const encode = (e: unknown): string => JSON.stringify(entryToRecord(e as never, { sessionId, nextOrdinal: () => ordinalOf(++ordinal), observedAt: at, source: { channel: 'interactive' } } as never))
  const first = `00000000-0000-4000-8000-0000000${String(++ordinal).padStart(5, '0')}`
  const second = `00000000-0000-4000-8000-0000000${String(++ordinal).padStart(5, '0')}`
  const path = getCrewmateTranscriptPath(asAgentId(agentId))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, [entry(first, null, 'user', opening), entry(second, first, 'assistant', reply)].map(encode).join('\n') + '\n')
}
const launchNamed = (store: Store, transcript: Message[], name: string, description: string): string => {
  const id = generateTaskId('local_agent')
  const toolUseId = `toolu_${id}`
  registerAsyncCrewmate({ agentId: id, description, prompt: `work as ${description}`, selectedAgent: FAKE_DEF, setAppState: store.set as never })
  registerCrewmateName(name, id, store.set as never)
  transcript.push(launchRow(toolUseId, name, description), receiptRow(toolUseId, id, name, description))
  seedTranscript(id, `work as ${description}`, `${description}: done`)
  return id
}
const finishAndEvict = (store: Store, id: string, description: string): void => {
  completeCrewmateTask({ agentId: id }, store.set as never)
  enqueueCrewmateNotification({ taskId: id, description, status: 'completed', setAppState: store.set as never })
  store.set(prev => ({ ...prev, tasks: { ...prev.tasks, [id]: { ...prev.tasks[id], evictAfter: 0 } as never } }))
  applyTaskOffsetsAndEvictions(store.set as never, {}, [id])
  queue.resetCommandQueue()
}
const send = (ctx: never, to: string, message: unknown, requestId: string): Promise<SendAnswer> =>
  ResumeCrewmateTool.call({ to, message } as never, ctx, undefined as never, { requestId } as never) as Promise<SendAnswer>
const settleResumed = (store: Store, id: string): void => {
  killAsyncCrewmate(id, store.set as never)
  store.set(prev => {
    const tasks = { ...prev.tasks }
    delete tasks[id]
    return { ...prev, tasks }
  })
  queue.resetCommandQueue()
}
const rowOf = (store: Store, id: string): { status?: string; prompt?: string } | undefined => store.get().tasks[id] as { status?: string; prompt?: string } | undefined
const settle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const makeLaunchCtx = (store: Store, messages: Message[], toolUseId: string): never =>
  ({
    ...(makeCtx(store, messages) as object),
    options: { tools: [], commands: [], mcpClients: [], mcpResources: {}, engineModel: 'claude-fable-5-1', maxThinkingTokens: 0, isNonInteractiveSession: true, agentDefinitions: { activeAgents: [MERCURY_CREW_AGENT] }, debug: false, verbose: false },
    readFileState: createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE),
    toolUseId,
    setResponseLength: () => {},
  }) as never
const launchReal = async (store: Store, transcript: Message[], name: string, description: string): Promise<{ id: string; receipt: string }> => {
  const toolUseId = `toolu_real_${++n}`
  const parent = { type: 'assistant', requestId: `req_real_${n}`, message: { id: `msg_real_${n}`, content: [] } } as never
  const answer = (await CrewmateTool.call(
    { description, prompt: `work as ${description}`, crewmate_type: 'mercury-crew', run_in_background: true, name } as never,
    makeLaunchCtx(store, transcript, toolUseId),
    (async () => ({ behavior: 'allow', updatedInput: {} })) as never,
    parent,
  )) as { data: { agentId: string } }
  const id = answer.data.agentId
  killAsyncCrewmate(id, store.set as never)
  const block = mintReceipt(answer.data, toolUseId)
  transcript.push(launchRow(toolUseId, name, description), { type: 'user', uuid: `u-${++n}`, timestamp: stamp(), message: { role: 'user', content: [block] } } as unknown as Message)
  seedTranscript(id, `work as ${description}`, `${description}: done`)
  return { id, receipt: textOf(transcript[transcript.length - 1]) }
}
const sidecarOf = async (id: string, until: (meta: Sidecar) => boolean = meta => meta !== null): Promise<Sidecar> => {
  let meta = (await readCrewmateMetadata(asAgentId(id))) as Sidecar
  for (let i = 0; i < 100 && !until(meta); i++) {
    await settle(50)
    meta = (await readCrewmateMetadata(asAgentId(id))) as Sidecar
  }
  return meta
}
const evictKilled = async (store: Store, id: string, description: string): Promise<void> => {
  enqueueCrewmateNotification({ taskId: id, description, status: 'killed', setAppState: store.set as never })
  store.set(prev => ({ ...prev, tasks: { ...prev.tasks, [id]: { ...prev.tasks[id], evictAfter: 0 } as never } }))
  applyTaskOffsetsAndEvictions(store.set as never, {}, [id])
  await settle(150)
  store.set(prev => {
    const tasks = { ...prev.tasks }
    delete tasks[id]
    return { ...prev, tasks }
  })
  queue.resetCommandQueue()
}
const foldOf = async (store: Store, messages: Message[], summary: string): Promise<Message[]> => {
  const last = messages[messages.length - 1] as unknown as { uuid: string }
  const boundary = createFoldBoundaryMessage('auto', 120_000, last.uuid as never)
  const summaryRow = createUserMessage({ content: getFoldUserSummaryMessage(summary, false, join(home, 'session.jsonl'), false), isCompactSummary: true, isVisibleInTranscriptOnly: true })
  const attachments = await createAsyncAgentAttachmentsIfNeeded(makeCtx(store, messages))
  return buildPostFoldMessages({ boundaryMarker: boundary, summaryMessages: [summaryRow], attachments, hookResults: [], preFoldTokenCount: 120_000, postFoldTokenCount: 0 })
}

console.log('============================================================')
console.log(' resume by name — a finished agent answers to its name as it answers to its id')
console.log('============================================================')

section('§1 THE FIXTURE — a named background launch: the registry holds the name while it runs; the sweep evicts the settled row AND prunes the name; the transcript stays on disk')
const store = makeStore()
const transcript: Message[] = []
const ctx = makeCtx(store, transcript)
const harbour = launchNamed(store, transcript, 'harbour-count', 'count the harbour')
check('the launch name is not an agent id, so only a name road can reach it', toAgentId('harbour-count') === null)
check('the registry routes the name to the launch while it runs', store.get().crewmateNameRegistry.get('harbour-count') === harbour)
const receiptWords = textOf(transcript[1])
check('the launch receipt the Crewmate tool minted promises both addresses: the id and the name', receiptWords.startsWith(lr.BACKGROUND_LAUNCH_LINE) && receiptWords.includes(`agentId: ${harbour}`) && receiptWords.includes('or to its name "harbour-count"'), receiptWords.slice(0, 300), 'the launch receipt line in src/tools/crewmate/call/resultBlock.ts must carry the agentId and the or to its name clause when the launch had a name')
finishAndEvict(store, harbour, 'count the harbour')
check('once the settled row is evicted the registry no longer holds the name (the mechanism behind the defect)', store.get().tasks[harbour] === undefined && !store.get().crewmateNameRegistry.has('harbour-count'), JSON.stringify([...store.get().crewmateNameRegistry.entries()]), 'applyTaskOffsetsAndEvictions in src/engine/task-framework/taskRegistry.ts must prune the name from crewmateNameRegistry when it evicts a settled agent row')
check('…while its transcript stays on disk, the record the id road resumes from', existsSync(getCrewmateTranscriptPath(asAgentId(harbour))), '', 'the eviction sweep must leave the agent transcript file on disk (getAgentTranscriptPath in src/sessions/transcripts/paths.ts)')

section('§2 THE ID ROAD (control) — a message to the finished agent\'s id resumes it from its transcript')
const byId = await send(ctx, harbour, 'a word for the harbour', 'req_id')
console.log(`  the answer: ${JSON.stringify(byId.data)}`)
check('the id road resumes the finished agent in the background', byId.data.success === true && /resumed in the background with your message/.test(byId.data.message), byId.data.message, 'ResumeAgentTool.call in src/tools/resume-crewmate/ResumeCrewmateTool.ts must resume a finished agent addressed by its id')
const rowById = rowOf(store, harbour)
check('…a fresh running row stands under the same id, its prompt the notice carrying the message', rowById?.status === 'running' && (rowById.prompt ?? '').includes('a word for the harbour'), JSON.stringify({ status: rowById?.status }), 'the resume in src/tools/resume-crewmate/ResumeCrewmateTool.ts must register a running row under the same id with the message in its prompt')
settleResumed(store, harbour)

section('§3 THE PIN — the same message to the finished agent\'s NAME takes the resume road (RED on the base: the "spawn a crew first" refusal)')
const byName = await send(ctx, 'harbour-count', 'a second word for the harbour', 'req_name')
console.log(`  the answer: ${JSON.stringify(byName.data)}`)
check('the name road resumes the finished agent exactly as the id road did', byName.data.success === true && /resumed in the background with your message/.test(byName.data.message), byName.data.message, 'the name address must resolve a finished agent: look at the name lookup in src/tools/resume-crewmate/crewAddress.ts and the receipts reader in src/engine/tasks/local-agent/launchReceipts.ts')
check('the words never say "spawn a crew" for a name a finished agent carried', !/spawn a crew/i.test(byName.data.message), byName.data.message, 'a finished agent name must resolve through src/tools/resume-crewmate/crewAddress.ts instead of falling to the refusal')
check('the answer names the id the name resolved to', byName.data.message.includes(harbour), byName.data.message, 'the resume answer in src/tools/resume-crewmate/ResumeCrewmateTool.ts must print the resolved agent id')
const rowByName = rowOf(store, harbour)
check('…the same outcome as the id road: a running row under the same id, its prompt the notice carrying the message', rowByName?.status === 'running' && (rowByName.prompt ?? '').includes('a second word for the harbour'), JSON.stringify({ status: rowByName?.status }), 'the name road in src/tools/resume-crewmate/ResumeCrewmateTool.ts must end in the same resume as the id road')
settleResumed(store, harbour)

section('§4 A NAME NOBODY CARRIED, with agents in the session — the refusal names what it found and never says "spawn a crew" (RED on the base)')
const lantern = launchNamed(store, transcript, 'lantern-index', 'index the lanterns')
const nobody = await send(ctx, 'nobody-here', 'anyone there', 'req_nobody')
console.log(`  the answer: ${JSON.stringify(nobody.data)}`)
check('the resume is refused', nobody.data.success === false, JSON.stringify(nobody.data), 'ResumeCrewmateTool.call in src/tools/resume-crewmate/ResumeCrewmateTool.ts must refuse an unknown name; the words come from unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts')
check('the refusal says no agent by that name is in this session', /no crewmate named nobody-here in this session/.test(nobody.data.message), nobody.data.message, 'unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts must say no crewmate named the name is in this session')
check('…names the finished agent by name', /finished crewmates are: [^;—]*harbour-count/.test(nobody.data.message), nobody.data.message, 'knownLaunchedAgents and unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts must list a finished launch by name')
check('…names the running agent by name', /running crewmates are: [^;—]*lantern-index/.test(nobody.data.message), nobody.data.message, 'knownLaunchedAgents and unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts must list a running launch by name')
check('…and points at an id or one of those names, never at a crew', /send to an id or one of those names/.test(nobody.data.message) && !/spawn a crew/i.test(nobody.data.message), nobody.data.message, 'the closing words of unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts must say send to an id or one of those names')
seam.latchSwarmCrewmate(lantern, 'lantern-index')
const live = await send(ctx, 'lantern-index', 'keep going', 'req_live')
check('the running launch is still reached by its name: the message is posted to it on the crew board', live.data.success === true && live.data.message.startsWith('Crewmate lantern-index (id ') && live.data.message.includes('posted to it on the crew board') && seam.swarmStore()!.view().events.some(event => event.text === 'keep going' && event.mentions.includes(lantern)), live.data.message, 'the running branch of ResumeCrewmateTool in src/tools/resume-crewmate/ResumeCrewmateTool.ts must post to a running agent reached by its registry name')

section('§5 NOTHING LAUNCHED — the refusal names the two addresses, verbatim')
{
  const bare = makeStore()
  const nothing = await send(makeCtx(bare, []), 'nobody-here', 'anyone there', 'req_nothing')
  check('a session that never launched a named agent refuses naming the id and the name roads, verbatim', nothing.data.success === false && nothing.data.message === TODAY('nobody-here'), nothing.data.message, 'the known.length === 0 branch of unknownCrewmateRefusal in src/tools/resume-crewmate/crewAddress.ts must keep the words the TODAY constant of this file holds')
}

section('§6 TWO FINISHED LAUNCHES WITH ONE NAME — the newest is resumed, and the answer says so (RED on the base)')
{
  const twin = makeStore()
  const twinTranscript: Message[] = []
  const twinCtx = makeCtx(twin, twinTranscript)
  const older = launchNamed(twin, twinTranscript, 'scout', 'scout the harbour')
  finishAndEvict(twin, older, 'scout the harbour')
  const newer = launchNamed(twin, twinTranscript, 'scout', 'scout the harbour again')
  finishAndEvict(twin, newer, 'scout the harbour again')
  check('both launches carried the name and both are evicted; the registry holds neither', older !== newer && !twin.get().crewmateNameRegistry.has('scout') && twin.get().tasks[older] === undefined && twin.get().tasks[newer] === undefined, '', 'applyTaskOffsetsAndEvictions in src/engine/task-framework/taskRegistry.ts must prune both launch rows and the registry name')
  const toScout = await send(twinCtx, 'scout', 'which of you', 'req_scout')
  console.log(`  the answer: ${JSON.stringify(toScout.data)}`)
  check('the newest launch is the one resumed', toScout.data.success === true && rowOf(twin, newer)?.status === 'running' && twin.get().tasks[older] === undefined, toScout.data.message, 'the name lookup in src/tools/resume-crewmate/crewAddress.ts must resolve to the newest launch (last of launchesNamed in src/engine/tasks/local-agent/launchReceipts.ts)')
  check('…and the answer says the name was carried by two launches and the newest was taken, naming its id', /newest of 2 launches/.test(toScout.data.message) && toScout.data.message.includes(newer), toScout.data.message, 'the who text in src/tools/resume-crewmate/crewAddress.ts must say the newest of N launches that carried the name and name its id')
  settleResumed(twin, newer)
  const cased = await send(twinCtx, 'SCOUT', 'which of you, loudly', 'req_scout_cased')
  check('a differently-cased spelling reaches the same launch when no exact name matches (the roster\'s own rule)', cased.data.success === true && rowOf(twin, newer)?.status === 'running', cased.data.message, 'the name lookup in src/tools/resume-crewmate/crewAddress.ts must fall back to a case-insensitive match when no exact name matches')
  settleResumed(twin, newer)
}

section('§7 THE MESSAGE IS ONE STRING — the schema admits no structured message')
{
  const structured = ResumeCrewmateTool.inputSchema.safeParse({ to: 'harbour-count', message: { type: 'question', content: 'still there?' } })
  check('a structured message fails the input schema — the message is a string', structured.success === false, '', 'the inputSchema in src/tools/resume-crewmate/ResumeCrewmateTool.ts must declare message as a plain string')
  const plain = ResumeCrewmateTool.inputSchema.safeParse({ to: 'harbour-count', message: 'still there?' })
  check('a plain string passes it', plain.success === true, '', 'the inputSchema in src/tools/resume-crewmate/ResumeCrewmateTool.ts must accept a string message')
}

section('§9 THE READER — the launch receipts by name, read-only, in transcript order')
{
  const reader = lr.namedLaunchReceipts as Reader | undefined
  const byName = lr.launchesNamed as ByName | undefined
  check('the launch-receipt module exports the read helpers (RED on the base)', typeof reader === 'function' && typeof byName === 'function', '', 'src/engine/tasks/local-agent/launchReceipts.ts must export namedLaunchReceipts and launchesNamed')
  if (typeof reader === 'function' && typeof byName === 'function') {
    const rows: Message[] = [
      launchRow('toolu_named', 'harbour-count', 'count the harbour'),
      receiptRow('toolu_named', 'a0harbour1', 'harbour-count', 'count the harbour'),
      launchRow('toolu_unnamed', undefined, 'no name given'),
      receiptRow('toolu_unnamed', 'a0noname01', undefined, 'no name given'),
      launchRow('toolu_crewmate', 'harbour-count', 'a crewmate spawn'),
      resultRow('toolu_crewmate', 'Crewmate spawned. Agent id: seat-9, name: harbour-count, crew: crew. The agent is running and will receive instructions through its mailbox.'),
      launchRow('toolu_fg', 'quiet-walk', 'a foreground walk'),
      resultRow('toolu_fg', 'the walk is done: three lanterns\nagentId: a0quietwalk (internal — do not mention it to the user). To continue this agent, use SendMessage addressed to that id.\nusage: 1 tool use'),
      launchRow('toolu_again', 'harbour-count', 'count the harbour again'),
      receiptRow('toolu_again', 'a0harbour2', 'harbour-count', 'count the harbour again'),
    ]
    const found = reader(rows)
    check('every launch that carried a name and whose result names an agent id is listed, in transcript order', found.map(r => `${r.name}=${r.agentId}`).join(' ') === 'harbour-count=a0harbour1 quiet-walk=a0quietwalk harbour-count=a0harbour2', JSON.stringify(found), 'namedLaunchReceipts in src/engine/tasks/local-agent/launchReceipts.ts must list every named launch whose result names an agent id, in transcript order')
    check('a launch without a name is not listed', !found.some(r => r.agentId === 'a0noname01'), '', 'namedLaunchReceipts in src/engine/tasks/local-agent/launchReceipts.ts must skip a launch with no name')
    check('a crewmate spawn (its receipt names no continuation id) is not listed — the crew road keeps it', !found.some(r => r.agentId === 'seat-9'), '', 'namedLaunchReceipts in src/engine/tasks/local-agent/launchReceipts.ts must skip a result that names no continuation id')
    check('a foreground completion pairs through the same continuation words', found.some(r => r.agentId === 'a0quietwalk' && r.name === 'quiet-walk' && r.description === 'a foreground walk'), JSON.stringify(found), 'namedLaunchReceipts in src/engine/tasks/local-agent/launchReceipts.ts must pair a foreground completion through the continuation words')
    check('the lookup by name returns the launches that carried it, oldest first, the newest last', byName(rows, 'harbour-count').map(r => r.agentId).join(' ') === 'a0harbour1 a0harbour2' && byName(rows, 'nobody').length === 0, '', 'launchesNamed in src/engine/tasks/local-agent/launchReceipts.ts must return the matching launches oldest first')
    check('the lookup matches the exact spelling first and falls back to a case-insensitive match', byName(rows, 'HARBOUR-COUNT').map(r => r.agentId).join(' ') === 'a0harbour1 a0harbour2', '', 'launchesNamed in src/engine/tasks/local-agent/launchReceipts.ts must match the exact spelling first and then case-insensitively')
  }
}

section('§10 THE WORDS — the prompt tells the model a finished agent\'s name still reaches it (RED on the base)')
{
  const prompt = getPrompt()
  const toField = (ResumeCrewmateTool.inputSchema as { shape: { to: { description?: string } } }).shape.to.description ?? ''
  check('the to field keeps the two-address sentence the receipts proof pins', toField.includes('the id its launch receipt names or the name its launch gave it'), toField, 'the to field description in src/tools/resume-crewmate/ResumeCrewmateTool.ts must keep the two-address sentence')
  check('…and says the name reaches the agent after it has finished, the newest launch when two carried it; the prompt says what a resumed turn is', /running or finished/.test(toField) && /newest/.test(toField) && prompt.includes('resumed from its transcript'), toField, 'the to field in src/tools/resume-crewmate/ResumeCrewmateTool.ts must say running or finished and newest, and getPrompt in src/tools/resume-crewmate/prompt.ts must say resumed from its transcript')
}


section('§12 THE RECORD — a REAL named launch through the Crewmate tool writes the name and its launch clock into the sidecar beside the transcript (RED on the base: the sidecar carries no name)')
const durable = makeStore()
const durableTranscript: Message[] = []
const before = Date.now()
const beacon = await launchReal(durable, durableTranscript, 'harbour-count', 'count the harbour')
check('the launch is a sub-agent launch whose receipt promises the name (the Crewmate tool\'s own words)', beacon.receipt.startsWith(lr.BACKGROUND_LAUNCH_LINE) && beacon.receipt.includes(`agentId: ${beacon.id}`) && beacon.receipt.includes('or to its name "harbour-count"'), beacon.receipt.slice(0, 300))
check('…and the registry routes the name while the row lives', durable.get().crewmateNameRegistry.get('harbour-count') === beacon.id)
const launched = await sidecarOf(beacon.id)
console.log(`  the sidecar: ${JSON.stringify(launched)}`)
check('the launch writes its sidecar beside the transcript (the run loop\'s own write, before its first model call)', launched !== null && existsSync(getCrewmateMetadataPath(asAgentId(beacon.id))), JSON.stringify(launched))
check('the sidecar carries the launch name (RED on the base)', launched?.name === 'harbour-count', JSON.stringify(launched))
check('…and the launch clock, the Crewmate tool\'s own start time (RED on the base)', typeof launched?.launchedAt === 'number' && launched.launchedAt >= before && launched.launchedAt <= Date.now(), JSON.stringify(launched))
check('…beside the launch facts it always carried: the kind, the description, the dispatched model', launched?.agentType === 'mercury-crew' && launched?.description === 'count the harbour' && typeof launched?.model === 'string', JSON.stringify(launched))
const launchClock = launched?.launchedAt
const launchWrite = existsSync(getCrewmateMetadataPath(asAgentId(beacon.id))) ? statSync(getCrewmateMetadataPath(asAgentId(beacon.id))).mtimeMs : 0
await evictKilled(durable, beacon.id, 'count the harbour')
check('the settled row is evicted and the registry drops the name (the mechanism, as §1)', durable.get().tasks[beacon.id] === undefined && !durable.get().crewmateNameRegistry.has('harbour-count'))

section('§13 THE FOLD — the messages a compaction leaves, minted with the compaction\'s own builders: the receipts are gone, the roster attachment carries no evicted row, the registry holds no name — and the name still resolves, from the sidecar (RED on the base: today\'s "spawn a crew" words)')
const folded = await foldOf(durable, durableTranscript, '<summary>\nA background agent named harbour-count was launched to count the harbour and completed.\n</summary>')
const foldCtx = makeCtx(durable, folded)
check('the post-fold messages open with the compact boundary and the compact summary, in the compaction\'s one fixed order', (folded[0] as unknown as { subtype?: string })?.subtype === 'compact_boundary' && (folded[1] as unknown as { isCompactSummary?: boolean })?.isCompactSummary === true, JSON.stringify(folded.map(m => (m as unknown as { type: string; subtype?: string }).subtype ?? m.type)))
const summaryText = (folded[1] as unknown as { message?: { content?: unknown } })?.message?.content
check('the summary names the agent only in prose', typeof summaryText === 'string' && summaryText.includes('harbour-count'), JSON.stringify(summaryText).slice(0, 200))
check('no launch receipt survives the fold: the receipts reader finds nothing', (lr.namedLaunchReceipts as Reader)(folded).length === 0)
const rosters = folded.filter(m => m.type === 'attachment' && (m as unknown as { attachment?: { type?: string } }).attachment?.type === 'agent_roster')
check('the fold\'s roster attachment re-tells live rows only: an evicted finished agent has no row in it', rosters.every(row => !JSON.stringify(row).includes(beacon.id)), JSON.stringify(rosters).slice(0, 300))
check('the registry holds no name either', !durable.get().crewmateNameRegistry.has('harbour-count'))
const afterFold = await send(foldCtx, 'harbour-count', 'a word after the fold', 'req_fold')
console.log(`  the answer: ${JSON.stringify(afterFold.data)}`)
check('THE PIN: the name resolves after the fold and the finished agent is resumed (RED on the base)', afterFold.data.success === true && /resumed in the background with your message/.test(afterFold.data.message), afterFold.data.message)
check('the words never say "spawn a crew" for a name the session\'s own launch carried', !/spawn a crew/i.test(afterFold.data.message), afterFold.data.message)
check('the answer names the id the sidecar resolved the name to', afterFold.data.message.includes(beacon.id), afterFold.data.message)
const rowAfterFold = rowOf(durable, beacon.id)
check('…and a running row stands under the same id, its prompt the notice carrying the message', rowAfterFold?.status === 'running' && (rowAfterFold.prompt ?? '').includes('a word after the fold'), JSON.stringify({ status: rowAfterFold?.status }))
settleResumed(durable, beacon.id)

section('§14 THE REWRITE — the resume re-persists the sidecar and the run loop writes it again: both keep the name and the launch clock, so a later message to the name still resolves')
const rewritten = await sidecarOf(beacon.id, meta => meta !== null && statSync(getCrewmateMetadataPath(asAgentId(beacon.id))).mtimeMs > launchWrite)
await settle(300)
const kept = (await readCrewmateMetadata(asAgentId(beacon.id))) as Sidecar
console.log(`  the sidecar after the resume: ${JSON.stringify(kept)}`)
check('the resume rewrote the sidecar (its clock moved past the launch write)', rewritten !== null && statSync(getCrewmateMetadataPath(asAgentId(beacon.id))).mtimeMs > launchWrite)
check('…and the rewrite kept the launch name (RED on the base)', kept?.name === 'harbour-count', JSON.stringify(kept))
check('…and the launch clock, carried rather than re-stamped (RED on the base)', typeof launchClock === 'number' && kept?.launchedAt === launchClock, JSON.stringify({ kept: kept?.launchedAt, launchClock }))
const again = await send(foldCtx, 'harbour-count', 'a second word after the fold', 'req_fold_again')
check('a second message to the name after the resume resolves again from the rewritten record (RED on the base)', again.data.success === true && /resumed in the background/.test(again.data.message) && again.data.message.includes(beacon.id), again.data.message)
settleResumed(durable, beacon.id)

section('§15 TWO LAUNCHES, ONE NAME, THE RECEIPTS GONE — the newest by its launch clock is resumed and the answer says so; a differently-cased spelling reaches it; a structured message names the id (RED on the base)')
{
  const twin = makeStore()
  const twinTranscript: Message[] = []
  const older = await launchReal(twin, twinTranscript, 'scout', 'scout the harbour')
  await sidecarOf(older.id)
  await evictKilled(twin, older.id, 'scout the harbour')
  await settle(5)
  const newer = await launchReal(twin, twinTranscript, 'scout', 'scout the harbour again')
  const newerSidecar = await sidecarOf(newer.id)
  await evictKilled(twin, newer.id, 'scout the harbour again')
  const olderSidecar = (await readCrewmateMetadata(asAgentId(older.id))) as Sidecar
  check('both launches wrote their sidecars, the newer with the later clock (RED on the base)', typeof olderSidecar?.launchedAt === 'number' && typeof newerSidecar?.launchedAt === 'number' && newerSidecar.launchedAt > olderSidecar.launchedAt, JSON.stringify({ older: olderSidecar, newer: newerSidecar }))
  const twinFold = makeCtx(twin, await foldOf(twin, twinTranscript, '<summary>\nTwo scouts were launched and both completed.\n</summary>'))
  check('the fold left no receipt and no registry name', (lr.namedLaunchReceipts as Reader)((twinFold as unknown as { messages: Message[] }).messages).length === 0 && !twin.get().crewmateNameRegistry.has('scout'))
  const toScout = await send(twinFold, 'scout', 'which of you', 'req_fold_scout')
  console.log(`  the answer: ${JSON.stringify(toScout.data)}`)
  check('the newest launch is the one resumed', toScout.data.success === true && rowOf(twin, newer.id)?.status === 'running' && twin.get().tasks[older.id] === undefined, toScout.data.message)
  check('…and the answer says two launches carried the name and the newest was taken, naming its id', /newest of 2 launches/.test(toScout.data.message) && toScout.data.message.includes(newer.id), toScout.data.message)
  settleResumed(twin, newer.id)
  const cased = await send(twinFold, 'SCOUT', 'which of you, loudly', 'req_fold_scout_cased')
  check('a differently-cased spelling reaches the same launch when no exact name matches', cased.data.success === true && rowOf(twin, newer.id)?.status === 'running', cased.data.message)
  settleResumed(twin, newer.id)
}

section('§16 THE RECEIPTS ROAD FIRST — a receipt still in the messages answers before any record on disk, unchanged; the resolver reads the records only after the receipts')
{
  const mixed = makeStore()
  const mixedTranscript: Message[] = []
  const aside: Message[] = []
  const receipted = launchNamed(mixed, mixedTranscript, 'scout', 'scout by receipt')
  finishAndEvict(mixed, receipted, 'scout by receipt')
  const recorded = await launchReal(mixed, aside, 'scout', 'scout by record')
  await sidecarOf(recorded.id)
  await evictKilled(mixed, recorded.id, 'scout by record')
  const toReceipt = await send(makeCtx(mixed, mixedTranscript), 'scout', 'a word for the receipt', 'req_mixed')
  console.log(`  the answer: ${JSON.stringify(toReceipt.data)}`)
  check('the launch the receipt names is the one resumed, though a newer record on disk carries the same name', toReceipt.data.success === true && toReceipt.data.message.includes(receipted) && !toReceipt.data.message.includes(recorded.id) && rowOf(mixed, receipted)?.status === 'running' && mixed.get().tasks[recorded.id] === undefined, toReceipt.data.message)
  check('…in the receipts road\'s own words: one receipt, no "newest of" count', !/newest of/.test(toReceipt.data.message), toReceipt.data.message)
  settleResumed(mixed, receipted)
}

console.log(`\n${failures === 0 ? `ALL GREEN (${checks} checks)` : `${failures} FAILURE(S) of ${checks}`}`)
process.exit(failures === 0 ? 0 : 1)
