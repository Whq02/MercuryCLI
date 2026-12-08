#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'bun:test'
import type { Message } from '../../src/engine/message-shapes/message.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
process.env.MERCURY_OVERLOAD_PROBE_SCALE = '0.001'
const root = join(proofHome, 'work')
mkdirSync(root, { recursive: true })
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setOriginalCwd(root)
bootstrap.setProjectRoot(root)
bootstrap.setCwdState(root)
bootstrap.switchSession('00000000-0000-4000-8000-000000000529' as never, root)
bootstrap.setIsInteractive(false)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { resetCommandQueue } = await import('../../src/screen/composer/input-core/command-queue.ts')
const { registerAsyncCrewmate } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const { CREWMATE_OVERLOAD_RESUME_NOTE } = await import('../../src/engine/tasks/local-agent/crewmateOverload.ts')
const { decodeCrewmatePause } = await import('../../src/engine/tasks/local-agent/crewmatePause.ts')
const { createAssistantAPIErrorMessage, createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { readCrewmatePauseRecord, crewmatePauseRecordPath, carryPausedCrewmatesOnResume, writeCrewmatePauseRecord } = await import('../../src/engine/tasks/local-agent/pauseCarry.ts')
const { TaskStopTool } = await import('../../src/tools/task-stop/TaskStopTool.ts')
const { writeCrewmateMetadata } = await import('../../src/sessions/transcripts/paths.ts')
type AppState = ReturnType<typeof getDefaultAppState>

const resumes: Array<{ agentId: string; prompt: string; automatic?: boolean }> = []
const resumeModule = await import('../../src/tools/crewmate/resumeCrewmate.ts')
mock.module('../../src/tools/crewmate/resumeCrewmate.ts', () => ({
  ...resumeModule,
  resumeCrewmateBackground: async (args: { agentId: string; prompt: string; automatic?: boolean }) => {
    resumes.push(args)
    return {}
  },
}))
let providerAnswers = false
const probed: string[] = []
const routerModule = await import('../../src/models/roads/callModelRouter.ts')
mock.module('../../src/models/roads/callModelRouter.ts', () => ({
  ...routerModule,
  routedCallModel: async function* (request: { options: { model: string } }) {
    probed.push(request.options.model)
    if (providerAnswers) yield { type: 'stream_event', event: { type: 'message_start' } }
  },
}))
const { runAsyncCrewmateLifecycle, automaticResumePending, armedAutomaticResumeCount, closeOverloadEpisode } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')

let checks = 0
let failures = 0
function check(label: string, ok: boolean, detail: unknown = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${!ok ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const makeStore = () => {
  let state = getDefaultAppState()
  return { get: () => state, set: (update: (before: AppState) => AppState) => { state = update(state) } }
}
const life = 'runAsyncAgentLifecycle in src/tools/crewmate/crewmateLifecycle.ts'
const carry = 'src/engine/tasks/local-agent/pauseCarry.ts'
const settle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
async function until(holds: () => boolean | Promise<boolean>, ms = 10_000): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await holds()) return true
    await settle(10)
  }
  return false
}
const MODEL = 'claude-fable-5-1'
const OVERLOADED_ROW = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"},"request_id":"req_011CfHZrdNJLUZnN5a6wrGCM"}'
const overloaded = (): Message => createAssistantAPIErrorMessage({ content: OVERLOADED_ROW, error: 'unknown' }) as Message
const contextOf = (store: ReturnType<typeof makeStore>, toolUseId: string): never => ({ getAppState: store.get, setAppState: store.set, setAppStateForTasks: store.set, options: { tools: [] }, abortController: new AbortController(), messages: [], toolUseId }) as never
type Row = { status?: string; paused?: { why?: string; words?: string; resumesAtMs?: number }; description?: string; agentType?: string }

async function pauseOnOverload(store: ReturnType<typeof makeStore>, taskId: string, description: string, toolUseId: string, getWorktreeResult: () => Promise<Record<string, never>> = async () => ({})): Promise<void> {
  const task = registerAsyncCrewmate({ agentId: taskId, description, prompt: 'work', setAppState: store.set })
  async function* stream() {
    yield createAssistantMessage({ content: 'Working on the launcher.' })
    yield overloaded()
  }
  await runAsyncCrewmateLifecycle({ taskId, abortController: task.abortController!, makeStream: stream, metadata: { prompt: 'work', resolvedAgentModel: MODEL, isBuiltInAgent: false, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true }, description, toolUseContext: contextOf(store, toolUseId), rootSetAppState: store.set, agentIdForCleanup: taskId, getWorktreeResult } as never)
}

