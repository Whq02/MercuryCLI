#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'bun:test'
import { dlopen, FFIType } from 'bun:ffi'
import type { Message } from '../../src/engine/message-shapes/message.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.MERCURY_LOCAL_PROBE_TARGETS = 'none'
const root = join(proofHome, 'work')
mkdirSync(root, { recursive: true })
writeFileSync(join(root, 'launcher.ts'), 'export {}\n')
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setOriginalCwd(root)
bootstrap.setProjectRoot(root)
bootstrap.setCwdState(root)
bootstrap.switchSession('00000000-0000-4000-8000-000000000462' as never, root)
bootstrap.setIsInteractive(false)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { getCommandQueue, resetCommandQueue } = await import('../../src/screen/composer/input-core/command-queue.ts')
const { registerAsyncCrewmate, CREWMATE_STOPPED_WHILE_PAUSED } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const { createAssistantAPIErrorMessage, createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { stampProviderWait } = await import('../../src/engine/requests/recoveryBudget.ts')
const { projectLeaseHolder, takeProjectLeases, listProjectLeases } = await import('../../src/crew/leases/door.ts')
const { readCrewmatePauseRecord, crewmatePauseRecordPath, carryPausedCrewmatesOnResume, writeCrewmatePauseRecord } = await import('../../src/engine/tasks/local-agent/pauseCarry.ts')
const { TaskStopTool } = await import('../../src/tools/task-stop/TaskStopTool.ts')
const { stopCrewmateByOperator } = await import('../../src/crew/agents/operatorStop.ts')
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
const { runAsyncCrewmateLifecycle, automaticResumePending, windowPauseResumeDelayMs, cancelAutomaticResume } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
const { decodeCrewmatePause, pauseStatusWords } = await import('../../src/engine/tasks/local-agent/crewmatePause.ts')
const { HELD_FILE_PATIENT_RETRY_DELAYS_MS } = await import('../../src/platform/host-os/files.ts')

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
const notes = (): string[] => getCommandQueue().filter(command => command.mode === 'task-notification').map(command => String(command.value))
const pick = (text: string, tag: string): string | undefined => text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]?.trim()
const MINUTE = 60_000
const life = 'runAsyncAgentLifecycle in src/tools/crewmate/crewmateLifecycle.ts'
const carryAt = 'src/engine/tasks/local-agent/pauseCarry.ts'
const stopAt = 'stopPausedAgent in src/engine/tasks/stopTask.ts'
const MODEL = 'glm-5.3-flash'
const landedPauseRecord = async (id: string) => {
  const deadline = Date.now() + 50 + HELD_FILE_PATIENT_RETRY_DELAYS_MS.reduce((sum, wait) => sum + wait, 0)
  let record = await readCrewmatePauseRecord(id)
  while (record === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50))
    record = await readCrewmatePauseRecord(id)
  }
  return record
}

function windowRefusal(resetAtMs: number): Message {
  return stampProviderWait(
    createAssistantAPIErrorMessage({ content: 'API Error: Z.AI is rate-limiting this account (zai-1308: Usage limit reached for 5 hour. Your limit will reset at 2026-10-27 20:34:34)', error: 'rate_limit' }),
    resetAtMs - Date.now(),
  ) as Message
}

