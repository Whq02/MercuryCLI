#!/usr/bin/env bun
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { BoardModule, BoardReceipt } from '../../src/crew/board/contracts.ts'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import type { Frame } from '../lib/rows.ts'
import { hostRunner } from '../lib/runnerHost.ts'
import { closeWorld, DIST, findFiles, LEAD_GATE, LEAD_MODEL, makeTally, makeWorld, NODE, record, sleep, toolResultOf, TURN_MS } from './crew-world.ts'

if (process.env.MERCURY_CONFIG_DIR) process.env.TMPDIR = process.env.MERCURY_CONFIG_DIR
const tally = makeTally('prove-board-urgent-post')
const POST_AT = 'the post branch of call and urgentSeats in src/crew/board/implementation.ts'
const CUT_AT = 'swarmInterrupt in src/crew/board/seam.ts and interruptCrewmate in src/tools/resume-crewmate/interrupt.ts'
const RESUME_AT = 'resumeCrewmateBackground and boardResumeRefusal in src/tools/crewmate/resumeCrewmate.ts'
const NOTICE_AT = 'settleAbortedRun in src/tools/crewmate/crewmateLifecycle.ts'

const seat = (gate: string): { model: string; gate: string } => ({ model: `claude-${gate}`, gate })
const CUT = seat('opus-4-6')
const FIN = seat('sonnet-4-5')
const STOP = seat('haiku-4-5')
const HOLD = seat('sonnet-4-6')
const PAUSER = seat('opus-4-5')
const STOPME = seat('opus-4-7')
const URGENT = 'CUTNOW-Q7'
const SEATCALL = 'SEATCALL-K3'
const ALLCALL = 'ALLCALL-M2'
const TEAMCALL = 'TEAMCALL-P4'
const BADCALL = 'BADCALL-R6'
const PAUSECALL = 'PAUSECALL-T8'
const RESUMEWORD = 'RESUMEWORD-V9'
const SETTLEPAUSE = 'SETTLEPAUSE-W2'
const SETTLESTOP = 'SETTLESTOP-X4'
const LEAD_ONLY = 'Only the lead interrupts a seat; post without urgent and it reads this at its next boundary.'
const NAMED_ONLY = 'An urgent post names each seat it cuts; @all and a team label are refused, so one post cannot cut a whole crew.'
const PAUSED = 'The operator has paused it, and an urgent post does not lift a pause; it reads this post at its next boundary once the operator lets it go.'
const OUTSIDE = 'Files must be exact paths relative to the task repository.'
const CUT_THEN_PAUSED = 'Its turn was cut, but its next turn could not start: The operator pause is still in force.'
const LEAD_CUT_LINE = /\[Request cut off(?: during tool use)?: interrupted by the lead's urgent post\]/
const LEAD_INTERRUPT_LINE = /\[Request cut off(?: during tool use)?: interrupted by the lead\]/
const USER_CUT_WORDS = ['[Request interrupted by user', 'Interrupted by user']
const OPERATOR_STOP_SUMMARY = 'Crewmate "Seat stopper" was stopped from the crew view — no file writes landed — its work is kept; resume it from the crew view (r on its row) or by ResumeCrewmate to its id'

const lead = (said: string, turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, model: LEAD_MODEL, whenModel: LEAD_GATE, whenSaid: said }) as ScriptedTurn
const crew = (who: { model: string; gate: string }, turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, model: who.model, whenModel: who.gate }) as ScriptedTurn
const launch = (name: string, who: { model: string }, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ name, description: `Seat ${name}`, prompt: `${name}-brief: do the work you are given.`, crewmate_type: 'mercury-crew', run_in_background: true, model: who.model, ...extra })
const urgent = (clientOpId: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ op: 'post', kind: 'ask', clientOpId, text, urgent: true, ...extra })
const sleepFor = (id: string, seconds: number): Record<string, unknown> => ({ kind: 'tool_use', name: 'Bash', id, input: { command: `sleep ${seconds}`, timeout: 600_000, description: 'a long wait' } })

