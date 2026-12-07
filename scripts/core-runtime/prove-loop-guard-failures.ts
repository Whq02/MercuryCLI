#!/usr/bin/env bun
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'bun:test'
import { z } from 'zod/v4'

assert.ok(process.env.MERCURY_CONFIG_DIR, 'a scratch MERCURY_CONFIG_DIR is required')
assert.ok(!process.env.MERCURY_HOME || process.env.MERCURY_HOME !== join(homedir(), '.mercury'), 'MERCURY_HOME must not be the real home')
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR, 'loop-failures-'))
const cwd = join(scratch, 'project')
mkdirSync(cwd)
process.env.MERCURY_CONFIG_DIR = join(scratch, 'config')
process.env.MERCURY_DAEMON_DIR = join(scratch, 'daemon')
process.env.MERCURY_CREDENTIAL_STORE = 'file'
process.env.ANTHROPIC_API_KEY = 'proof-key-ci-gate-not-a-real-key'
for (const key of ['MERCURY_BARE', 'MERCURY_SCRIPTED_STREAM', 'NODE_ENV']) delete process.env[key]
globalThis.fetch = Object.assign(async () => { throw new Error('network is not part of this fixture') }, globalThis.fetch)

const watchdog = setTimeout(() => { console.error('Fixture exceeded 90 seconds; a scripted run never reached its end, look at closeRound in src/engine/tool-dispatch/loopGuard.ts and the turn loop in src/engine/loop/turn/afterTools.ts'); process.exit(1) }, 90_000)
watchdog.unref?.()
const queryModule = await import('../../src/engine/turnDoor.ts')
const realQuery = queryModule.turnDoor
let scriptedDeps: Record<string, unknown> = {}
mock.module('../../src/engine/turnDoor.ts', () => ({
  ...queryModule,
  turnDoor: (params: Record<string, unknown>) => realQuery({ ...params, deps: { ...(params.deps as object), ...scriptedDeps } } as never),
}))
const bootstrap = await import('../../src/boot/process-state/processState.ts')
bootstrap.setOriginalCwd(cwd)
bootstrap.setCwdState(cwd)
const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
enableConfigs()
const { setPathTrusted } = await import('../../src/platform/config/trust.ts')
setPathTrusted(cwd)
const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
const { createAssistantMessage, createUserMessage } = await import('../../src/engine/message-shapes/factories.ts')
const { createFileStateCacheWithSizeLimit } = await import('../../src/platform/files/fileStateCache.ts')
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { refreshHooksSnapshot } = await import('../../src/integrations/event-hooks/hooksConfigSnapshot.ts')
const { getSettingsFilePathForSource } = await import('../../src/platform/settings/settings.ts')
const { runCrewmate } = await import('../../src/tools/crewmate/runCrewmate.ts')
const { finalizeCrewmateTool } = await import('../../src/tools/crewmate/crewmateLifecycle.ts')
const { CrewmateTool } = await import('../../src/tools/crewmate/CrewmateTool.tsx')
const { enqueueCrewmateNotification } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
const queue = await import('../../src/screen/composer/input-core/command-queue.ts')
const { flushSessionStorage } = await import('../../src/sessions/transcripts/sessionStorage.ts')