console.log('── §A a crewmate that ends on a provider window pauses: the parent reads paused, the envelope says paused, the retry is armed and recorded ──')
const store = makeStore()
const context = { getAppState: store.get, setAppState: store.set, setAppStateForTasks: store.set, options: { tools: [] }, abortController: new AbortController(), messages: [], toolUseId: 'toolu_pause_1' } as never
const taskId = 'ayisyobgc'
const resetAt = Date.now() + 30 * MINUTE
{
  resetCommandQueue()
  const task = registerAsyncCrewmate({ agentId: taskId, description: 'GLM core/server gap fixes', prompt: 'work', setAppState: store.set })
  const lease = await takeProjectLeases(root, ['launcher.ts'], projectLeaseHolder(taskId))
  check('the crewmate holds a lease while it works', lease.ok, `${JSON.stringify(lease)} — takeProjectLeases in src/crew/leases/store.ts refused the lease this proof needs before the crewmate pauses`)
  async function* stream() {
    yield createAssistantMessage({ content: 'Working on the launcher.' })
    yield windowRefusal(resetAt)
  }
  await runAsyncCrewmateLifecycle({ taskId, abortController: task.abortController!, makeStream: stream, metadata: { prompt: 'work', resolvedAgentModel: MODEL, isBuiltInAgent: false, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true }, description: 'GLM core/server gap fixes', toolUseContext: context, rootSetAppState: store.set, agentIdForCleanup: taskId, getWorktreeResult: async () => ({}) })
  const note = notes().at(-1) ?? ''
  check('the parent\'s notification status word is paused, never failed', pick(note, 'status') === 'paused', `${note.slice(0, 400)} — ${life} must queue a task-notification whose status is 'paused' when the stream ends on a provider window refusal`)
  check('the summary names the pause and the retry', (pick(note, 'summary') ?? '').startsWith('Crewmate "GLM core/server gap fixes" paused — ') && note.includes('retries by itself at'), `${pick(note, 'summary')} — the pause notice built in ${life} must start 'Crewmate "<description>" paused — ' and say 'retries by itself at'`)
  check('the result envelope carries status="paused"', /<envelope v="\d+" status="paused">/.test(note), `${note.match(/<envelope[^>]*>/)?.[0]} — the result envelope written in ${life} must carry status="paused" for a paused crewmate`)
  const row = store.get().tasks[taskId] as { status?: string; paused?: { resumesAtMs?: number } } | undefined
  check('the task row wears the pause with the stated reset', row?.status === 'failed' && row.paused !== undefined && Math.abs((row.paused.resumesAtMs ?? 0) - resetAt) < 2_000, `${JSON.stringify(row)} — ${life} must set the row to failed with a paused value whose resumesAtMs is the stated reset`)
  check('the retry is armed in this process', automaticResumePending(taskId), `${life} must arm the automatic resume (automaticResumePending in the same file) when it pauses the crewmate`)
  const record = await landedPauseRecord(taskId)
  check('the pause is recorded on disk beside the transcript, with the reset and the launch\'s tool-use id', record !== null && record.pause.why === 'usage limit' && Math.abs(record.pause.resumesAtMs - resetAt) < 2_000 && record.description === 'GLM core/server gap fixes' && record.toolUseId === 'toolu_pause_1', `${JSON.stringify(record)} — writeAgentPauseRecord in ${carryAt}, called from ${life}, must record the reason, the reset, the description and the launch's tool-use id`)
}

console.log('── §B TaskStop on the paused row stops it: the armed retry is cancelled, the leases released, the answer says so ──')
{
  const before = (await listProjectLeases(root)).length
  const output = await TaskStopTool.call({ task_id: taskId }, { getAppState: store.get, setAppState: store.set } as never)
  const data = (output as { data: { message: string; task_id: string; task_type: string } }).data
  check('the answer is a stop, not "nothing was stopped"', data.message.startsWith(`Stopped task ${taskId} (GLM core/server gap fixes) while it was paused:`) && !data.message.includes('nothing was stopped'), `${data.message} — TaskStopTool (src/tools/task-stop/TaskStopTool.ts) must stop a paused row through ${stopAt} and answer with stoppedWhilePausedWords`)
  check('the answer names the cancelled retry, the released lease and the way back', data.message.includes(`the retry it had armed for ${new Date(resetAt).toISOString().slice(0, 16)}`) && data.message.includes('1 lease released') && data.message.includes('resume it from the crew view (r on its row) or by ResumeCrewmate to its id'), `${data.message} — stoppedWhilePausedWords in src/engine/tasks/stopTask.ts must name the cancelled retry, the released leases and the way back`)
  check('the retry is no longer armed', !automaticResumePending(taskId), `${stopAt} must call cancelAutomaticResume (agentToolUtils.ts) for the paused crewmate`)
  const row = store.get().tasks[taskId] as { status?: string; paused?: unknown; stopReason?: string } | undefined
  check('the task row reads stopped with the door\'s words and no pause', row?.status === 'killed' && row.paused === undefined && row.stopReason === CREWMATE_STOPPED_WHILE_PAUSED, `${JSON.stringify(row)} — stopPausedAgentTask (called by ${stopAt}) must set the row killed with AGENT_STOPPED_WHILE_PAUSED as stopReason and clear its pause`)
  check('the crewmate\'s lease is gone', before === 1 && (await listProjectLeases(root)).length === 0, `${JSON.stringify(await listProjectLeases(root))} — ${stopAt} must release the crewmate's project leases (releaseProjectLeases)`)
  await new Promise(resolve => setTimeout(resolve, 50))
  check('the pause record is cleared', !existsSync(crewmatePauseRecordPath(taskId)) && (await readCrewmatePauseRecord(taskId)) === null, `${stopAt} must clear the pause record (clearAgentPauseRecord in ${carryAt})`)
  check('the retry never fired', resumes.length === 0, `${JSON.stringify(resumes)} — ${stopAt} must cancel the armed automatic resume so it never fires`)
  const again = await TaskStopTool.call({ task_id: taskId }, { getAppState: store.get, setAppState: store.set } as never)
  check('a second stop answers that it had already been stopped', (again as { data: { message: string } }).data.message.includes('had already been stopped'), `${JSON.stringify(again)} — TaskStopTool (src/tools/task-stop/TaskStopTool.ts) must answer 'had already been stopped' for a row stopped while paused`)
}