const script: ScriptedTurn[] = [
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-cutme', input: launch('cutme', CUT, { team: 'squad' }) }),
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-finished', input: launch('finished', FIN) }),
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-stopper', input: launch('stopper', STOP) }),
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-holder', input: launch('holder', HOLD) }),
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-pauser', input: launch('pauser', PAUSER) }),
  lead('launch-the-seats', { kind: 'tool_use', name: 'Crewmate', id: 'launch-stopme', input: launch('stopme', STOPME) }),
  lead('launch-the-seats', { kind: 'text', text: 'LAUNCHED' }),
  lead('urgent-refusals', { kind: 'tool_use', name: 'CrewBoard', id: 'all-call', input: urgent('all-call', `@all ${ALLCALL} stop now`) }),
  lead('urgent-refusals', { kind: 'tool_use', name: 'CrewBoard', id: 'team-call', input: urgent('team-call', `@squad ${TEAMCALL} stop now`) }),
  lead('urgent-refusals', { kind: 'tool_use', name: 'CrewBoard', id: 'bad-call', input: urgent('bad-call', `@holder ${BADCALL} stop now`, { files: ['/etc/hosts'] }) }),
  lead('urgent-refusals', { kind: 'text', text: 'REFUSALS-DONE' }),
  lead('urgent-now', { kind: 'tool_use', name: 'CrewBoard', id: 'urgent-now', input: urgent('urgent-now', `@cutme @finished @stopper ${URGENT} drop what you are doing and read this`) }),
  lead('urgent-now', { kind: 'text', text: 'URGENT-SENT' }),
  lead('settle-pause', { kind: 'tool_use', name: 'CrewBoard', id: 'settle-pause', input: urgent('settle-pause', `@pauser ${SETTLEPAUSE} stop now`) }),
  lead('settle-pause', { kind: 'text', text: 'SETTLE-PAUSE-SENT' }),
  lead('settle-stop', { kind: 'tool_use', name: 'CrewBoard', id: 'settle-stop', input: urgent('settle-stop', `@stopme ${SETTLESTOP} stop now`) }),
  lead('settle-stop', { kind: 'text', text: 'SETTLE-STOP-SENT' }),
  lead('pause-scene', { kind: 'paced_tool_use', preDeltas: Array.from({ length: 40 }, (_, i) => (i === 0 ? 'Posting' : '.')), gapMs: 100, tools: [{ name: 'CrewBoard', id: 'pause-call', input: urgent('pause-call', `@holder ${PAUSECALL} stop now`) }] }),
  lead('pause-scene', { kind: 'text', text: 'PAUSE-SENT' }),
  lead('resume-scene', { kind: 'tool_use', name: 'ResumeCrewmate', id: 'resume-holder', input: { to: 'holder', message: `${RESUMEWORD} change course now`, interrupt: true } }),
  lead('resume-scene', { kind: 'text', text: 'RESUME-SENT' }),
  crew(CUT, sleepFor('cutme-sleep', 591)),
  crew(CUT, { whenBody: URGENT, kind: 'tool_use', name: 'Bash', id: 'cutme-after', input: { command: 'echo after-the-cut', description: 'one step after the cut' } }),
  crew(CUT, { whenBody: URGENT, kind: 'text', text: 'CUTME-DONE' }),
  crew(FIN, { kind: 'tool_use', name: 'CrewBoard', id: 'seat-call', input: urgent('seat-call', `@cutme ${SEATCALL} stop now`) }),
  crew(FIN, { kind: 'text', text: 'FIN-DONE' }),
  crew(FIN, { whenBody: URGENT, kind: 'text', text: 'FIN-WOKEN' }),
  crew(STOP, sleepFor('stopper-sleep', 592)),
  crew(STOP, { whenBody: URGENT, kind: 'text', text: 'STOPPER-WOKEN' }),
  crew(HOLD, sleepFor('holder-sleep', 593)),
  crew(HOLD, { whenBody: RESUMEWORD, kind: 'text', text: 'HOLDER-DONE' }),
  crew(HOLD, { whenBody: PAUSECALL, kind: 'text', text: 'HOLDER-READ-THE-HELD-POST' }),
  crew(PAUSER, sleepFor('pauser-sleep', 594)),
  crew(PAUSER, { whenBody: SETTLEPAUSE, kind: 'text', text: 'PAUSER-RAN' }),
  crew(STOPME, sleepFor('stopme-sleep', 595)),
  crew(STOPME, { whenBody: SETTLESTOP, kind: 'text', text: 'STOPME-DONE' }),
  ...Array.from({ length: 30 }, () => ({ kind: 'text', text: 'LEAD-NOTED', model: LEAD_MODEL, whenModel: LEAD_GATE }) as ScriptedTurn),
]

type Request = { body: { model?: string; messages?: Array<{ role: string; content: unknown }> } }
type Event = { eventId: string; seq: number; kind: string; text?: string; createdAt: string; authorName?: string; author: { agentId: string }; lifecycle?: { kind?: string } }
type Receipt = Extract<BoardReceipt, { ok: true }>

