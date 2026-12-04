import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { makeWorld, bootLead, LEAD_MODEL, toolResultOf, userTextsOf } from './crew-world.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { ResumeCrewmateTool } = await import('../../src/tools/resume-crewmate/ResumeCrewmateTool.ts')
const childPrompt = 'interrupt-child-only'
const resumePrompt = 'resume-the-cut-turn-now'
const LEAD_CUT_AT = 'interruptCrewmate in src/tools/resume-crewmate/interrupt.ts stops the crewmate with CREWMATE_CUT_BY_LEAD (src/engine/tasks/local-agent/crewmateTask.tsx), and the turn\'s cut line words that reason'
const world = await makeWorld('resume-interrupt', [
  { kind: 'hang', deltas: ['CHILD-PARTIAL'], whenSaid: childPrompt },
  { kind: 'text', text: 'CHILD-RESUMED', whenSaid: childPrompt },
  { kind: 'tool_use', name: 'Crewmate', id: 'launch-child', input: { name: 'interrupt-child', description: 'interrupt child', prompt: childPrompt, run_in_background: true, effort: 'high' }, whenSaid: 'parent-launch' },
  { kind: 'text', text: 'PARENT-LAUNCHED', whenSaid: 'parent-launch' },
  { kind: 'tool_use', name: 'ResumeCrewmate', id: 'interrupt-child', input: { to: 'interrupt-child', message: resumePrompt, interrupt: true }, whenSaid: 'parent-interrupt' },
  { kind: 'text', text: 'PARENT-INTERRUPTED', whenSaid: 'parent-interrupt' },
  ...Array.from({ length: 8 }, () => ({ kind: 'text' as const, text: 'PARENT-NOTED' })),
])
const lead = bootLead(world, ['--sovereign'], ['Crewmate', 'ResumeCrewmate'])
const childRequests = (): any[] => world.fixture.messageRequests().filter(request => {
  const text = JSON.stringify((request.body as { messages?: unknown[] }).messages)
  return text.includes(childPrompt) && !text.includes('parent-launch')
}).map(request => request.body)
try {
  const input = ResumeCrewmateTool.inputSchema.parse({ to: 'interrupt-child', message: resumePrompt, interrupt: true })
  assert.equal((input as Record<string, unknown>).interrupt, true, 'interrupt survives tool validation')
  lead.submit('parent-launch')
  await lead.waitFor('child is streaming', () => childRequests().length === 1)
  lead.submit('parent-interrupt')
  await lead.waitFor('interrupt tool settles', () => toolResultOf(world, 'interrupt-child') !== null)
  await lead.waitFor('new turn begins without waiting for the old response', () => childRequests().length >= 2, 15_000)
  const [first, second] = childRequests()
  assert.equal(second.model, LEAD_MODEL)
  assert.equal(second.output_config?.effort, first.output_config?.effort)
  const secondJson = JSON.stringify(second.messages)
  assert.ok(secondJson.includes('CHILD-PARTIAL'), 'interrupted child resume request dropped partial assistant text CHILD-PARTIAL in src/tools/crewmate/resumeCrewmate.ts')
  assert.ok(secondJson.includes('[Request cut off: interrupted by the lead]'), `the crewmate the lead interrupted does not read that the lead cut its turn: ${LEAD_CUT_AT}`)
  assert.ok(!secondJson.includes('[Request interrupted by user'), `the crewmate the lead interrupted is told a user interrupted it: ${LEAD_CUT_AT}`)
  assert.ok(secondJson.includes(resumePrompt), 'interrupted child resume request omitted resume prompt text in src/tools/crewmate/resumeCrewmate.ts')
  await lead.waitFor('resumed child completes', () => userTextsOf(world).some(text => text.includes('<result>CHILD-RESUMED</result>')))
  const cutNotice = userTextsOf(world).find(text => ['<status>interrupted</status>', '<status>killed</status>', 'interrupted by the operator', 'was interrupted by', 'was stopped'].some(words => text.includes(words)))
  assert.equal(cutNotice, undefined, 'the lead is told its own cut as a stop, or as the operator\'s: settleAbortedRun in src/tools/crewmate/crewmateLifecycle.ts speaks no stopped notice for a cut the lead made (crewmateCutByLead)')
  assert.equal(childRequests().length, 2, 'exactly one replacement turn')
  assert.equal(await lead.end(), 0)
  console.log("PASS delta pin 11: typed interrupt, partial replay, same model and effort, one immediate replacement turn; the crewmate reads the lead cut it, and the lead gets no operator's notice")
  const { CREWMATE_INTERRUPT_BY_OPERATOR, CREWMATE_STOP_BY_OPERATOR, crewmateStopReasonOf, crewmateStopStatusWordOf } = await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')
  const { turnCutLine, turnCutOf } = await import('../../src/engine/message-shapes/turnCut.ts')
  const { boardResumeRefusal } = await import('../../src/tools/crewmate/resumeCrewmate.ts')
  const OPERATOR_AT = "the operator's own stop and interrupt keep their words: crewmateStopReasonOf and crewmateStopStatusWordOf in src/engine/tasks/local-agent/crewmateTask.tsx, OPERATOR_CUT_REASONS in src/engine/message-shapes/turnCut.ts"
  for (const reason of [CREWMATE_INTERRUPT_BY_OPERATOR, CREWMATE_STOP_BY_OPERATOR]) {
    assert.equal(turnCutLine(turnCutOf(reason), false), '[Request interrupted by user]', OPERATOR_AT)
    assert.equal(turnCutLine(turnCutOf(reason), true), '[Request interrupted by user for tool use]', OPERATOR_AT)
  }
  assert.equal(crewmateStopReasonOf(CREWMATE_INTERRUPT_BY_OPERATOR), 'interrupted by the operator on its screen', OPERATOR_AT)
  assert.equal(crewmateStopStatusWordOf(CREWMATE_INTERRUPT_BY_OPERATOR), 'interrupted', OPERATOR_AT)
  assert.equal(crewmateStopReasonOf(CREWMATE_STOP_BY_OPERATOR), 'stopped from the crew view', OPERATOR_AT)
  assert.equal(crewmateStopStatusWordOf(CREWMATE_STOP_BY_OPERATOR), undefined, OPERATOR_AT)
  const stoppedBy = (stopReason: string | undefined) => ({ seat: { type: 'local_agent', id: 'seat', agentId: 'seat', status: 'killed', stopReason } })
  for (const reason of [CREWMATE_INTERRUPT_BY_OPERATOR, CREWMATE_STOP_BY_OPERATOR]) {
    for (const cut of [false, true]) assert.equal(boardResumeRefusal('seat', stoppedBy(crewmateStopReasonOf(reason)), cut), 'The crewmate is held; the lead can resume it.', 'a crewmate the operator stopped or interrupted stays held on every road: boardResumeRefusal in src/tools/crewmate/resumeCrewmate.ts')
  }
  console.log("PASS guard: the operator's own stop and interrupt keep today's words, and a crewmate he stopped or interrupted stays held")
} finally {
  await lead.terminate()
  await world.fixture.close()
  rmSync(world.dir, { recursive: true, force: true })
}