console.log('── §C the operator\'s stop door (the crew view) stops a paused row the same way ──')
{
  const store2 = makeStore()
  const id = 'azde3yp3q'
  const task = registerAsyncCrewmate({ agentId: id, description: 'surface pass', prompt: 'work', setAppState: store2.set })
  async function* stream() {
    yield windowRefusal(Date.now() + 10 * MINUTE)
  }
  resetCommandQueue()
  await runAsyncCrewmateLifecycle({ taskId: id, abortController: task.abortController!, makeStream: stream, metadata: { prompt: 'work', resolvedAgentModel: MODEL, isBuiltInAgent: false, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true }, description: 'surface pass', toolUseContext: { ...(context as object), getAppState: store2.get, setAppState: store2.set, setAppStateForTasks: store2.set } as never, rootSetAppState: store2.set, agentIdForCleanup: id, getWorktreeResult: async () => ({}) })
  check('the second crewmate paused with its retry armed', automaticResumePending(id) && (store2.get().tasks[id] as { paused?: unknown } | undefined)?.paused !== undefined, `${life} must pause the second crewmate and arm its retry the same way as the first`)
  const receipt = await stopCrewmateByOperator(id, { getAppState: store2.get, setAppState: store2.set }, { settleMs: 200, sleep: async () => undefined })
  check('the operator\'s stop applies to a paused row', receipt.outcome === 'applied' && receipt.kind === 'agent' && receipt.status === 'killed', `${JSON.stringify(receipt)} — stopAgentByOperator in src/crew/agents/operatorStop.ts must stop a paused row through ${stopAt} and return an applied agent receipt`)
  check('its retry is cancelled', !automaticResumePending(id), `stopAgentByOperator (src/crew/agents/operatorStop.ts) must cancel the armed retry through ${stopAt}`)
}

console.log('── §D a re-claimed session re-arms the pause from its record: the retry fires after the claim as it would have before ──')
{
  const store3 = makeStore()
  const id = 'a8vqymoua'
  const soon = Date.now() + 1_500
  await writeCrewmateMetadata(id as never, { agentType: 'mercury-crew', description: 'bank sweep', launchedAt: Date.now() - 60 * MINUTE, model: MODEL })
  await writeCrewmatePauseRecord(id, { pause: { why: 'usage limit', words: 'API Error: Z.AI is rate-limiting this account', resumesAtMs: soon }, description: 'bank sweep', armedAt: Date.now() - 5 * MINUTE, toolUseId: 'toolu_bank_1' })
  const carried = await carryPausedCrewmatesOnResume({ getAppState: store3.get, setAppState: store3.set, relaunchContext: async () => ({ ...(context as object), getAppState: store3.get, setAppState: store3.set, setAppStateForTasks: store3.set }) as never })
  check('the claim finds the record and re-arms the retry', carried.length === 1 && carried[0] === id && automaticResumePending(id), `${JSON.stringify(carried)} — carryPausedCrewmatesOnResume in ${carryAt} must find the record and re-arm the retry, returning the agent id`)
  const row = store3.get().tasks[id] as { status?: string; paused?: { resumesAtMs?: number }; description?: string; agentType?: string; notified?: boolean } | undefined
  check('the parent\'s task row reads paused with the stated reset, from the launch\'s own facts', row?.status === 'failed' && row.paused?.resumesAtMs === soon && row.description === 'bank sweep' && row.agentType === 'mercury-crew' && row.notified === true, `${JSON.stringify(row)} — carryPausedCrewmatesOnResume in ${carryAt} must rebuild a failed, paused, notified row from the record and the launch metadata`)
  check('the delay honours the stated reset with the floor', windowPauseResumeDelayMs(soon, Date.now()) > 1_000 && windowPauseResumeDelayMs(Date.now() - 5_000, Date.now()) === 1_000, 'windowPauseResumeDelayMs in src/tools/crewmate/crewmateLifecycle.ts must wait until the stated reset and never less than its floor (1000 ms)')
  await new Promise(resolve => setTimeout(resolve, 3_000))
  check('the retry fired after the claim, as the automatic resume, with the window note', resumes.length === 1 && resumes[0]!.agentId === id && resumes[0]!.automatic === true && resumes[0]!.prompt.includes('The usage window reset'), `${JSON.stringify(resumes)} — the retry re-armed by ${carryAt} must fire once as an automatic resume carrying the usage-window note`)
  check('the fired retry cleared its record', (await readCrewmatePauseRecord(id)) === null, `the retry fired from ${carryAt} must clear the pause record (clearAgentPauseRecord)`)
  const receipt = notes().find(note => pick(note, 'task-id') === id && pick(note, 'status') === 'resumed')
  check('the parent gets the resume receipt row', receipt !== undefined && receipt.includes('resumed by itself — the usage window reset'), `${JSON.stringify(notes())} — the automatic resume must queue a task-notification with status 'resumed' and the words 'resumed by itself — the usage window reset' (agentToolUtils.ts)`)

  const live = makeStore()
  const running = registerAsyncCrewmate({ agentId: 'a6t7470vs', description: 'live one', prompt: 'work', setAppState: live.set })
  await writeCrewmatePauseRecord('a6t7470vs', { pause: { why: 'usage limit', words: 'spent', resumesAtMs: Date.now() + MINUTE }, description: 'live one', armedAt: Date.now() })
  const skipped = await carryPausedCrewmatesOnResume({ getAppState: live.get, setAppState: live.set, relaunchContext: async () => context })
  check('a record whose crewmate already runs again is dropped, not re-armed', skipped.length === 0 && !automaticResumePending('a6t7470vs') && (await readCrewmatePauseRecord('a6t7470vs')) === null, `${JSON.stringify(skipped)} — carryPausedCrewmatesOnResume in ${carryAt} must drop the record of a crewmate that is already running, not re-arm it`)
  running.abortController?.abort()
}