const world = await makeWorld('board-urgent-post', script)
const frames: Frame[] = []
let rowsOut = ''
let leadErr = ''
const host = hostRunner({
  node: NODE,
  dist: DIST,
  argv: ['--model', LEAD_MODEL, '--allowed-tools', 'Crewmate', 'CrewBoard', 'ResumeCrewmate', 'Bash', '--mode', 'sovereign'],
  cwd: world.project,
  env: world.env as Record<string, string | undefined>,
  home: world.env.MERCURY_CONFIG_DIR ?? world.project,
  raw: text => {
    rowsOut += text
  },
  onRow: frame => frames.push(frame),
})
host.child.stderr!.on('data', (chunk: Buffer) => {
  leadErr += chunk.toString('utf8')
})
void host.initialize().catch(() => undefined)
const wire = host.peer
let leadDone = false
const leadExited = new Promise<number | null>(resolveExit => host.child.on('close', code => {
  leadDone = true
  resolveExit(code)
}))
const submit = (row: Record<string, unknown>): void => {
  void wire.request('queue/add', row as never, { deadlineMs: TURN_MS }).catch(() => undefined)
}
const waitFor = async (label: string, test: () => boolean, timeoutMs = 30_000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (!test()) {
    if (leadDone || Date.now() >= deadline) {
      console.log(`  [WAIT TIMEOUT] ${label}\n--- rows tail ---\n${rowsOut.slice(-1200)}\n--- stderr tail ---\n${leadErr.slice(-800)}`)
      return false
    }
    await sleep(25)
  }
  return true
}
const terminate = async (): Promise<void> => {
  host.child.kill('SIGTERM')
  await Promise.race([leadExited, sleep(60_000)])
  if (!leadDone) host.child.kill('SIGKILL')
  host.peer.close('the proof ended')
}
const requestsOf = (gate: string): Request[] => (world.fixture.messageRequests() as Request[]).filter(request => (request.body.model ?? '').includes(gate))
const bodyOf = (request: Request | undefined): string => JSON.stringify(request?.body.messages ?? [])
const lastUserOf = (request: Request | undefined): string => {
  const last = request?.body.messages?.at(-1)
  return last?.role === 'user' ? JSON.stringify(last.content) : ''
}
const times = (text: string, part: string): number => text.split(part).length - 1
const called = (id: string): boolean => frames.some(frame => frame.type === 'tool_call' && frame.call_id === id)
const answered = (id: string): Receipt | { ok: false; reason: string } | null => {
  const row = frames.find(frame => frame.type === 'tool_result' && frame.call_id === id)
  if (row === undefined) return null
  try { return JSON.parse(String(row.output)) as Receipt } catch { return { ok: false, reason: String(row.output) } }
}
const soon = async (test: () => boolean, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (test()) return true
    await sleep(2)
  }
  return false
}
const boardRows = <T>(sql: string, ...values: string[]): T[] => {
  const path = findFiles(world.config, 'board.sqlite')[0]
  if (path === undefined) return []
  const db = new Database(path, { readonly: true })
  try { return db.query(sql).all(...values) as T[] } finally { db.close() }
}
const events = (): Event[] => boardRows<{ record: string }>('SELECT record FROM events ORDER BY seq').map(row => JSON.parse(row.record) as Event)
const agentOf = (name: string): string => boardRows<{ agent: string }>('SELECT agent FROM members WHERE name = ?', name)[0]?.agent ?? `(no seat ${name})`
const deliveryOf = (agent: string, event: string): string => boardRows<{ state: string }>('SELECT state FROM deliveries WHERE recipient = ? AND event = ?', agent, event)[0]?.state ?? 'none'
const receiptOf = (id: string): Receipt | { ok: false; reason: string } | null => {
  const result = toolResultOf(world, id)
  if (result === null) return null
  try { return JSON.parse(result.text) as Receipt } catch { return { ok: false, reason: result.text } }
}
const firstRequestAfter = async (gate: string, before: number, timeoutMs: number): Promise<number | null> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (requestsOf(gate).length > before) return Date.now()
    await sleep(5)
  }
  return null
}
const gateFacts = async (): Promise<{ paused: boolean; parked: number } | null> => {
  const facts = (await wire.request('session/facts', {}, { deadlineMs: 15_000 }).catch(() => null)) as { pause_gate?: { paused: boolean; parked: number } } | null
  return facts?.pause_gate ?? null
}
const pauseGate = (paused: boolean): Promise<unknown> => wire.request('session/pause_gate', { paused }, { deadlineMs: 10_000 }).catch(() => null)
const leadBodies = (): string[] => requestsOf(LEAD_GATE).map(bodyOf)
const interruptedNoticeOf = (name: string): boolean => leadBodies().some(body => (body.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? []).some(block => block.includes(`Seat ${name}`) && block.includes('<status>interrupted</status>')))
const noticesFor = (name: string): string[] => [...new Set(leadBodies().flatMap(body => body.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? []).filter(block => block.includes(`Seat ${name}`)))]
const summaryOf = (block: string): string => JSON.parse(`"${/<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? ''}"`) as string