console.log('── §A a crewmate whose turn ends on an overloaded provider pauses, and the pause is recorded beside its transcript ──')
const storeA = makeStore()
const first = 'aovl0first'
{
  resetCommandQueue()
  await pauseOnOverload(storeA, first, 'core gap fixes', 'toolu_overload_1')
  const row = storeA.get().tasks[first] as Row | undefined
  check('the row wears the overload pause, with no reset to state', row?.status === 'failed' && row.paused?.why === 'provider overloaded' && row.paused.resumesAtMs === undefined, `${JSON.stringify(row)} — ${life} must mark a crewmate whose turn ends on an overloaded provider as failed with a 'provider overloaded' pause and no resumesAtMs`)
  check('the probe is armed in this process', automaticResumePending(first) || armedAutomaticResumeCount() === 1, `${armedAutomaticResumeCount()} — ${life} must arm the overload probe (automaticResumePending / armedAutomaticResumeCount in the same file) when it pauses the crewmate`)
  const recorded = await until(async () => (await readCrewmatePauseRecord(first)) !== null, 2_000)
  const record = (await readCrewmatePauseRecord(first)) as { pause?: { why?: string; words?: string; resumesAtMs?: number }; model?: string; description?: string; toolUseId?: string } | null
  check('the pause is on disk: its reason and words, the model the probe asks, the description and the launch\'s tool-use id', recorded && record?.pause?.why === 'provider overloaded' && record.pause.words === row?.paused?.words && record.pause.resumesAtMs === undefined && record.model === MODEL && record.description === 'core gap fixes' && record.toolUseId === 'toolu_overload_1', `${JSON.stringify(record)} — the pause record written through writeAgentPauseRecord in ${carry} (called from ${life}) must carry the pause words, the model, the description and the tool-use id`)
  const probing = await until(() => probed.length >= 2, 5_000)
  check('probes that get no answer leave the record standing and the crewmate counted', probing && (await readCrewmatePauseRecord(first)) !== null && armedAutomaticResumeCount() === 1 && resumes.length === 0, `${JSON.stringify({ probed: probed.length, count: armedAutomaticResumeCount(), resumes })} — the overload probe armed by ${life} must keep probing the model while it gets no answer, and leave the record and the armed count standing`)
  providerAnswers = true
  const resumed = await until(() => resumes.length === 1, 5_000)
  check('the provider answers: the crewmate is resumed by itself with the overload note', resumed && resumes[0]!.agentId === first && resumes[0]!.automatic === true && resumes[0]!.prompt === CREWMATE_OVERLOAD_RESUME_NOTE, `${JSON.stringify(resumes)} — the probe armed by ${life} must resume the crewmate automatically with AGENT_OVERLOAD_RESUME_NOTE once the provider answers`)
  const cleared = await until(() => !existsSync(crewmatePauseRecordPath(first)), 2_000)
  check('and its record is cleared', cleared && (await readCrewmatePauseRecord(first)) === null, `the automatic resume in ${life} must clear the pause record (clearAgentPauseRecord in ${carry})`)
  providerAnswers = false
  closeOverloadEpisode(first)
}

console.log('── §B a re-claimed session re-arms the probe from the record ──')
{
  const store = makeStore()
  const id = 'aovl0carry'
  resumes.length = 0
  probed.length = 0
  await writeCrewmateMetadata(id as never, { agentType: 'mercury-crew', description: 'bank sweep', launchedAt: Date.now() - 60 * 60_000, model: MODEL })
  const written = { pause: { why: 'provider overloaded', words: (storeA.get().tasks[first] as Row).paused!.words! }, model: MODEL, description: 'bank sweep', armedAt: Date.now() - 5 * 60_000, toolUseId: 'toolu_bank_1' }
  await writeCrewmatePauseRecord(id, written as never)
  const before = armedAutomaticResumeCount()
  const carried = await carryPausedCrewmatesOnResume({ getAppState: store.get, setAppState: store.set, relaunchContext: async () => contextOf(store, 'toolu_bank_1') })
  check('the claim finds the overload record and re-arms its probe', carried.length === 1 && carried[0] === id && automaticResumePending(id), `${JSON.stringify(carried)} — carryPausedCrewmatesOnResume in ${carry} must return the id of a crewmate whose overload record it finds and re-arm its probe`)
  check('the carried crewmate counts as waiting from that moment', armedAutomaticResumeCount() === before + 1, `${JSON.stringify({ before, now: armedAutomaticResumeCount() })} — carryPausedCrewmatesOnResume in ${carry} must leave the carried crewmate counted in armedAutomaticResumeCount (agentToolUtils.ts)`)
  const row = store.get().tasks[id] as Row | undefined
  check('its row reads paused on the overloaded provider, from the record and the launch\'s own facts', row?.status === 'failed' && row.paused?.why === 'provider overloaded' && row.paused.words === written.pause.words && row.description === 'bank sweep' && row.agentType === 'mercury-crew', `${JSON.stringify(row)} — carryPausedCrewmatesOnResume in ${carry} must put a failed row with the overload pause, the record's description and agentType 'mercury-crew' into app state`)
  const probedAgain = await until(() => probed.includes(MODEL), 5_000)
  check('the probe asks the model the record names, and with no answer the record stands', probedAgain && resumes.length === 0 && (await readCrewmatePauseRecord(id)) !== null, `${JSON.stringify({ probed, resumes })} — the probe re-armed by carryPausedCrewmatesOnResume in ${carry} must ask the model the record names, and leave the record while unanswered`)
  providerAnswers = true
  const resumed = await until(() => resumes.some(r => r.agentId === id), 5_000)
  check('when the provider answers the carried crewmate is resumed by itself, and its record cleared', resumed && resumes.find(r => r.agentId === id)!.automatic === true && resumes.find(r => r.agentId === id)!.prompt === CREWMATE_OVERLOAD_RESUME_NOTE && (await until(async () => (await readCrewmatePauseRecord(id)) === null, 2_000)), `${JSON.stringify(resumes)} — the re-armed probe must resume the carried crewmate automatically with AGENT_OVERLOAD_RESUME_NOTE and then clear its record (${carry})`)
  providerAnswers = false
  closeOverloadEpisode(id)
}