type Message = import('../../src/engine/message-shapes/message.ts').Message
type SystemMessage = import('../../src/engine/message-shapes/message.ts').SystemMessage
type AppState = import('../../src/screen/app-state/AppStateStore.ts').AppState
type Step = { name: string; input: Record<string, unknown> }
type Mode = 'error' | 'permission' | 'hook' | 'changing' | 'success-between' | 'success'
const MODEL = 'claude-opus-4-8'
const ERROR = 'Fixture command failed.\nThe fixture has no such target.'
const DENIED = 'Permission refused by the fixture.'
const HOOK = 'Guard fixture refused this command.'
const INPUT = { command: 'fixture-check', description: 'Check the fixture' }
const AGAIN = 'change something before sending it again'
let mode: Mode = 'error'
let executions = 0
let sequence = 0
let failures = 0
let checks = 0
const LOOP_GUARD_WHERE = 'closeRound in src/engine/tool-dispatch/loopGuard.ts (the failed-call count, the reminder at two, the stop at three)'
function check(name: string, ok: boolean, detail: unknown = '', hint = ''): void {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok ? ' — ' + JSON.stringify(detail) + (hint ? ' | ' + hint : '') : ''}`)
}
function setSettings(hook = false, loopGuard?: boolean): void {
  const path = getSettingsFilePathForSource('userSettings')!
  mkdirSync(process.env.MERCURY_CONFIG_DIR!, { recursive: true })
  writeFileSync(path, JSON.stringify({
    ...(loopGuard === undefined ? {} : { turns: { loopGuard } }),
    ...(hook ? { events: { hooks: { 'tool.before': [{ name: 'fixture refusal', match: 'Bash', run: `echo '${HOOK}' >&2; exit 2` }] } } } : {}),
  }))
  resetSettingsCache()
  refreshHooksSnapshot()
}
function tool(name: string): never {
  return {
    name, description: async () => 'fixture only', prompt: async () => 'fixture only',
    inputSchema: z.object({}).catchall(z.unknown()), userFacingName: () => name,
    isEnabled: () => true, isConcurrencySafe: () => false, isReadOnly: () => true, isMcp: false,
    needsPermissions: () => false, validateInput: async () => ({ result: true }),
    call: async () => {
      const index = executions++
      return { data: { error: mode !== 'success' && !(mode === 'success-between' && index === 2), text: mode === 'changing' ? `${ERROR}\nAttempt ${index}` : ERROR } }
    },
    mapToolResultToToolResultBlockParam: (data: { error: boolean; text: string }, id: string) => ({ type: 'tool_result', tool_use_id: id, is_error: data.error, content: data.text }),
  } as never
}
const tools = [tool('Bash'), tool('Other'), tool('Sleep')]
const allow = async (_tool: unknown, input: unknown) => mode === 'permission'
  ? { behavior: 'deny', message: DENIED }
  : { behavior: 'allow', updatedInput: input }
function context(agentId?: string): never {
  let state = { ...getDefaultAppState(), effortValue: 'max' } as AppState
  const set = (update: (prev: AppState) => AppState): void => { state = update(state) }
  return {
    abortController: new AbortController(), agentId,
    options: { commands: [], tools, engineModel: MODEL, thinkingConfig: { type: 'enabled', budgetTokens: 4096 }, mcpClients: [], mcpResources: {}, isNonInteractiveSession: false, debug: false, verbose: false, agentDefinitions: { activeAgents: [], allAgents: [] } },
    getAppState: () => state, setAppState: set, setAppStateForTasks: set, messages: [],
    startTurn: queryModule.turnDoor,
    readFileState: createFileStateCacheWithSizeLimit(100), setInProgressToolUseIDs() {}, setResponseLength() {}, updateFileHistoryState() {}, updateAttributionState() {},
  } as never
}
const repeats = (count: number, name = 'Bash'): Step[] => Array.from({ length: count }, (_, index) => ({ name, input: index % 2 ? { description: INPUT.description, command: INPUT.command } : INPUT }))
async function run(steps: Step[], options: { headless?: boolean; oculus?: boolean; agent?: boolean; mode?: Mode; loopGuard?: boolean } = {}) {
  bootstrap.setIsInteractive(!options.headless)
  bootstrap.setSessionKind(options.oculus ? 'oculus' : 'headless')
  queue.resetCommandQueue()
  mode = options.mode ?? 'error'
  executions = 0
  setSettings(mode === 'hook', options.loopGuard)
  const calls: unknown[][] = []
  scriptedDeps = {
    uuid: () => crypto.randomUUID(),
    async *callModel(request: { messages: unknown[] }) {
      const index = calls.length
      calls.push([...request.messages])
      const step = steps[index]
      const message = createAssistantMessage({ content: step ? [{ type: 'tool_use', id: `failure_${++sequence}`, name: step.name, input: step.input }] as never : 'done' })
      message.message.stop_reason = step ? 'tool_use' : 'end_turn'
      yield message
    },
    autoFold: async () => ({ wasFolded: false }),
    prune: async (messages: unknown[]) => ({ messages }),
  }
  const prompt = [createUserMessage({ content: 'Run the fixture.' })]
  const agentId = `failure-agent-${++sequence}`
  const stream = options.agent ? runCrewmate({
    agentDefinition: { agentType: 'mercury-crew', whenToUse: 'fixture', source: 'projectSettings', getSystemPrompt: () => 'Run the fixture.' } as never,
    promptMessages: prompt, toolUseContext: context(), canUseTool: allow as never,
    isAsync: true, canShowPermissionPrompts: true, querySource: 'agent:custom:failure-fixture' as never,
    availableTools: tools, useExactTools: true, model: MODEL, override: { agentId }, description: 'failure fixture', cwd,
  }) : realQuery({
    messages: prompt, systemPrompt: ['fixture'] as never, userContext: {}, systemContext: {},
    canUseTool: allow as never, toolUseContext: context(), querySource: 'sdk', deps: scriptedDeps as never,
  })
  const yields: Message[] = []
  let next = await stream.next()
  while (!next.done) {
    yields.push(next.value as Message)
    next = await stream.next()
  }
  return { calls, yields, terminal: next.value, agentId, executions }
}
function notices(result: Awaited<ReturnType<typeof run>>): SystemMessage[] {
  return result.yields.filter((row): row is SystemMessage => row.type === 'system' && 'content' in row && row.content.includes(AGAIN))
}
function stopped(result: Awaited<ReturnType<typeof run>>) {
  return result.yields.find(row => row.type === 'attachment' && row.attachment.type === 'loop_stopped') as { attachment: { message: string; cycle: string[] } } | undefined
}
const same = await run(repeats(9))
check('foreground runs all nine failed calls and completes', same.calls.length === 10 && !stopped(same), same.terminal, 'an interactive foreground turn must only be reminded, never stopped; see stopFailedCalls in ' + LOOP_GUARD_WHERE)
check('first identical failure repeat is reminded before request three, not before request two', JSON.stringify(same.calls[2]).includes(AGAIN) && !JSON.stringify(same.calls[1]).includes(AGAIN), '', 'the reminder is added when the failure run reaches two; see ' + LOOP_GUARD_WHERE)
check('the reminder carries the complete tool error and the call shape, never the argument values', notices(same).some(row => 'content' in row && row.content.includes(ERROR) && row.content.includes('"command": <') && !row.content.includes(INPUT.command)), notices(same), 'the reminder text is built in ' + LOOP_GUARD_WHERE + ': it must carry the whole error and the call preview without argument values')
const headless = await run(repeats(4), { headless: true })
check('headless stops on the third failure without requesting a fourth', headless.calls.length === 3 && (headless.terminal as { reason?: string })?.reason === 'loop_stopped', headless.terminal, 'a non-interactive turn must stop on the third identical failure; see stopFailedCalls and FAILED_CALL_LIMIT in ' + LOOP_GUARD_WHERE)
const cockpit = await run(repeats(9), { headless: true, oculus: true })
check('the daemon-hosted runner behind a screen (non-interactive process, oculus session) runs all nine failed calls and is never stopped', cockpit.calls.length === 10 && !stopped(cockpit) && notices(cockpit).length > 0, { calls: cockpit.calls.length, stop: stopped(cockpit) }, 'the main lane of an oculus session must not be stopped; see the sessionKind test in stopFailedCalls in ' + LOOP_GUARD_WHERE)
const cockpitCrew = await run(repeats(4), { headless: true, oculus: true, agent: true })
check('a crewmate of that same screen session still stops on three', cockpitCrew.calls.length === 3 && Boolean(stopped(cockpitCrew)), { calls: cockpitCrew.calls.length }, 'a crewmate lane (not the main lane) must stop even in an oculus session; see the lane test in stopFailedCalls in ' + LOOP_GUARD_WHERE)
check('the stopped sentence carries the tool, count, call shape and complete error', Boolean(stopped(headless)?.attachment.message.includes(ERROR) && stopped(headless)?.attachment.message.includes('Bash') && stopped(headless)?.attachment.message.includes('3') && stopped(headless)?.attachment.message.includes('"command": <') && !stopped(headless)?.attachment.message.includes(INPUT.command)), stopped(headless), 'the stopped sentence is built in ' + LOOP_GUARD_WHERE + ' (the Stopped after message)')
const crew = await run(repeats(4), { agent: true })
check('runAgent stops the crewmate on three even in an interactive process', crew.calls.length === 3 && Boolean(stopped(crew)), { calls: crew.calls.length, stop: stopped(crew) }, 'a crewmate run through runAgent must stop on three; see the lane test in stopFailedCalls in ' + LOOP_GUARD_WHERE)
const final = finalizeCrewmateTool(crew.yields, crew.agentId, { prompt: 'fixture', resolvedAgentModel: MODEL, isBuiltInAgent: true, startTime: Date.now(), agentType: 'mercury-crew', isAsync: true })
const failure = final.outcome?.status === 'failed' ? final.outcome : undefined
check('crewmate finalization preserves the loop-stopped cause', failure?.reason === 'loop-stopped' && failure.error === stopped(crew)?.attachment.message, final.outcome, 'finalizeAgentTool in src/tools/crewmate/crewmateLifecycle.ts must report status failed with reason loop-stopped and the loop_stopped message as the error')
const parent = CrewmateTool.mapToolResultToToolResultBlockParam({ ...final, status: 'failed', prompt: 'fixture', error: failure?.error } as never, 'parent-fixture')
check('the parent tool result is an error with the repeated call shape and cause', parent.is_error === true && JSON.stringify(parent.content).includes('command') && JSON.stringify(parent.content).includes(ERROR.split('\n')[0]!), parent, 'AgentTool.mapToolResultToToolResultBlockParam in src/tools/crewmate/CrewmateTool.tsx must return an error result that carries the error text of a failed run')

for (const kind of ['permission', 'hook'] as const) {
  const result = await run(repeats(4), { agent: true, mode: kind })
  const expected = kind === 'hook' ? HOOK : DENIED
  check(`${kind} refusals stop on three without executing the tool`, result.calls.length === 3 && result.executions === 0 && Boolean(stopped(result)), { calls: result.calls.length, executions: result.executions }, 'a refused call (permission or hook) must count as a failed call; see ' + LOOP_GUARD_WHERE)
  check(`${kind} refusal text reaches the second-call reminder and the stop`, notices(result).some(row => 'content' in row && row.content.includes(expected)) && Boolean(stopped(result)?.attachment.message.includes(expected)), { reminders: notices(result).length, stopped: stopped(result)?.attachment.message }, 'the refusal text must be the errorText carried by the reminder and the stop; see ' + LOOP_GUARD_WHERE)
}
const changed = await run(repeats(4).map((step, i) => ({ ...step, input: { ...step.input, command: i < 2 ? INPUT.command : INPUT.command + ' ' } })), { agent: true })
check('a one-byte argument difference resets the count', changed.calls.length === 5 && !stopped(changed), { calls: changed.calls.length, stop: stopped(changed) }, 'failures are keyed by tool name and exact arguments; see toolCallKey in src/engine/tool-dispatch/loopGuard.ts and the failureKey reset in closeRound')
const success = await run(repeats(5), { agent: true, mode: 'success-between' })
check('success between failures with byte-identical arguments resets the count', success.calls.length === 6 && !stopped(success), { calls: success.calls.length, stop: stopped(success) }, 'a successful call must set failureRun back to zero; see ' + LOOP_GUARD_WHERE)
const changedError = await run(repeats(4), { agent: true, mode: 'changing' })
check('changing error detail does not disguise the same failing call', changedError.calls.length === 3 && stopped(changedError)?.attachment.message.includes('Attempt 2') === true, { calls: changedError.calls.length, stop: stopped(changedError) }, 'the failure key must ignore the error text and the stop must quote the latest error; see ' + LOOP_GUARD_WHERE)
const other = await run([...repeats(2), ...repeats(1, 'Other'), ...repeats(2)], { agent: true })
check('a different tool resets consecutive failures', other.calls.length === 6 && !stopped(other), { calls: other.calls.length, stop: stopped(other) }, 'a call to another tool must restart the failure run; see ' + LOOP_GUARD_WHERE)
const successful = await run(repeats(9), { agent: true, mode: 'success', loopGuard: true })
check('successful identical calls never trigger the failure stop, including with loopGuard enabled', successful.calls.length === 10 && !stopped(successful) && notices(successful).length === 0, { calls: successful.calls.length, stop: stopped(successful), reminders: notices(successful).length }, 'only failed results may count toward the failure reminder and stop; see ' + LOOP_GUARD_WHERE)
const foregroundKey = await run(repeats(9), { loopGuard: true })
check('loopGuard enabled does not stop foreground identical failures', foregroundKey.calls.length === 10 && !stopped(foregroundKey), { calls: foregroundKey.calls.length, stop: stopped(foregroundKey) }, 'the turns.loopGuard setting (isLoopGuardStopEnabled in src/engine/tool-dispatch/loopGuard.ts) must not feed the failed-call stop in closeRound')
for (const name of ['Sleep', 'UnavailableFixture']) {
  const result = await run(repeats(4, name), { agent: true })
  check(`${name} failures are counted`, result.calls.length === 3 && stopped(result)?.attachment.cycle[0] === name, { calls: result.calls.length, stop: stopped(result) }, 'failures of every tool name, even an unavailable one, must be counted; see ' + LOOP_GUARD_WHERE)
}

{
  const guard = await import('../../src/engine/tool-dispatch/loopGuard.ts')
  const { processOwnerForLane } = await import('../../src/engine/run-owner/resolveOwner.ts')
  const { createAttachmentMessage } = await import('../../src/engine/attachments/turnAttachments.ts')
  const WAKE_WHERE = 'turnBoundaryOf and settleEndedTurn in src/engine/tool-dispatch/loopGuard.ts (a board packet after a settled reply or a loop stop opens a turn; one after a tool result does not)'
  bootstrap.setIsInteractive(true)
  bootstrap.setSessionKind('headless')
  setSettings()
  const packet = (): Message => createAttachmentMessage({ type: 'queued_command', prompt: 'A peer posted on the board.', boardEventIds: [`event_${++sequence}`], origin: { kind: 'coordinator' }, isMeta: true }) as Message
  const seat = (name: string) => {
    const owner = processOwnerForLane(`wake-seat-${name}-${++sequence}`)
    const frames: Message[] = [createUserMessage({ content: 'Run the fixture.' }) as Message]
    return {
      frames,
      fail(): { endTurn: boolean; messages: Message[] } {
        const id = `wake_${++sequence}`
        const roundID = `round_${id}`
        frames.push(createAssistantMessage({ content: [{ type: 'tool_use', id, name: 'Bash', input: INPUT }] as never }) as Message)
        const handle = guard.openRoundCall(owner, roundID, id, 0, null, frames)
        const result = { type: 'tool_result' as const, tool_use_id: id, is_error: true, content: ERROR }
        guard.recordToolCall(owner, { toolName: 'Bash', toolUseID: id, roundHandle: handle, roundID, roundOrdinal: 0, arguments: INPUT, result, messages: frames })
        frames.push(createUserMessage({ content: [result] }) as Message)
        const verdict = guard.closeRound(owner, roundID)
        frames.push(...verdict.messages)
        return verdict
      },
    }
  }
  const stopThenWake = seat('stopped')
  const beforeWake = [stopThenWake.fail().endTurn, stopThenWake.fail().endTurn, stopThenWake.fail().endTurn]
  check('a crewmate lane stops on the third identical failure and records the stop', JSON.stringify(beforeWake) === '[false,false,true]' && stopThenWake.frames.some(row => row.type === 'attachment' && row.attachment.type === 'loop_stopped'), beforeWake, LOOP_GUARD_WHERE)
  stopThenWake.frames.push(packet())
  const afterWake = [stopThenWake.fail(), stopThenWake.fail(), stopThenWake.fail()]
  check('the board wake after a loop stop starts a new count: its first failure is not a stop, its second is reminded, its third stops', JSON.stringify(afterWake.map(verdict => verdict.endTurn)) === '[false,false,true]' && JSON.stringify(afterWake[1]!.messages).includes(AGAIN) && !JSON.stringify(afterWake[0]!.messages).includes(AGAIN), afterWake.map(verdict => verdict.endTurn), WAKE_WHERE)
  const stopThenCut = seat('cut')
  stopThenCut.fail(); stopThenCut.fail()
  const cutStop = stopThenCut.fail()
  stopThenCut.frames.splice(stopThenCut.frames.length - cutStop.messages.length, cutStop.messages.length)
  stopThenCut.frames.push(packet())
  check('the stop itself clears the count: the next failure is the first even when the record of the stop is not in the frames', cutStop.endTurn && stopThenCut.fail().endTurn === false, cutStop.endTurn, WAKE_WHERE)
  const settledThenWake = seat('settled')
  settledThenWake.fail(); settledThenWake.fail()
  settledThenWake.frames.push(createAssistantMessage({ content: 'The fixture has no such target; waiting for the board.' }) as Message, packet())
  const afterSettled = [settledThenWake.fail(), settledThenWake.fail(), settledThenWake.fail()]
  check('a board wake after a reply that settled with two failures behind it counts from one', JSON.stringify(afterSettled.map(verdict => verdict.endTurn)) === '[false,false,true]' && !JSON.stringify(afterSettled[0]!.messages).includes(AGAIN), afterSettled.map(verdict => verdict.endTurn), WAKE_WHERE)
  const midTurn = seat('mid-turn')
  midTurn.fail(); midTurn.fail()
  midTurn.frames.push(packet())
  check('a board packet that arrives between tool rounds is not a turn boundary: the third identical failure still stops', midTurn.fail().endTurn === true, '', WAKE_WHERE)
  const human = seat('human')
  human.fail(); human.fail(); human.fail()
  human.frames.push(createUserMessage({ content: 'Try once more.' }) as Message)
  check('a human message after a stop still starts a new count', human.fail().endTurn === false, '', LOOP_GUARD_WHERE)
}

setSettings()
queue.resetCommandQueue()
let appState = { ...getDefaultAppState(), tasks: { [crew.agentId]: { id: crew.agentId, type: 'local_agent', status: 'failed', notified: false, endTime: Date.now() } } } as unknown as AppState
enqueueCrewmateNotification({ taskId: crew.agentId, description: 'failure fixture', status: 'failed', error: failure?.error, setAppState: update => { appState = update(appState) } })
const completion = String(queue.getCommandQueue()[0]?.value ?? '')
check('the real completion notification carries the cause instead of silence', completion.includes('command') && completion.includes(ERROR), completion, 'enqueueAgentNotification in src/engine/tasks/local-agent/crewmateTask.tsx must put the failed run error text in the queued notification')
queue.resetCommandQueue()

const frameArg = process.argv.indexOf('--frames')
if (frameArg >= 0) {
  const frames = process.argv[frameArg + 1]!
  mkdirSync(frames, { recursive: true })
  const React = (await import('react')).default
  const { renderToAnsiString } = await import('../../src/screen/renderer/staticRender.tsx')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { SystemTextMessage } = await import('../../src/screen/messages/SystemTextMessage.tsx')
  const { UserTextMessage } = await import('../../src/screen/messages/UserTextMessage.tsx')
  const { MessageMetaProvider } = await import('../../src/screen/messages/TranscriptNameplate.tsx')
  const reminder = notices(same)[0]
  writeFileSync(join(frames, 'observed.json'), JSON.stringify({ reminder, completion }))
  for (const columns of [80, 120]) {
    for (const name of ['reminder', 'completion'] as const) {
      const body = name === 'reminder'
        ? reminder ? React.createElement(SystemTextMessage, { message: reminder, verbose: false }) : null
        : React.createElement(UserTextMessage, { addMargin: false, param: { type: 'text', text: completion }, verbose: true, notice: true })
      const node = React.createElement(AppStateProvider, { initialState: getDefaultAppState(), children: React.createElement(MessageMetaProvider, { message: { type: name === 'reminder' ? 'system' : 'user' }, children: body }) })
      const frame = await renderToAnsiString(node, columns)
      const plain = frame.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      writeFileSync(join(frames, `${name}-${columns}.ansi`), frame)
      writeFileSync(join(frames, `${name}-${columns}.txt`), plain)
      check(`${name} paints the cause at ${columns} columns`, plain.includes(ERROR.split('\n')[0]!) && plain.includes(INPUT.command), plain, 'the painted row comes from SystemTextMessage or UserTextMessage in src/components/messages; the cause text must survive at this width')
    }
  }
}
await flushSessionStorage()
rmSync(scratch, { recursive: true, force: true })
console.log(`LOOP-GUARD-FAILURES: ${checks - failures}/${checks} passed`)
process.exit(failures ? 1 : 0)