try {
  tally.section('§0 the scene: four seats; cutme, stopper and holder inside a long Bash, finished done after its own urgent post, stopper stopped by the operator')
  submit({ type: 'prompt', content: 'launch-the-seats' })
  const started = await waitFor('the five long Bash calls never started', () => ['cutme-sleep', 'stopper-sleep', 'holder-sleep', 'pauser-sleep', 'stopme-sleep'].every(called), TURN_MS)
  const finishedDone = await waitFor('finished never finished', () => events().some(event => event.authorName === 'finished' && event.lifecycle?.kind === 'done'), TURN_MS)
  const stop = (await wire.request('agent/stop', { agent_id: agentOf('stopper') }, { deadlineMs: 10_000 }).catch((error: unknown) => ({ refused: String(error) }))) as Record<string, unknown>
  const stopperStopped = await waitFor('stopper never settled after its stop', () => events().some(event => event.authorName === 'stopper' && event.kind === 'notice'))
  tally.check('the scene stands: three seats inside a long Bash, finished done, stopper stopped by the operator', started && finishedDone && stop.receipt === 'applied' && stopperStopped, JSON.stringify({ started, finishedDone, stop, stopperStopped }))
  const seatCall = toolResultOf(world, 'seat-call')
  tally.check('a seat\'s own urgent post is refused with the lead-only sentence, and nothing lands on the board', seatCall?.text.includes(LEAD_ONLY) === true && !events().some(event => event.text?.includes(SEATCALL)), `${seatCall?.text.slice(0, 200)} — ${POST_AT} must refuse urgent from any principal but main before it posts`)

  tally.section('§1 a post that fails cuts nobody: @all, a team label and a post the store refuses')
  submit({ type: 'prompt', content: 'urgent-refusals' })
  await waitFor('the lead never made its three refused posts', () => toolResultOf(world, 'bad-call') !== null, TURN_MS)
  const all = receiptOf('all-call')
  const team = receiptOf('team-call')
  const bad = receiptOf('bad-call')
  tally.check('@all is refused: one post cannot cut a whole crew', all?.ok === false && all.reason === NAMED_ONLY, `${JSON.stringify(all)} — ${POST_AT}`)
  tally.check('a team label is refused the same way', team?.ok === false && team.reason === NAMED_ONLY, `${JSON.stringify(team)} — ${POST_AT}`)
  tally.check('an urgent post the store refuses is refused with the store\'s sentence', bad?.ok === false && bad.reason === OUTSIDE, `${JSON.stringify(bad)} — ${POST_AT} must post first and cut only on a receipt that is ok`)
  tally.check('none of the three landed on the board', !events().some(event => [ALLCALL, TEAMCALL, BADCALL].some(word => event.text?.includes(word))), JSON.stringify(events().map(event => event.text?.slice(0, 40))))
  await sleep(1_000)
  tally.check('nobody was cut: holder and cutme are still inside their Bash, each with one request and no interrupted notice', requestsOf(HOLD.gate).length === 1 && requestsOf(CUT.gate).length === 1 && !interruptedNoticeOf('holder') && !interruptedNoticeOf('cutme'), JSON.stringify({ holder: requestsOf(HOLD.gate).length, cutme: requestsOf(CUT.gate).length }))

  tally.section('§2 the urgent post to a running, a finished and a stopped seat: it lands, then the running one is cut')
  const before = { cut: requestsOf(CUT.gate).length, fin: requestsOf(FIN.gate).length, stop: requestsOf(STOP.gate).length }
  submit({ type: 'prompt', content: 'urgent-now' })
  const landed = await waitFor('the urgent post never landed', () => events().some(event => event.text?.includes(URGENT)), TURN_MS)
  const post = events().find(event => event.text?.includes(URGENT))
  const seenAt = landed ? await firstRequestAfter(CUT.gate, before.cut, 30_000) : null
  const latencyMs = seenAt === null || post === undefined ? null : seenAt - Date.parse(post.createdAt)
  await waitFor('the lead never read its receipt', () => toolResultOf(world, 'urgent-now') !== null, TURN_MS)
  const receipt = receiptOf('urgent-now')
  const done = await waitFor('cutme never finished the turn the cut gave it', () => events().some(event => event.authorName === 'cutme' && post !== undefined && event.seq > post.seq && event.lifecycle?.kind === 'done'), TURN_MS)
  await waitFor('finished was never woken by the post', () => requestsOf(FIN.gate).length > before.fin, 30_000)
  await sleep(3_000)
  const ok = receipt?.ok === true ? receipt : undefined
  console.log(`  receipt: ${JSON.stringify(receipt)}`)
  console.log(`  the post's write to the cut seat's next request: ${latencyMs === null ? 'never' : `${latencyMs} ms`}`)
  tally.check('the receipt names who was interrupted: cutme alone', JSON.stringify(ok?.interrupted) === JSON.stringify(['cutme']) && ok?.notInterrupted === undefined, `${JSON.stringify(receipt)} — ${POST_AT}`)
  const cutNotice = events().find(event => event.authorName === 'cutme' && event.kind === 'notice' && post !== undefined && event.seq > post.seq)
  const cutNotices = noticesFor('cutme')
  tally.check('the lead is told of the cut by its receipt alone: no notice that cutme was interrupted or stopped, and the board\'s first notice from cutme after the post ends the turn the cut gave it', post !== undefined && cutNotice?.lifecycle?.kind === 'done' && cutNotices.every(block => block.includes('<status>completed</status>') && !block.includes('interrupted')), `${JSON.stringify({ board: cutNotice?.lifecycle?.kind, lead: cutNotices.map(summaryOf) })} — ${NOTICE_AT} must speak no notice for a seat the lead's urgent post cut (abort reason CREWMATE_CUT_BY_LEAD_POST): it runs on with the post`)
  const cutRows = frames.filter(frame => frame.type === 'task' && frame.state === 'ended' && frame.task_id === agentOf('cutme'))
  tally.check('the rows feed says nothing untrue of the cut: no ended row for cutme but the end of the turn the cut gave it, and that one says completed', cutRows.length <= 1 && cutRows.every(row => row.status === 'completed' && !String(row.summary).includes('interrupted')), `${JSON.stringify(cutRows.map(row => ({ status: row.status, summary: String(row.summary).slice(0, 140) })))} — ${NOTICE_AT}: a notice spoken for the cut becomes an ended row (emitTaskNotificationFrames in src/daemon/runner/inputDoor.ts)`)
  tally.check('the post lands first, then the cut', post !== undefined && cutNotice !== undefined && cutNotice.seq > post.seq, `${JSON.stringify({ post: post?.seq, cutNotice: cutNotice?.seq, told: interruptedNoticeOf('cutme') })} — ${CUT_AT}`)
  const cutRequests = requestsOf(CUT.gate).slice(before.cut)
  const mark = `crew-board-event:${post?.eventId ?? 'none'}`
  tally.check('the cut seat\'s next request opens with the post: its last user message holds the board packet with the post', lastUserOf(cutRequests[0]).includes(URGENT) && lastUserOf(cutRequests[0]).includes(mark), `${lastUserOf(cutRequests[0]).slice(0, 300)} — ${CUT_AT}, ${RESUME_AT} (the continuation is a queued_command with boardEventIds)`)
  tally.check('the cut seat\'s next request says the lead\'s urgent post cut its turn, and no user did', LEAD_CUT_LINE.test(bodyOf(cutRequests[0])) && !USER_CUT_WORDS.some(words => bodyOf(cutRequests[0]).includes(words)), `${LEAD_CUT_LINE.exec(bodyOf(cutRequests[0]))?.[0] ?? 'no cut line naming the lead\'s urgent post'}; ${JSON.stringify(USER_CUT_WORDS.flatMap(words => { const body = bodyOf(cutRequests[0]); const at = body.indexOf(words); return at < 0 ? [] : [body.slice(Math.max(0, at - 240), at + 160)] }))} — interruptCrewmate in src/tools/resume-crewmate/interrupt.ts must stop a seat the urgent post cuts with CREWMATE_CUT_BY_LEAD_POST, whose words the cut line carries (turnCutLine in src/engine/message-shapes/turnCut.ts)`)
  tally.check('it holds the post once, in that request and in the next one of the same turn', cutRequests.length >= 2 && cutRequests.slice(0, 2).every(request => times(bodyOf(request), mark) === 1), JSON.stringify(cutRequests.map(request => times(bodyOf(request), mark))))
  tally.check('one cut gives one turn: no further request from cutme after that turn ends', done && cutRequests.length === 2, `${cutRequests.length} requests after the post — a second turn means the post woke it again; the presented mark in swarmPresented (src/crew/board/seam.ts) must consume it`)
  tally.check('the post is marked presented for cutme', post !== undefined && deliveryOf(agentOf('cutme'), post.eventId) === 'presented', `${post === undefined ? 'no post' : deliveryOf(agentOf('cutme'), post.eventId)} — ${RESUME_AT}`)
  const finRequests = requestsOf(FIN.gate).slice(before.fin)
  tally.check('a finished seat is woken as any post wakes it, holds the post once, and is not in interrupted', finRequests.length === 1 && times(bodyOf(finRequests[0]), mark) === 1 && ok?.reach?.wakes.includes('finished') === true && ok.interrupted?.includes('finished') !== true, `${JSON.stringify({ fin: finRequests.length, reach: ok?.reach })} — ${POST_AT}`)
  const stopperNotices = noticesFor('stopper')
  tally.check('the operator\'s own stop keeps today\'s words: the lead is told stopper was stopped from the crew view, and where to resume it', stopperNotices.length === 1 && summaryOf(stopperNotices[0]!) === OPERATOR_STOP_SUMMARY && stopperNotices[0]!.includes('<status>killed</status>'), `${JSON.stringify(stopperNotices.map(summaryOf))} — crewmateStopReasonOf in src/engine/tasks/local-agent/crewmateTask.tsx and ${NOTICE_AT}`)
  tally.check('a stopped seat stays held: named in reach.held, no request after the post', requestsOf(STOP.gate).length === before.stop && ok?.reach?.held.includes('stopper') === true && ok.interrupted?.includes('stopper') !== true, `${JSON.stringify({ stopper: requestsOf(STOP.gate).length - before.stop, reach: ok?.reach })} — ${CUT_AT} must cut only a running seat`)

  tally.section('§2b the operator pauses while the cut settles: the seat stays cut and held, and the receipt says so')
  submit({ type: 'prompt', content: 'settle-pause' })
  const pauseLanded = await soon(() => events().some(event => event.text?.includes(SETTLEPAUSE)), TURN_MS)
  await pauseGate(true)
  await waitFor('the lead never answered the post made under the pause', () => answered('settle-pause') !== null, 30_000)
  const underPause = answered('settle-pause')
  await sleep(2_000)
  const pauserHeld = requestsOf(PAUSER.gate).length === 1
  await pauseGate(false)
  await sleep(3_000)
  const pauseOk = underPause?.ok === true ? underPause : undefined
  tally.check('the post lands and the receipt says pauser was cut but not resumed, in the pause\'s own sentence', pauseLanded && JSON.stringify(pauseOk?.interrupted) === '[]' && JSON.stringify(pauseOk?.notInterrupted) === JSON.stringify([{ seat: 'pauser', reason: CUT_THEN_PAUSED }]), `${JSON.stringify(underPause)} — ${RESUME_AT} must refuse the cut seat's resume while the pause holds`)
  tally.check('pauser stays held, under the pause and after it is lifted: no request since its Bash', pauserHeld && requestsOf(PAUSER.gate).length === 1, `${requestsOf(PAUSER.gate).length} pauser requests`)

  tally.section('§2c the operator stops a seat while its cut settles: what it does')
  submit({ type: 'prompt', content: 'settle-stop' })
  const stopLanded = await soon(() => events().some(event => event.text?.includes(SETTLESTOP)), TURN_MS)
  const operatorStop = wire.request('agent/stop', { agent_id: agentOf('stopme') }, { deadlineMs: 10_000 }).then(answer => JSON.stringify(answer), (error: unknown) => `refused: ${error instanceof Error ? error.message : String(error)}`)
  await waitFor('the lead never answered the post the operator stopped into', () => toolResultOf(world, 'settle-stop') !== null, TURN_MS)
  const intoStop = receiptOf('settle-stop')
  const stopAnswer = await operatorStop
  const cameBack = await soon(() => requestsOf(STOPME.gate).length > 1, 10_000)
  const stopOk = intoStop?.ok === true ? intoStop : undefined
  console.log(`  the operator's stop answered: ${stopAnswer}; stopme ${cameBack ? 'came back with the post' : 'stayed stopped'}; receipt: ${JSON.stringify(intoStop)}`)
  tally.check('the receipt tells the truth about stopme: in interrupted exactly when it came back with the post', stopLanded && stopOk !== undefined && (cameBack ? JSON.stringify(stopOk.interrupted) === JSON.stringify(['stopme']) && lastUserOf(requestsOf(STOPME.gate)[1]).includes(SETTLESTOP) : stopOk.notInterrupted?.[0]?.seat === 'stopme'), `${JSON.stringify({ cameBack, intoStop })} — ${CUT_AT}`)

  tally.section('§3 a paused seat stays held: the operator pauses while the lead\'s urgent post is on its way, and lets the lead alone go on')
  const leadBefore = requestsOf(LEAD_GATE).length
  submit({ type: 'prompt', content: 'pause-scene' })
  await waitFor('the lead never began its paced answer', () => requestsOf(LEAD_GATE).slice(leadBefore).some(request => bodyOf(request).includes('pause-scene')), TURN_MS)
  await pauseGate(true)
  let parked = false
  for (const until = Date.now() + 20_000; Date.now() < until && !parked;) {
    parked = called('pause-call') && ((await gateFacts())?.parked ?? 0) >= 1
    if (!parked) await sleep(100)
  }
  submit({ type: 'note', to: 'main', content: 'The lead alone may go on.' })
  await waitFor('the lead never read its paused-seat receipt', () => toolResultOf(world, 'pause-call') !== null, 20_000)
  const paused = receiptOf('pause-call')
  await sleep(1_000)
  const heldOk = paused?.ok === true ? paused : undefined
  tally.check('the lead\'s urgent post parked at the closed gate before it ran', parked, 'the CrewBoard call must park in parkBeforeTool (src/engine/loop/pauseGate.ts) while the gate is closed')
  tally.check('the post lands, and the receipt says holder was not interrupted, with the pause\'s sentence', heldOk !== undefined && JSON.stringify(heldOk.interrupted) === '[]' && JSON.stringify(heldOk.notInterrupted) === JSON.stringify([{ seat: 'holder', reason: PAUSED }]), `${JSON.stringify(paused)} — ${CUT_AT} must leave a seat the operator pause holds`)
  tally.check('holder was not cut: still inside its Bash, one request, no interrupted notice', requestsOf(HOLD.gate).length === 1 && !interruptedNoticeOf('holder'), `${requestsOf(HOLD.gate).length} holder requests`)
  await pauseGate(false)

  tally.section('§4 ResumeCrewmate with interrupt goes through the same function, under the lead\'s own reason')
  submit({ type: 'prompt', content: 'resume-scene' })
  await waitFor('ResumeCrewmate never answered', () => toolResultOf(world, 'resume-holder') !== null, TURN_MS)
  const resumed = toolResultOf(world, 'resume-holder')
  await waitFor('holder never sent its next request', () => requestsOf(HOLD.gate).length >= 2, 30_000)
  const holderNext = requestsOf(HOLD.gate)[1]
  const pausePost = events().find(event => event.text?.includes(PAUSECALL))
  const heldMark = `crew-board-event:${pausePost?.eventId ?? 'none'}`
  await waitFor('the post holder was held from never reached it', () => requestsOf(HOLD.gate).some(request => bodyOf(request).includes(heldMark)), 30_000)
  tally.check('its answer is today\'s: the seat had stopped, was resumed in the background with the message, and its completion comes to the lead', resumed?.isError === false && /^Crewmate holder \(id [a-z0-9]+\) had stopped; it was resumed in the background with your message, and its completion notice will come to you\. Output file: /.test(resumed.text), `${resumed?.text.slice(0, 300)} — ResumeCrewmateTool.ts`)
  tally.check('holder\'s next request says the lead cut its turn, and no user did, with the message as its next turn', LEAD_INTERRUPT_LINE.test(bodyOf(holderNext)) && !USER_CUT_WORDS.some(words => bodyOf(holderNext).includes(words)) && lastUserOf(holderNext).includes(RESUMEWORD), `${LEAD_INTERRUPT_LINE.exec(bodyOf(holderNext))?.[0] ?? 'no cut line naming the lead'}; ${lastUserOf(holderNext).slice(0, 300)} — interruptCrewmate in src/tools/resume-crewmate/interrupt.ts must stop a seat ResumeCrewmate interrupts with CREWMATE_CUT_BY_LEAD`)
  const reached = requestsOf(HOLD.gate).find(request => bodyOf(request).includes(heldMark))
  tally.check('the post holder was held from reaches it, once, after the operator let it go', pausePost !== undefined && reached !== undefined && times(bodyOf(reached), heldMark) === 1, `${pausePost === undefined ? 'no post' : times(bodyOf(reached), heldMark)} times`)
  tally.check('the lead is told of its own interrupt by the tool\'s answer alone: no notice that holder was interrupted or stopped', !interruptedNoticeOf('holder') && noticesFor('holder').every(block => !block.includes('<status>killed</status>') && !block.includes('interrupted by')), `${JSON.stringify(noticesFor('holder').map(summaryOf))} — ${NOTICE_AT} must speak no notice for a seat the lead interrupted itself (crewmateCutByLead)`)
  record('requests.json', JSON.stringify({ cutme: requestsOf(CUT.gate).map(lastUserOf), finished: requestsOf(FIN.gate).map(lastUserOf), holder: requestsOf(HOLD.gate).map(lastUserOf), latencyMs }, null, 2))
} catch (error) {
  tally.check('the scenes ran to their end', false, error instanceof Error ? error.message : String(error))
} finally {
  await terminate()
  await closeWorld(world)
}