console.log('── §C the roads that end the wait leave no record behind ──')
{
  const store = makeStore()
  const id = 'aovl0stop'
  resetCommandQueue()
  await pauseOnOverload(store, id, 'surface pass', 'toolu_stop_1')
  await until(async () => (await readCrewmatePauseRecord(id)) !== null, 2_000)
  const output = await TaskStopTool.call({ task_id: id }, { getAppState: store.get, setAppState: store.set } as never)
  const message = (output as { data: { message: string } }).data.message
  check('a stop on the paused row is a stop', message.startsWith(`Stopped task ${id} (surface pass) while it was paused:`), `${message} — TaskStopTool (src/tools/task-stop/TaskStopTool.ts) must stop a paused row through stopPausedAgent in src/engine/tasks/stopTask.ts and report stoppedWhilePausedWords`)
  const cleared = await until(() => !existsSync(crewmatePauseRecordPath(id)), 2_000)
  check('the stop clears the record and disarms the probe', cleared && !automaticResumePending(id), `${JSON.stringify({ armed: automaticResumePending(id) })} — stopPausedAgent in src/engine/tasks/stopTask.ts must clear the pause record (clearAgentPauseRecord in ${carry}) and call cancelAutomaticResume (agentToolUtils.ts)`)
  closeOverloadEpisode(id)

  const spent = makeStore()
  const late = 'aovl0spent'
  resumes.length = 0
  await pauseOnOverload(spent, late, 'long outage', 'toolu_spent_1')
  await until(async () => (await readCrewmatePauseRecord(late)) !== null, 2_000)
  const lifted = await until(() => (spent.get().tasks[late] as Row | undefined)?.paused === undefined, 15_000)
  check('an episode that runs out with no answer lifts the pause, resumes nothing and clears the record', lifted && !resumes.some(r => r.agentId === late) && (await until(async () => (await readCrewmatePauseRecord(late)) === null, 2_000)) && !automaticResumePending(late), `${JSON.stringify({ lifted, resumes })} — when the overload episode runs out, the probe in ${life.replace('runAsyncAgentLifecycle', 'agentToolUtils.ts')} must lift the pause, resume nothing, clear the record and disarm`)
  closeOverloadEpisode(late)
}

console.log('── §C2 a second overload death in one episode still settles the lane: its worktree and its leases are let go ──')
{
  const store = makeStore()
  const id = 'aovl0twice'
  let settled = 0
  const settleLane = async (): Promise<Record<string, never>> => {
    settled++
    return {}
  }
  resetCommandQueue()
  await pauseOnOverload(store, id, 'twice overloaded', 'toolu_twice_1', settleLane)
  const afterFirst = settled
  await pauseOnOverload(store, id, 'twice overloaded', 'toolu_twice_2', settleLane)
  check('the first death settles the lane once, and the second death, whose notice the episode holds back, settles it again', afterFirst === 1 && settled === 2, `${JSON.stringify({ afterFirst, settled })} — settleFinishedRun in ${life.replace('runAsyncAgentLifecycle in ', '')} must call getWorktreeResult (the worktree unlock, the fold and the lane's lease settle) on every finished run, also when the overload episode suppresses the notice; it settles a lane only inside the notice branch`)
  await TaskStopTool.call({ task_id: id }, { getAppState: store.get, setAppState: store.set } as never)
  closeOverloadEpisode(id)
}