console.log('── §E a run the automatic resume started, refused again: on a window it pauses armed again at the reset the provider now states, a restart between or not; on a short ask it waits for a hand and says so ──')
{
  process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '0.05'
  const rearm = `${life} (settleFinishedRun and settleDeclinedRun) must arm a refused run that the automatic resume started again when the provider's new wait is a window (providerWaitIsWindow in src/engine/requests/recoveryBudget.ts), on the first pause's own road`
  const refusedAgain = async (store: ReturnType<typeof makeStore>, id: string, description: string, resetAtMs: number): Promise<void> => {
    const task = registerAsyncCrewmate({ agentId: id, description, prompt: 'work', setAppState: store.set })
    async function* stream() {
      yield windowRefusal(resetAtMs)
    }
    await runAsyncCrewmateLifecycle({ taskId: id, abortController: task.abortController!, makeStream: stream, metadata: { prompt: 'work', resolvedAgentModel: MODEL, isBuiltInAgent: false, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true }, description, toolUseContext: { ...(context as object), getAppState: store.get, setAppState: store.set, setAppStateForTasks: store.set } as never, rootSetAppState: store.set, agentIdForCleanup: id, getWorktreeResult: async () => ({}), automaticResume: true })
  }
  const startsOf = (id: string): typeof resumes => resumes.filter(resume => resume.agentId === id)
  type PausedRow = { status?: string; paused?: { why: 'usage limit'; words: string; resumesAtMs?: number; retried?: true } }

  const store4 = makeStore()
  const armed = 'arearmed1'
  const reset4 = Date.now() + 6_000
  await refusedAgain(store4, armed, 'window chaser', reset4)
  const row4 = store4.get().tasks[armed] as PausedRow | undefined
  check('a run the automatic resume started, refused again on a window, pauses with the reset the provider now states and its retry armed', row4?.status === 'failed' && Math.abs((row4.paused?.resumesAtMs ?? 0) - reset4) < 2_000 && automaticResumePending(armed), `${JSON.stringify({ row: row4, armed: automaticResumePending(armed) })} — ${rearm}`)
  const record4 = await landedPauseRecord(armed)
  check('…its pause record holds that reset, as a first pause\'s does', record4 !== null && record4.pause.why === 'usage limit' && Math.abs(record4.pause.resumesAtMs - reset4) < 2_000 && record4.description === 'window chaser', `${JSON.stringify(record4)} — ${rearm}`)

  const store5 = makeStore()
  const carried = 'arearmed2'
  const reset5 = Date.now() + 7_000
  await refusedAgain(store5, carried, 'window chaser after a restart', reset5)
  const kept = await landedPauseRecord(carried)
  cancelAutomaticResume(carried)
  const dropped = Date.now() + 2_000
  while (Date.now() < dropped && existsSync(crewmatePauseRecordPath(carried))) await new Promise(resolve => setTimeout(resolve, 20))
  if (kept !== null) await writeCrewmatePauseRecord(carried, kept)
  const claimed = makeStore()
  const reclaimed = await carryPausedCrewmatesOnResume({ getAppState: claimed.get, setAppState: claimed.set, relaunchContext: async () => ({ ...(context as object), getAppState: claimed.get, setAppState: claimed.set, setAppStateForTasks: claimed.set }) as never })
  check('…the same with a restart between: the process goes with its timer, the record stays, and the claim re-arms it at that reset', kept !== null && kept.pause.why === 'usage limit' && Math.abs(kept.pause.resumesAtMs - reset5) < 2_000 && reclaimed.includes(carried) && automaticResumePending(carried), `${JSON.stringify({ kept, reclaimed })} — ${rearm}; carryPausedCrewmatesOnResume in ${carryAt} re-arms it from that record`)

  resetCommandQueue()
  const store6 = makeStore()
  const hand = 'ahandneed'
  const reset6 = Date.now() + 1_500
  await refusedAgain(store6, hand, 'short ask', reset6)
  const row6 = store6.get().tasks[hand] as PausedRow | undefined
  check('a run the automatic resume started, refused again on a short ask, is not armed again: one automatic retry, then a hand', row6?.status === 'failed' && row6.paused?.resumesAtMs !== undefined && !automaticResumePending(hand), `${JSON.stringify({ row: row6, armed: automaticResumePending(hand) })} — ${life} must keep one automatic retry, then a hand, for an ask no longer than the retry budget (providerWaitIsWindow in src/engine/requests/recoveryBudget.ts)`)
  const screened = decodeCrewmatePause(JSON.parse(JSON.stringify(row6?.paused ?? null)))
  const rowWords = screened === null ? '' : pauseStatusWords(screened, Date.now())
  const handNote = notes().find(note => pick(note, 'task-id') === hand) ?? ''
  const said = 'retried once by itself and was refused again — a message resumes it'
  check('…and its row, as the screen decodes it, and its notice say it retried once and was refused again, and never that it retries by itself', rowWords.includes(said) && !rowWords.includes('retries by itself') && (pick(handNote, 'summary') ?? '').includes(said) && !handNote.includes('retries by itself'), `${JSON.stringify({ rowWords, summary: pick(handNote, 'summary') })} — pauseResumeWords and decodeCrewmatePause in src/engine/tasks/local-agent/crewmatePause.ts must carry a pause marked retried (set in ${life}'s settleFinishedRun) to those words`)

  const settled = reset5 + 2_500
  while (Date.now() < settled) await new Promise(resolve => setTimeout(resolve, 100))
  const fired = [...startsOf(armed), ...startsOf(carried)]
  check('…and at that reset each armed seat starts once, as the automatic resume with the window note, and the short ask not at all', startsOf(armed).length === 1 && startsOf(carried).length === 1 && fired.every(resume => resume.automatic === true && resume.prompt.includes('The usage window reset')) && startsOf(hand).length === 0, `${JSON.stringify({ fired, hand: startsOf(hand) })} — ${rearm}`)
  delete process.env.MERCURY_RECOVERY_BUDGET_MINUTES
}