tally.section('§5 a stop refused for one of two named seats: the receipt says who was cut and who was not, in the stop\'s own words (the built sidecar; a host whose stop of beta is refused)')
{
  const { unsettledWords, CREWMATE_STOP_SETTLE_MS } = await import('../../src/crew/agents/operatorStop.ts')
  const sidecar = createRequire(import.meta.url)(join(dirname(DIST), 'crew-board.mjs')) as BoardModule
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'urgent-sidecar-'))
  const sid = 'urgent-sidecar-session'
  const store = sidecar.open(join(scratch, 'board.sqlite'), sid)
  try {
    const principal = (agentId: string, name: string) => ({ author: { sessionId: sid, agentId, executionId: `x-${agentId}` }, name })
    const main = principal('main', 'main')
    for (const each of [main, principal('a-alpha', 'alpha'), principal('a-beta', 'beta')]) store.enroll(each)
    const refusal = unsettledWords('beta', CREWMATE_STOP_SETTLE_MS)
    const asked: string[][] = []
    const tool = sidecar.tool({
      buildTool: ((definition: unknown) => definition) as never,
      principal: () => main,
      paused: () => false,
      observedOf: async () => [],
      interrupt: async agents => {
        asked.push([...agents])
        return agents.map(agent => (agent === 'a-beta' ? { agent, reason: refusal } : { agent }))
      },
    }, () => store)
    const call = tool.call as unknown as (input: Record<string, unknown>, context: unknown, canUseTool: unknown, parent: unknown) => Promise<{ data: BoardReceipt }>
    const { data } = await call({ op: 'post', kind: 'ask', clientOpId: 'two-seats', text: '@alpha @beta TWO-SEATS stop now', urgent: true }, { options: {} }, async () => ({ behavior: 'allow' }), { requestId: 'req-two' })
    const two = data.ok ? data : undefined
    tally.check('the host is asked to cut both named seats, once', JSON.stringify(asked) === JSON.stringify([['a-alpha', 'a-beta']]), `${JSON.stringify(asked)} — ${POST_AT}`)
    tally.check('the receipt says alpha was cut and beta was not, with the stop\'s own sentence', JSON.stringify(two?.interrupted) === JSON.stringify(['alpha']) && JSON.stringify(two?.notInterrupted) === JSON.stringify([{ seat: 'beta', reason: refusal }]), `${JSON.stringify(data)} — ${POST_AT}`)
    const again = await call({ op: 'post', kind: 'ask', clientOpId: 'two-seats', text: '@alpha @beta TWO-SEATS stop now', urgent: true }, { options: {} }, async () => ({ behavior: 'allow' }), { requestId: 'req-two-again' })
    tally.check('a retry of the same post (its replay) cuts nobody again', again.data.ok === true && again.data.replay === true && asked.length === 1, `${JSON.stringify(again.data)} asked ${asked.length} times`)
  } finally {
    store.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}