console.log('── §D the reader 1.0.8 shipped skips the new record and still reads its own ──')
{
  const shipped = (raw: unknown): unknown => {
    if (raw === null || typeof raw !== 'object') return null
    const record = raw as Record<string, unknown>
    const pause = decodeCrewmatePause(record.pause)
    if (pause === null || pause.resumesAtMs === undefined || typeof record.description !== 'string' || typeof record.armedAt !== 'number' || !Number.isFinite(record.armedAt)) return null
    return { pause: { ...pause, resumesAtMs: pause.resumesAtMs }, description: record.description, armedAt: record.armedAt }
  }
  const store = makeStore()
  const id = 'aovl0old'
  await pauseOnOverload(store, id, 'old reader', 'toolu_old_1')
  await until(async () => (await readCrewmatePauseRecord(id)) !== null, 2_000)
  const bytes = existsSync(crewmatePauseRecordPath(id)) ? JSON.parse(readFileSync(crewmatePauseRecordPath(id), 'utf8')) : null
  check('the shipped decoder answers null for an overload record, so that runner leaves the crewmate as it does today', bytes !== null && shipped(bytes) === null, `${JSON.stringify(bytes)} — the overload record written by writeAgentPauseRecord (${carry}) must lack a numeric pause.resumesAtMs, so the 1.0.8 reader in this proof skips it; do not give it one`)
  const windowRecord = { pause: { why: 'usage limit', words: 'spent', resumesAtMs: Date.now() + 60_000 }, description: 'window', armedAt: Date.now() }
  await writeCrewmatePauseRecord('aovl0window', windowRecord as never)
  const reread = await readCrewmatePauseRecord('aovl0window')
  check('a window record reads the same through both', shipped(windowRecord) !== null && reread !== null && (reread as { pause: { resumesAtMs?: number } }).pause.resumesAtMs === windowRecord.pause.resumesAtMs, `${JSON.stringify(reread)} — readAgentPauseRecord / decodeAgentPauseRecord in ${carry} must keep reading a window record (pause with resumesAtMs) unchanged`)
  await writeCrewmatePauseRecord('aovl0nomodel', { pause: { why: 'provider overloaded', words: 'overloaded' }, description: 'no model', armedAt: Date.now() } as never)
  check('an overload record with no model to probe is not carried', (await readCrewmatePauseRecord('aovl0nomodel')) === null, `decodeAgentPauseRecord in ${carry} must return null for an overload record that has no model`)
  await TaskStopTool.call({ task_id: id }, { getAppState: store.get, setAppState: store.set } as never)
  closeOverloadEpisode(id)
}

console.log('── §E failed pause-record save emits plain summary and logs path+reason ──')
{
  const { rmSync } = await import('node:fs')
  const { getCommandQueueSnapshot } = await import('../../src/screen/composer/input-core/command-queue.ts')
  const dbg = await import('../../src/platform/logs/debugLog.ts')
  const { HELD_FILE_PATIENT_RETRY_DELAYS_MS } = await import('../../src/platform/host-os/files.ts')
  process.env.MERCURY_OVERLOAD_PROBE_SCALE = '0.002'
  const prevNodeEnv = process.env.NODE_ENV
  delete process.env.NODE_ENV
  dbg.enableDebugLogging()
  const dbgPath = dbg.getDebugLogPath()
  const store = makeStore()
  const failId = 'aovl0savefail'
  const recordPath = crewmatePauseRecordPath(failId)
  resetCommandQueue()
  mkdirSync(recordPath, { recursive: true })
  try {
    await pauseOnOverload(store, failId, 'disk full check', 'toolu_savefail_1')
    const want = 'Crewmate "disk full check": its pause record could not be saved — it will not resume on its own after a restart'
    const appeared = await until(
      () => getCommandQueueSnapshot().some(item => typeof item.value === 'string' && item.value.includes('its pause record')),
      3_000 + HELD_FILE_PATIENT_RETRY_DELAYS_MS.reduce((sum, wait) => sum + wait, 0),
    )
    await dbg.flushDebugLogs()
    const dbgText = (() => { try { return readFileSync(dbgPath, 'utf8') } catch { return '' } })()
    const summaries = getCommandQueueSnapshot()
      .map(item => (typeof item.value === 'string' ? item.value : ''))
      .filter(v => v.includes('its pause record'))
    check(
      'failed pause-record save emits plain summary without path or raw reason and logs both to debug log',
      appeared &&
        summaries.some(s => s.includes(`<summary>${want}</summary>`)) &&
        !summaries.some(s => s.includes(recordPath)) &&
        dbgText.includes(recordPath),
      JSON.stringify({ summaries, dbg: dbgText.slice(-300) }),
    )
  } finally {
    if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv
    await TaskStopTool.call({ task_id: failId }, { getAppState: store.get, setAppState: store.set } as never)
    closeOverloadEpisode(failId)
    rmSync(recordPath, { recursive: true, force: true })
  }
}

resetCommandQueue()
console.log(`\n${checks - failures} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