console.log('── §F a road whose provider states its usage window spent (Anthropic, an OpenAI plan, Z.AI): a seat resumed before the reset and refused again is armed for that reset, whatever is left and whatever the retry budget; a burst the provider did not state a window still waits for a hand ──')
{
  const { mapOpenaiHttpFailure } = await import('../../src/models/roads/openai/openaiWire.ts')
  const { mapZaiHttpFailure } = await import('../../src/models/roads/zai/zaiClient.ts')
  const zaiResetWords = (inMs: number): string => {
    const china = new Date(Date.now() + inMs + 8 * 3_600_000)
    const two = (n: number): string => String(n).padStart(2, '0')
    return `${china.getUTCFullYear()}-${two(china.getUTCMonth() + 1)}-${two(china.getUTCDate())} ${two(china.getUTCHours())}:${two(china.getUTCMinutes())}:${two(china.getUTCSeconds())}`
  }
  const openaiPlan = mapOpenaiHttpFailure(429, { error: { code: 'usage_limit_reached', type: 'usage_limit_reached', plan_type: 'plus', resets_in_seconds: 1200, message: 'The usage limit has been reached' } }, new Headers())
  const openaiBurst = mapOpenaiHttpFailure(429, { error: { message: 'Please retry after 2 seconds.' } }, new Headers({ 'retry-after': '2' }))
  const zaiWindow = mapZaiHttpFailure(429, { error: { code: 1308, message: `Usage limit reached for 5 hour. Your limit will reset at ${zaiResetWords(3_600_000)}` } })
  const zaiBurst = mapZaiHttpFailure(429, { error: { code: 1302, message: 'High concurrency usage of this API, please reduce concurrency or contact customer service to increase limits' } }, new Headers({ 'retry-after': '2' }))
  check('the roads keep what the provider said: an OpenAI plan limit and a Z.AI window with its reset are stated windows; an asked retry of 2 s on either is not', openaiPlan.stated === true && openaiBurst.stated === undefined && zaiWindow.stated === true && zaiBurst.stated === undefined, `${JSON.stringify({ openaiPlan, openaiBurst, zaiWindow, zaiBurst })} — mapOpenaiHttpFailure in src/models/roads/openai/openaiWire.ts must mark stated when the provider names the plan's limit, and mapZaiHttpFailure in src/models/roads/zai/zaiClient.ts when the message states the window's reset`)
  const openaiPlanAsked = mapOpenaiHttpFailure(429, { error: { code: 'usage_limit_reached', type: 'usage_limit_reached', plan_type: 'plus', resets_in_seconds: 1200, message: 'The usage limit has been reached' } }, new Headers({ 'retry-after': '2' }))
  const zaiWindowAsked = mapZaiHttpFailure(429, { error: { code: 1308, message: `Usage limit reached for 5 hour. Your limit will reset at ${zaiResetWords(3_600_000)}` } }, new Headers({ 'retry-after': '2' }))
  check('…and a plan or a window named beside an asked retry of 2 s is no statement: the ask is a pace', openaiPlanAsked.stated === undefined && openaiPlanAsked.retryAfterMs === 2_000 && zaiWindowAsked.stated === undefined && zaiWindowAsked.retryAfterMs === 2_000, `${JSON.stringify({ openaiPlanAsked, zaiWindowAsked })} — mapOpenaiHttpFailure in src/models/roads/openai/openaiWire.ts must not mark stated when a retry-after asks a pace (the wire's isWindow), nor mapZaiHttpFailure in src/models/roads/zai/zaiClient.ts when a retry-after header sets the wait`)

  delete process.env.ANTHROPIC_API_KEY
  writeFileSync(join(proofHome, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-access-token', refreshToken: 'fixture-refresh-token', expiresAt: Date.now() + 7 * 24 * 3600_000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }))
  const { clearOAuthTokenCache } = await import('../../src/models/sign-in/lifecycle/oauthLifecycle.ts')
  clearOAuthTokenCache()
  process.env.OPENAI_API_KEY = 'fixture-openai-key'
  const limits = await import('../../src/models/roads/anthropic/anthropicLimits.ts')
  limits.__setAnthropicOwnerResolverForTest(() => 'anthropic:oauth:primary:00000000-0000-4000-8000-0000000000f3', () => 'ana@example.com')
  const openaiLimits = await import('../../src/models/roads/openai/openaiLimitState.ts')
  const zaiUsage = await import('../../src/models/roads/zai/zaiUsageState.ts')
  type Road = { name: string; model: string; words: string; state: (resetAtMs: number) => void; burst: (resetAtMs: number) => void; ids: [string, string, string, string] }
  const roads: Road[] = [
    {
      name: 'Anthropic',
      model: 'claude-opus-5-5',
      words: "API Error: Claude is rate limited: This request would exceed your account's rate limit.",
      state: resetAtMs => {
        limits.resetLimitsForCredentialSwitch()
        const reset = String(Math.floor(resetAtMs / 1000))
        limits.extractQuotaStatusFromHeaders(new Headers({ 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-reset': reset, 'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-5h-utilization': '1.0', 'anthropic-ratelimit-unified-5h-reset': reset }), Date.now())
      },
      burst: () => limits.resetLimitsForCredentialSwitch(),
      ids: ['aclaudewn', 'aclaude2h', 'aclaudebr', 'aclaudehb'],
    },
    {
      name: 'OpenAI plan',
      model: 'gpt-6-astra',
      words: 'API Error: the plus window is reached — The usage limit has been reached',
      state: resetAtMs => openaiLimits.recordOpenaiUsageLimit(resetAtMs, 'api-key', Date.now, true),
      burst: resetAtMs => openaiLimits.recordOpenaiUsageLimit(resetAtMs, 'api-key'),
      ids: ['aopenaiwn', 'aopenai2h', 'aopenaibr', 'aopenaihb'],
    },
    {
      name: 'Z.AI',
      model: MODEL,
      words: 'API Error: Z.AI is rate-limiting this account (zai-1308: Usage limit reached for 5 hour.)',
      state: resetAtMs => zaiUsage.recordZaiStatedWindow(resetAtMs),
      burst: () => zaiUsage.__resetZaiUsageForTest(),
      ids: ['azaiwndw1', 'azaiwnd2h', 'azaiburst', 'azaiheldb'],
    },
  ]
  const refusedOn = async (road: Road, store: ReturnType<typeof makeStore>, id: string, resetAtMs: number): Promise<void> => {
    const task = registerAsyncCrewmate({ agentId: id, description: `${road.name} seat`, prompt: 'work', setAppState: store.set })
    async function* stream() {
      yield stampProviderWait(createAssistantAPIErrorMessage({ content: road.words, error: 'rate_limit' }), resetAtMs - Date.now()) as Message
    }
    await runAsyncCrewmateLifecycle({ taskId: id, abortController: task.abortController!, makeStream: stream, metadata: { prompt: 'work', resolvedAgentModel: road.model, isBuiltInAgent: false, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true }, description: `${road.name} seat`, toolUseContext: { ...(context as object), getAppState: store.get, setAppState: store.set, setAppStateForTasks: store.set } as never, rootSetAppState: store.set, agentIdForCleanup: id, getWorktreeResult: async () => ({}), automaticResume: true })
  }
  const startsOf = (id: string): typeof resumes => resumes.filter(resume => resume.agentId === id)
  const shownWords = (paused: unknown): string => {
    const screened = decodeCrewmatePause(JSON.parse(JSON.stringify(paused ?? null)))
    return screened === null ? '' : pauseStatusWords(screened, Date.now())
  }
  type Row = { status?: string; paused?: { resumesAtMs?: number } }
  const statedRearm = `${life} (settleFinishedRun) must not mark a refused automatic run whose usage window its provider stated spent (providerStatedWindowSpent in src/models/roads/capFailover.ts: the unified status for Anthropic, the stated wall for OpenAI and Z.AI); it is armed on the first pause's own road, whatever MERCURY_RECOVERY_BUDGET_MINUTES says`
  const armedForReset = async (store: ReturnType<typeof makeStore>, id: string, resetAtMs: number): Promise<{ ok: boolean; detail: string }> => {
    const row = store.get().tasks[id] as Row | undefined
    const record = await landedPauseRecord(id)
    const words = shownWords(row?.paused)
    const ok = row?.status === 'failed' && Math.abs((row.paused?.resumesAtMs ?? 0) - resetAtMs) < 2_000 && automaticResumePending(id) && record !== null && record.pause.why === 'usage limit' && Math.abs(record.pause.resumesAtMs - resetAtMs) < 2_000 && words.includes('retries by itself at') && !words.includes('retried once')
    return { ok, detail: `${JSON.stringify({ row, armed: automaticResumePending(id), record, words })} — ${statedRearm}` }
  }

  const insideResets: Array<{ id: string; burst: string; heldBurst: string; name: string }> = []
  for (const road of roads) {
    const [inside, twoHours, burst, heldBurst] = road.ids
    process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
    const soon = Date.now() + 6_000
    road.state(soon)
    const store1 = makeStore()
    await refusedOn(road, store1, inside, soon)
    const first = await armedForReset(store1, inside, soon)
    check(`${road.name}: a seat resumed before the window its provider stated resets, refused again with less than the retry budget left, is armed for that reset with its record, and its row says it retries by itself`, first.ok, first.detail)

    process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '0'
    const later = Date.now() + 120 * MINUTE
    road.state(later)
    const store2 = makeStore()
    await refusedOn(road, store2, twoHours, later)
    const second = await armedForReset(store2, twoHours, later)
    check(`${road.name}: …the same two hours from its reset with the retry budget at 0`, second.ok, second.detail)
    cancelAutomaticResume(twoHours)

    process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
    const pace = Date.now() + 1_500
    const store4 = makeStore()
    await refusedOn(road, store4, heldBurst, pace)
    const row4 = store4.get().tasks[heldBurst] as Row | undefined
    const words4 = shownWords(row4?.paused)
    check(`${road.name}: a seat refused again on a burst inside the window its provider stated is not armed at the burst's pace: one automatic retry, then a hand, and its row says so`, row4?.status === 'failed' && Math.abs((row4.paused?.resumesAtMs ?? 0) - pace) < 2_000 && !automaticResumePending(heldBurst) && words4.includes('retried once by itself and was refused again'), `${JSON.stringify({ row: row4, armed: automaticResumePending(heldBurst), words: words4 })} — ${life} (settleFinishedRun) must count a stated window only when the refusal's own wait reaches its stated reset (providerStatedWindowSpent in src/models/roads/capFailover.ts, given the pause's resumesAtMs); a shorter ask inside it is a burst: one automatic retry, then a hand`)

    process.env.MERCURY_RECOVERY_BUDGET_MINUTES = '1'
    const asked = Date.now() + 1_500
    road.burst(asked)
    const store3 = makeStore()
    await refusedOn(road, store3, burst, asked)
    const row3 = store3.get().tasks[burst] as Row | undefined
    const words3 = shownWords(row3?.paused)
    check(`${road.name}: a seat refused again on a burst its provider did not state a window is not armed again: one automatic retry, then a hand, and its row says so`, row3?.status === 'failed' && row3.paused?.resumesAtMs !== undefined && !automaticResumePending(burst) && words3.includes('retried once by itself and was refused again'), `${JSON.stringify({ row: row3, armed: automaticResumePending(burst), words: words3 })} — ${life} must keep one automatic retry, then a hand, for a refusal its provider did not state a spent window`)
    insideResets.push({ id: inside, burst, heldBurst, name: road.name })
  }

  const fired = Date.now() + 12_000
  while (Date.now() < fired && insideResets.some(seat => startsOf(seat.id).length === 0)) await new Promise(resolve => setTimeout(resolve, 100))
  await new Promise(resolve => setTimeout(resolve, 500))
  for (const seat of insideResets) {
    check(`${seat.name}: …and at its reset that seat starts once, as the automatic resume with the window note, and neither burst's at all`, startsOf(seat.id).length === 1 && startsOf(seat.id)[0]!.automatic === true && startsOf(seat.id)[0]!.prompt.includes('The usage window reset') && startsOf(seat.burst).length === 0 && startsOf(seat.heldBurst).length === 0, `${JSON.stringify({ seat: startsOf(seat.id), burst: startsOf(seat.burst), heldBurst: startsOf(seat.heldBurst) })} — ${statedRearm}`)
  }
  delete process.env.MERCURY_RECOVERY_BUDGET_MINUTES
  delete process.env.OPENAI_API_KEY
}

console.log('── §G a record that is being removed when a re-claimed session reads it is absent: the claim carries nothing for it and queues no failed row ──')
{
  const DELETE_AND_READ = 0x80010000
  const SHARE_ALL = 7
  const OPEN_EXISTING = 3
  const NORMAL = 0x80
  const FILE_DISPOSITION_INFO = 4
  const removedWhileHeld = (file: string, heldMs: number): Promise<void> => {
    if (process.platform !== 'win32') {
      rmSync(file)
      return Promise.resolve()
    }
    const kernel32 = dlopen('kernel32.dll', {
      CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.ptr },
      SetFileInformationByHandle: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    })
    const handle = kernel32.symbols.CreateFileW(Buffer.from(`${file}\0`, 'utf16le'), DELETE_AND_READ, SHARE_ALL, null, OPEN_EXISTING, NORMAL, null)
    if (!kernel32.symbols.SetFileInformationByHandle(handle, FILE_DISPOSITION_INFO, new Uint8Array([1]), 1)) throw new Error(`the record could not be left delete-pending behind an open handle: ${file}`)
    return new Promise(resolve => setTimeout(() => { kernel32.symbols.CloseHandle(handle); resolve() }, heldMs))
  }
  const store4 = makeStore()
  const id = 'apend0held'
  await writeCrewmatePauseRecord(id, { pause: { why: 'usage limit', words: 'spent', resumesAtMs: Date.now() + MINUTE }, description: 'being removed', armedAt: Date.now() })
  const path = crewmatePauseRecordPath(id)
  const released = removedWhileHeld(path, 200)
  const carried = await carryPausedCrewmatesOnResume({ getAppState: store4.get, setAppState: store4.set, relaunchContext: async () => context })
  await released
  const queued = notes().filter(note => pick(note, 'task-id') === id)
  check('a record being removed reads as absent: the claim carries nothing for it and queues no failed row', !carried.includes(id) && queued.length === 0 && !existsSync(path), `${JSON.stringify({ carried, queued })} — readCrewmatePauseRecord in ${carryAt} must read a record that is gone when looked at again as absent, not fail its crewmate`)
}

console.log(`\n${checks - failures} passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