tally.section('§6 the cut lets through only the stop it wrote: any other stop still holds the seat')
{
  ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
  const { boardResumeRefusal } = await import('../../src/tools/crewmate/resumeCrewmate.ts')
  const { CREWMATE_INTERRUPTED_WORDS, CREWMATE_STOPPED_WHILE_PAUSED, crewmateStopReasonOf, CREWMATE_STOP_BY_OPERATOR, CREWMATE_CUT_BY_LEAD_POST } = (await import('../../src/engine/tasks/local-agent/crewmateTask.tsx')) as typeof import('../../src/engine/tasks/local-agent/crewmateTask.tsx') & { CREWMATE_CUT_BY_LEAD_POST?: string }
  const task = (extra: Record<string, unknown>) => ({ reader: { type: 'local_agent', id: 'reader', agentId: 'reader', status: 'killed', ...extra } })
  const cutOwn = task({ stopReason: crewmateStopReasonOf(CREWMATE_CUT_BY_LEAD_POST) })
  tally.check('a seat its own cut stopped resumes on the cut\'s road, and on no other', boardResumeRefusal('reader', cutOwn, true) === null && boardResumeRefusal('reader', cutOwn) !== null, `${boardResumeRefusal('reader', cutOwn, true)} — ${RESUME_AT}`)
  const others = [crewmateStopReasonOf(CREWMATE_STOP_BY_OPERATOR), CREWMATE_INTERRUPTED_WORDS, CREWMATE_STOPPED_WHILE_PAUSED, undefined]
  tally.check('a seat the operator stopped, interrupted on its screen, stopped while paused, or killed with no reason stays held even on the cut\'s road', others.every(stopReason => boardResumeRefusal('reader', task(stopReason === undefined ? {} : { stopReason }), true) !== null), `${JSON.stringify(others.map(stopReason => boardResumeRefusal('reader', task(stopReason === undefined ? {} : { stopReason }), true)))} — ${RESUME_AT}`)
  tally.check('a paused row and a pending task stay held on the cut\'s road', boardResumeRefusal('reader', task({ status: 'failed', stopReason: CREWMATE_INTERRUPTED_WORDS, paused: { why: 'provider busy' } }), true) !== null && boardResumeRefusal('reader', task({ status: 'pending' }), true) !== null, RESUME_AT)
}

tally.finish()
