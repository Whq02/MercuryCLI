import { vshotBudgetMs } from '../lib/captureDriver.ts'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeWorld, bootLead, LEAD_MODEL, toolResultOf, userTextsOf } from './crew-world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = ''): void => { if (!ok) failures++; console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail ? ` — ${detail}` : ''}${!ok && hint ? ` — ${hint}` : ''}`) }
const childPrompt = 'engine-resume-child-only'
const switched = 'claude-sonnet-5-5'
const shortTier = 'claude-opus-5-5'
const { MERCURY_SHORT_CREWMATE } = await import('../../src/engine/system-prompt/mercuryContract.ts')
const lawOf = (body: { system?: Array<{ text?: string }> }): string => (body.system ?? []).map(block => block.text ?? '').join('\n\n')
const world = await makeWorld('resume-engine-options', [
  { kind: 'text', text: 'CHILD-FIRST-COMPLETE', whenSaid: childPrompt, model: LEAD_MODEL },
  { kind: 'text', text: 'CHILD-SWITCH-COMPLETE', whenSaid: childPrompt, model: switched },
  { kind: 'text', text: 'CHILD-KEEP-COMPLETE', whenSaid: childPrompt, model: switched },
  { kind: 'text', text: 'CHILD-TIER-COMPLETE', whenSaid: childPrompt, model: shortTier },
  { kind: 'tool_use', name: 'Crewmate', id: 'launch-engine-child', input: { name: 'engine-child', description: 'engine child', prompt: childPrompt, run_in_background: true, effort: 'high' }, whenSaid: 'parent-launch', model: LEAD_MODEL },
  { kind: 'text', text: 'LAUNCH-NOTED', whenSaid: 'parent-launch', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'switch-engine-child', input: { to: 'engine-child', message: 'next turn', model: switched, effort: 'max' }, whenSaid: 'parent-switch', model: LEAD_MODEL },
  { kind: 'text', text: 'SWITCH-NOTED', whenSaid: 'parent-switch', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'unknown-engine-child', input: { to: 'engine-child', message: 'do not launch', model: 'unknown-fixture-model' }, whenSaid: 'parent-unknown', model: LEAD_MODEL },
  { kind: 'text', text: 'UNKNOWN-NOTED', whenSaid: 'parent-unknown', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'effort-engine-child', input: { to: 'engine-child', message: 'do not lower effort', model: 'claude-haiku-4-5', effort: 'xhigh' }, whenSaid: 'parent-effort', model: LEAD_MODEL },
  { kind: 'text', text: 'EFFORT-NOTED', whenSaid: 'parent-effort', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'keep-engine-child', input: { to: 'engine-child', message: 'continue unchanged' }, whenSaid: 'parent-keep', model: LEAD_MODEL },
  { kind: 'text', text: 'KEEP-NOTED', whenSaid: 'parent-keep', model: LEAD_MODEL },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'tier-engine-child', input: { to: 'engine-child', message: 'cross the tier line', model: shortTier }, whenSaid: 'parent-tier', model: LEAD_MODEL },
  { kind: 'text', text: 'TIER-NOTED', whenSaid: 'parent-tier', model: LEAD_MODEL },
  ...Array.from({ length: 16 }, () => ({ kind: 'text' as const, text: 'PARENT-NOTED', model: LEAD_MODEL })),
])
const lead = bootLead(world, ['--sovereign'], ['Crewmate', 'ResumeCrewmate'])
const childRequests = (): any[] => world.fixture.messageRequests().filter(request => {
  const body = request.body as { messages?: unknown[] }
  const text = JSON.stringify(body.messages)
  return text.includes(childPrompt) && !text.includes('parent-launch')
}).map(request => request.body)
try {
  lead.submit('parent-launch')
  await lead.waitFor('initial child completion', () => userTextsOf(world).some(text => text.includes('<result>CHILD-FIRST-COMPLETE</result>')))
  const first = childRequests()[0]
  lead.submit('parent-switch')
  await lead.waitFor('resume tool settled', () => toolResultOf(world, 'switch-engine-child') !== null)
  await lead.waitFor('resumed child request', () => childRequests().length >= 2)
  const second = childRequests()[1]
  check('resume sends the named model and max effort', second.model === switched && second.output_config?.effort === 'max', JSON.stringify({ model: second.model, effort: second.output_config?.effort }), 'the resumed turn must send the model and effort named on ResumeCrewmate; check the call in src/tools/resume-crewmate/ResumeCrewmateTool.ts that passes input.model and input.effort on')
  check('the complete prior transcript reaches the new model', JSON.stringify(second.messages).includes(childPrompt) && JSON.stringify(second.messages).includes('CHILD-FIRST-COMPLETE'), '', 'the resume in src/tools/resume-crewmate/ResumeCrewmateTool.ts must replay the whole recorded child transcript into the new request')
  check('a model switch inside one prompt tier, to a model of the same knowledge cutoff, sends the same system text', JSON.stringify(first.system) === JSON.stringify(second.system), '', 'a resumed seat composes its system text afresh (src/tools/crewmate/run/prepare.ts), so two such models must compose it byte for byte; look for a model-dependent part in src/engine/system-prompt/defaultSystemPrompt.ts')
  if (second.model !== switched) {
    console.log('[record] checkpoint ignored the optional override; refusal and unchanged-model checks require the adopted schema')
  } else {
    await lead.waitFor('switched child completion', () => userTextsOf(world).some(text => text.includes('<result>CHILD-SWITCH-COMPLETE</result>')))
    console.log('\nrefusals')
    const before = childRequests().length
    lead.submit('parent-unknown')
    await lead.waitFor('unknown model refusal', () => toolResultOf(world, 'unknown-engine-child') !== null)
    const unknown = toolResultOf(world, 'unknown-engine-child')!
    check('unknown model is refused with the model ladder', unknown.text.includes('could not be resumed') && unknown.text.includes('names no model: no provider family declares it') && unknown.text.includes('mercury://models'), unknown.text, 'the refusal of an unknown model in src/tools/resume-crewmate/ResumeCrewmateTool.ts must say could not be resumed, name the missing model and point to mercury://models')
    lead.submit('parent-effort')
    await lead.waitFor('unsupported effort refusal', () => toolResultOf(world, 'effort-engine-child') !== null)
    const effort = toolResultOf(world, 'effort-engine-child')!
    check('unsupported effort is refused instead of clamped', effort.text.includes('could not be resumed') && effort.text.includes('effort') && effort.text.includes('mercury://models'), effort.text, 'an effort the model does not support must be refused with could not be resumed, naming effort and mercury://models, never clamped; see src/tools/resume-crewmate/ResumeCrewmateTool.ts')
    check('refusals create no child request', childRequests().length === before, '', 'a refused resume in src/tools/resume-crewmate/ResumeCrewmateTool.ts must return before any request goes to the model')
    lead.submit('parent-keep')
    await lead.waitFor('unchanged child completion', () => userTextsOf(world).some(text => text.includes('<result>CHILD-KEEP-COMPLETE</result>')))
    const third = childRequests()[2]
    check('omitting both overrides keeps the last model and effort', third.model === switched && third.output_config?.effort === 'max', '', 'a resume that names no model or effort must keep the last recorded ones; check how src/tools/resume-crewmate/ResumeCrewmateTool.ts reads the recorded model and effort')
    check('the next resume carries both previous answers', JSON.stringify(third.messages).includes('CHILD-FIRST-COMPLETE') && JSON.stringify(third.messages).includes('CHILD-SWITCH-COMPLETE'), '', 'the third request must carry the transcript of both earlier answers; check the resume path in src/tools/resume-crewmate/ResumeCrewmateTool.ts')
    lead.submit('parent-tier')
    await lead.waitFor('child resumed across the tier line', () => userTextsOf(world).some(text => text.includes('<result>CHILD-TIER-COMPLETE</result>')))
    const fourth = childRequests()[3]
    check('a resume across the prompt tier line opens on the short crewmate text in place of the stock doctrine', fourth?.model === shortTier && lawOf(fourth).includes(MERCURY_SHORT_CREWMATE) && !lawOf(fourth).includes('<subagent-doctrine>') && lawOf(first).includes('<subagent-doctrine>') && !lawOf(first).includes(MERCURY_SHORT_CREWMATE), JSON.stringify({ model: fourth?.model }), 'a resumed seat on a short-tier model takes the short crewmate text: shortSeat in src/engine/system-prompt/defaultSystemPrompt.ts, composed afresh by src/tools/crewmate/run/prepare.ts')
    const { ResumeCrewmateTool: DirectResumeTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
    const { getDefaultAppState } = await import('../../src/screen/app-state/AppStateStore.ts')
    const { getEmptyToolPermissionContext } = await import('../../src/tools/kit/tool.ts')
    const { registerAsyncCrewmate, registerCrewmateName, killAsyncCrewmate } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
    const { generateTaskId } = await import('../../src/engine/tasks/taskBase.ts')
    const { getCrewmateTranscriptPath, writeCrewmateMetadata, readCrewmateMetadata } = await import('../../src/sessions/transcripts/paths.ts')
    const { asAgentId } = await import('../../src/sessions/transcripts/ids.ts')
    const { getSessionId } = await import('../../src/boot/process-state/processState.ts')
    const { entryToRecord } = await import('../../src/sessions/fabric/entryCodec.ts')
    const { ordinalOf } = await import('../../src/sessions/fabric/ordinal.ts')
    const { writeFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    let state = { ...getDefaultAppState(), toolPermissionContext: getEmptyToolPermissionContext() }
    const setState = (update: (prev: typeof state) => typeof state) => { state = update(state) }
    const wtId = generateTaskId('local_agent')
    const wtDir = join(world.dir, 'preserved-worktree')
    mkdirSync(wtDir, { recursive: true })
    registerAsyncCrewmate({ agentId: wtId, description: 'wt-child', prompt: 'work', setAppState: setState as never })
    registerCrewmateName('wt-child', wtId, setState as never)
    state = { ...state, tasks: { ...state.tasks, [wtId]: { ...state.tasks[wtId], status: 'completed' } as never } }
    const wtTranscript = getCrewmateTranscriptPath(asAgentId(wtId))
    mkdirSync(dirname(wtTranscript), { recursive: true })
    const sid = String(getSessionId())
    const firstUuid = crypto.randomUUID()
    let ord = 0
    const seedRows = [
      { type: 'user', uuid: firstUuid, parentUuid: null, message: { role: 'user', content: 'work' } },
      { type: 'assistant', uuid: crypto.randomUUID(), parentUuid: firstUuid, message: { id: 'msg_wt', role: 'assistant', model: LEAD_MODEL, content: [{ type: 'text', text: 'done' }], usage: { input_tokens: 1, output_tokens: 1 } } },
    ]
    writeFileSync(wtTranscript, seedRows.map(entry => JSON.stringify(entryToRecord({ ...entry, isSidechain: true, agentId: wtId, sessionId: sid, timestamp: new Date().toISOString() } as never, { sessionId: sid, nextOrdinal: () => ordinalOf(++ord), observedAt: new Date().toISOString(), source: { channel: 'interactive' } } as never))).join('\n') + '\n')
    await writeCrewmateMetadata(asAgentId(wtId), { agentType: 'mercury-crew', name: 'wt-child', description: 'wt-child', worktreePath: wtDir, model: LEAD_MODEL, effortOverride: 'medium', launchedAt: Date.now() })
    const wtCtx = { getAppState: () => state, setAppState: setState, setAppStateForTasks: setState, options: { tools: [], commands: [], mcpClients: [], engineModel: LEAD_MODEL, agentDefinitions: { activeAgents: [], allAgents: [] } }, messages: [], abortController: new AbortController(), readFileState: new Map() } as never
    const wtResumed = await DirectResumeTool.call({ to: 'wt-child', message: 'continue in worktree', model: 'claude-opus-4-7', effort: 'high' }, wtCtx, (async () => ({ behavior: 'allow', updatedInput: {} })) as never, { requestId: 'wt-proof' } as never)
    let wtMeta = await readCrewmateMetadata(asAgentId(wtId))
    const wtDeadline = Date.now() + vshotBudgetMs(2_000)
    while (Date.now() < wtDeadline && wtMeta?.model !== 'claude-opus-4-7') {
      await new Promise(resolve => setTimeout(resolve, 10))
      wtMeta = await readCrewmateMetadata(asAgentId(wtId))
    }
    killAsyncCrewmate(wtId, setState as never)
    check('resumed crewmate on an unlisted valid model id keeps its recorded worktree and updates model and effort', wtResumed.data.success && wtMeta?.worktreePath === wtDir && wtMeta?.model === 'claude-opus-4-7' && wtMeta?.effortOverride === 'high', JSON.stringify({ res: wtResumed.data, meta: wtMeta }), 'a resume with a valid model id outside the listed ones must keep the recorded worktreePath and write the new model and effortOverride to the agent metadata; check src/tools/resume-crewmate/ResumeCrewmateTool.ts')
  }
  check('the parent process closes cleanly', await lead.end() === 0, '', 'the lead process exited non-zero or hung on close; read its output in the crew-world helper scripts/crew/crew-world.ts (bootLead)')
  const { ResumeCrewmateTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
  let changed = 0
  const runningContext = { getAppState: () => ({ tasks: { busy: { id: 'busy', agentId: 'busy', type: 'local_agent', status: 'running', description: 'busy fixture' } }, crewmateNameRegistry: new Map() }), setAppState: () => { changed++ }, messages: [], options: { engineModel: LEAD_MODEL } } as never
  const { latchSwarmCrewmate, swarmStore } = await import('../../src/crew/board/seam.ts')
  latchSwarmCrewmate('busy', 'busy fixture')
  const queued = await ResumeCrewmateTool.call({ to: 'busy', message: 'queue this', model: switched, effort: 'max' }, runningContext, (async () => ({ behavior: 'allow' })) as never, {} as never)
  const posted = swarmStore()!.view().events.filter(event => event.kind === 'ask' && event.text === 'queue this' && event.mentions.includes('busy')).length
  check('running-crewmate overrides are posted to it on the crew board once, name the overrides as not applied, and never start a second run', queued.data.success && queued.data.message.includes('your message was posted to it on the crew board') && queued.data.message.includes(`model ${switched} and effort max were not applied`) && queued.data.message.includes('once it has finished') && posted === 1 && changed === 0, `${JSON.stringify(queued.data)} · ${posted} post(s) · ${changed} task change(s)`, 'a resume of a running crewmate must post the message to it once, say the model and effort were not applied and touch no task; check the running-crewmate branch of src/tools/resume-crewmate/ResumeCrewmateTool.ts (swarmAsk in src/crew/board/seam.ts)')
  check('max is admitted by the optional schema', ResumeCrewmateTool.inputSchema.safeParse({ to: 'busy', message: 'next', effort: 'max' }).success, '', 'the effort field of the input schema in src/tools/resume-crewmate/ResumeCrewmateTool.ts must accept every word of EFFORT_LEVELS, max included')
  check('an unknown effort word is refused by the shared ladder', !ResumeCrewmateTool.inputSchema.safeParse({ to: 'busy', message: 'next', effort: 'not-an-effort' }).success, '', 'the effort field of the input schema in src/tools/resume-crewmate/ResumeCrewmateTool.ts must stay an enum of EFFORT_LEVELS')
} catch (error) {
  check('the resumed-engine journey completes', false, String(error))
} finally {
  await lead.terminate()
  await world.fixture.close()
  rmSync(world.dir, { recursive: true, force: true })
}
console.log(`${failures ? 'FAIL' : 'PASS'} resume-engine-options: ${failures} failed`)
process.exit(failures ? 1 : 0)
