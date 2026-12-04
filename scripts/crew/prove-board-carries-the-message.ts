#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { open } from '../../src/crew/board/store.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf, userTextsOf } from './crew-world.ts'

const SEAT_MODEL = 'claude-opus-4-6'
const OTHER_MODEL = 'claude-sonnet-4-5'
const tally = makeTally('prove-board-carries-the-message')
const TOOL = 'the CrewBoard tool in src/crew/board/implementation.ts'
const TOOLS = ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate']

type WireTool = { name?: string; description?: string }
type WireBody = { model?: string; tools?: WireTool[]; messages?: unknown[] }
type World = Awaited<ReturnType<typeof makeWorld>>
type Row = { payload?: { kind?: string; metaKind?: string; fields?: { operation?: string; mode?: string; content?: unknown } } }
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const seat = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: SEAT_MODEL }) as ScriptedTurn
const other = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'sonnet-4-5', model: OTHER_MODEL }) as ScriptedTurn
const idle = (): ScriptedTurn[] => Array.from({ length: 12 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' }))
const bodiesOf = (world: World, model: string): WireBody[] => world.fixture.messageRequests().map(request => request.body as WireBody).filter(body => body?.model === model)
const said = (body: WireBody | undefined): string => JSON.stringify(body?.messages ?? [])
const holding = (world: World, model: string, words: string): WireBody | undefined => bodiesOf(world, model).find(body => said(body).includes(words))
const answered = (world: World, id: string): string => toolResultOf(world, id)?.text.slice(0, 300) ?? 'no result reached the model'
const landed = (world: World, id: string): boolean => {
  const result = toolResultOf(world, id)
  return result !== null && !result.isError && result.text.includes('"ok":true')
}
const LONG = `LONG-HEAD ${Array.from({ length: 180 }, (_, n) => `clause ${n} stands`).join('; ')} LONG-TAIL`
const PAYLOAD = '{"schema":1,"kind":"diagnostics","errors":[{"path":"src/row.ts","line":7,"message":"PAYLOAD-MARK the row parser drops a field"}]}'

tally.section('§1 a post of over 2,000 characters with a typed payload, written with no clientOpId, reaches a running seat whole at its next tool boundary')
{
  const world = await makeWorld('board-carries-whole', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-worker', input: { name: 'worker', description: 'Wait for the brief', prompt: 'worker-child. Wait, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: SEAT_MODEL } }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'long-post', input: { op: 'post', kind: 'ask', text: LONG, mentions: ['worker'], payloads: [PAYLOAD] } }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'nobody-post', input: { op: 'post', kind: 'ask', text: 'NOBODY-WORD are you there', mentions: ['nobody'] } }),
    lead({ kind: 'text', text: 'LEAD-POSTED' }),
    seat({ kind: 'tool_use', name: 'Bash', id: 'worker-wait', input: { command: 'sleep 3', description: 'Wait' } }),
    seat({ kind: 'text', text: 'WORKER-DONE' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('whole-parent: launch the worker and post it the brief.')
    await session.waitFor('the long post never answered', () => toolResultOf(world, 'long-post') !== null)
    tally.check(`a post of ${LONG.length.toLocaleString()} characters lands with no clientOpId: the call's own id is its retry key`, LONG.length > 2000 && landed(world, 'long-post'), `${answered(world, 'long-post')} — ${TOOL} must take the tool call's id where clientOpId is left out`)
    await session.waitFor('the worker never read the board', () => holding(world, SEAT_MODEL, 'LONG-HEAD') !== undefined, 40_000).catch(() => undefined)
    const read = holding(world, SEAT_MODEL, 'LONG-HEAD')
    tally.check('the seat reads the whole text at its next tool boundary', said(read).includes('worker-wait') && said(read).includes('LONG-TAIL') && LONG.split('; ').every(clause => said(read).includes(clause.slice(0, 24))), 'boundary in src/crew/board/store/reading.ts must hand a seat the whole text of a post that names it')
    tally.check('and its typed payload', said(read).includes('PAYLOAD-MARK'), 'the packet a seat reads must carry the post\'s payloads (packetText in src/crew/board/store.ts)')
    await session.waitFor('the unknown-name post never answered', () => toolResultOf(world, 'nobody-post') !== null)
    const refused = toolResultOf(world, 'nobody-post')
    tally.check('a post to a name no seat holds is refused in one message that lists the seats', refused?.isError === true && refused.text.startsWith('no seat named nobody — the seats on this board are worker; a seat exists once Crewmate launches it'), `${answered(world, 'nobody-post')} — post in src/crew/board/store/posting.ts must name the seats a post can reach`)
    const first = bodiesOf(world, LEAD_MODEL).find(body => (body.tools?.length ?? 0) > 0)
    const manual = first?.tools?.find(tool => tool.name === 'CrewBoard')?.description ?? ''
    tally.check('the tool tells its reader that plain output reaches no other seat and that a seat is named by its name or its id', manual.includes('Plain output reaches no other seat: your words reach a seat only as a post.') && manual.includes('a seat by its name or its id'), `${manual.slice(0, 400)} — the prompt of ${TOOL}`)
    await session.end()
  } catch (error) {
    tally.check('the whole-post leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('whole-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§2 a post that names a seat that has finished gives it a turn; one that names a seat by its description reaches a seat launched with no name')
{
  const world = await makeWorld('board-carries-finished', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-early', input: { name: 'early', description: 'Finish at once', prompt: 'early-child. Finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: SEAT_MODEL } }),
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-plain', input: { description: 'Sort the crates', prompt: 'plain-child. Finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: OTHER_MODEL } }),
    lead({ kind: 'text', text: 'LEAD-LAUNCHED' }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'wake-post', input: { op: 'post', kind: 'ask', text: 'WAKE-WORD one more thing', mentions: ['early'] }, whenBody: 'POST-TO-THE-FINISHED-SEAT' }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'plain-post', input: { op: 'post', kind: 'ask', text: 'PLAIN-WORD and for you', mentions: ['Sort the crates'] }, whenBody: 'WAKE-WORD' }),
    seat({ kind: 'text', text: 'EARLY-FIRST-DONE' }),
    seat({ kind: 'text', text: 'EARLY-WOKEN-DONE' }),
    other({ kind: 'text', text: 'PLAIN-FIRST-DONE' }),
    other({ kind: 'text', text: 'PLAIN-WOKEN-DONE' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  try {
    session.submit('finished-parent: launch both seats.')
    await session.waitFor('the lead never heard both seats end', () => userTextsOf(world).some(text => text.includes('EARLY-FIRST-DONE')) && userTextsOf(world).some(text => text.includes('PLAIN-FIRST-DONE')), 60_000)
    session.submit('POST-TO-THE-FINISHED-SEAT')
    await session.waitFor('the post to the finished seat never answered', () => toolResultOf(world, 'wake-post') !== null)
    tally.check('the post that names a finished seat lands', landed(world, 'wake-post'), answered(world, 'wake-post'))
    await session.waitFor('the finished seat was never given a turn', () => holding(world, SEAT_MODEL, 'WAKE-WORD') !== undefined, 40_000).catch(() => undefined)
    tally.check('the finished seat is given a turn that holds the post', holding(world, SEAT_MODEL, 'WAKE-WORD') !== undefined, 'watchSwarmResumes in src/crew/board/seam.ts must resume a finished seat a post names')
    await session.waitFor('the post by description never answered', () => toolResultOf(world, 'plain-post') !== null)
    await session.waitFor('the seat with no name was never given a turn', () => holding(world, OTHER_MODEL, 'PLAIN-WORD') !== undefined, 40_000).catch(() => undefined)
    tally.check('a seat launched with no name is reached by the description it was enrolled under', landed(world, 'plain-post') && holding(world, OTHER_MODEL, 'PLAIN-WORD') !== undefined, `${answered(world, 'plain-post')} — latchSwarmCrewmate in src/crew/board/seam.ts enrols a seat with no name under its description`)
    await session.end()
  } catch (error) {
    tally.check('the finished-seat leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('finished-out.txt', session.stdout())
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§3 a post that names a seat while it writes its last answer is read in that run: one run, one completion notice, no wake')
{
  let release = (): void => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const world = await makeWorld('board-carries-turn-end', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-closer', input: { name: 'closer', description: 'Write one answer', prompt: 'closer-child. Answer and finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: SEAT_MODEL } }),
    lead({ kind: 'tool_use', name: 'CrewBoard', id: 'late-post', input: { op: 'post', kind: 'ask', text: 'LATE-WORD before you close', mentions: ['closer'] } }),
    lead({ kind: 'text', text: 'LEAD-POSTED' }),
    seat({ kind: 'paced', deltas: ['CLOSER-FIRST-', 'ANSWER'], gapMs: 20, gate: held }),
    seat({ kind: 'text', text: 'CLOSER-READ-THE-POST' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  let live: ReturnType<typeof open> | undefined
  try {
    session.submit('turn-end-parent: launch the closer and post to it.')
    await session.waitFor('the late post never answered', () => toolResultOf(world, 'late-post') !== null)
    tally.check('the post lands while the seat is still writing its answer', landed(world, 'late-post') && bodiesOf(world, SEAT_MODEL).length === 1, `${answered(world, 'late-post')} · ${bodiesOf(world, SEAT_MODEL).length} seat requests — the proof holds the seat's first answer open`)
    release()
    await session.waitFor('the lead never heard the closer end', () => userTextsOf(world).some(text => text.includes('CLOSER-READ-THE-POST') || text.includes('CLOSER-FIRST-ANSWER')), 60_000)
    await session.waitFor('the closer never read the post', () => holding(world, SEAT_MODEL, 'LATE-WORD') !== undefined, 20_000).catch(() => undefined)
    const path = findFiles(world.config, 'board.sqlite')[0]!
    const sessionDir = dirname(dirname(dirname(path)))
    const sid = sessionDir.split(/[\\/]/).at(-1)!
    live = open(path, sid)
    await session.waitFor('the closer never parked', () => live!.seats().find(each => each.name === 'closer')?.state === 'parked', 30_000).catch(() => undefined)
    const read = holding(world, SEAT_MODEL, 'LATE-WORD')
    tally.check('the seat reads the post in the run that wrote its answer: its next request holds both', read !== undefined && said(read).includes('CLOSER-FIRST-ANSWER'), 'the turn-end read in src/engine/loop/turn/noToolReply.ts must hand a seat the posts that name it before its run ends (swarmBoundary in src/crew/board/seam.ts)')
    tally.check('no wake was dispatched for it', live.view().peerTurns === 0, `${live.view().peerTurns} dispatched — a post read at the turn's end must not wake the seat again once it parks`)
    await session.end()
    const transcript = join(dirname(sessionDir), `${sid}.jsonl`)
    const rows = readFileSync(transcript, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as Row)
    const agent = live.seats().find(each => each.name === 'closer')?.agent ?? 'no-such-agent'
    const notices = rows.filter(row => row.payload?.kind === 'session-meta' && row.payload.metaKind === 'queue-operation' && row.payload.fields?.operation === 'enqueue' && row.payload.fields.mode === 'task-notification' && JSON.stringify(row.payload.fields.content ?? '').includes(agent) && JSON.stringify(row.payload.fields.content ?? '').includes('<status>completed'))
    tally.check('the lead is told once that the seat finished, with the answer it gave after reading the post', notices.length === 1 && JSON.stringify(notices[0]!.payload?.fields?.content ?? '').includes('CLOSER-READ-THE-POST'), `${notices.length} completion notices — one run must end in one notice`)
  } catch (error) {
    tally.check('the turn-end leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    release()
    record('turn-end-out.txt', session.stdout())
    live?.close()
    await session.terminate()
    await closeWorld(world)
  }
}

tally.section('§4 ResumeCrewmate to a running seat is one board post: nothing is resumed, and the seat reads it at its next tool boundary')
{
  const world = await makeWorld('board-carries-resume', [
    lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-runner', input: { name: 'runner', description: 'Keep working', prompt: 'runner-child. Wait, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: SEAT_MODEL } }),
    lead({ kind: 'tool_use', name: 'ResumeCrewmate', id: 'resume-running', input: { to: 'runner', message: 'RESUME-WORD keep to the plan' } }),
    lead({ kind: 'text', text: 'LEAD-RESUMED' }),
    seat({ kind: 'tool_use', name: 'Bash', id: 'runner-wait', input: { command: 'sleep 3', description: 'Wait' } }),
    seat({ kind: 'text', text: 'RUNNER-DONE' }),
    ...idle(),
  ])
  const session = bootLead(world, ['--sovereign'], TOOLS)
  let live: ReturnType<typeof open> | undefined
  const RESUME = 'the running branch of call in src/tools/resume-crewmate/ResumeCrewmateTool.ts (swarmAsk in src/crew/board/seam.ts)'
  try {
    session.submit('resume-parent: launch the runner and send it a word.')
    await session.waitFor('the resume never answered', () => toolResultOf(world, 'resume-running') !== null)
    const answer = toolResultOf(world, 'resume-running')
    tally.check('the answer says nothing was resumed and that the message was posted to the seat on the crew board', answer?.isError === false && answer.text.includes('is still running, so nothing was resumed: your message was posted to it on the crew board and it reads it at its next tool boundary.'), `${answered(world, 'resume-running')} — ${RESUME}`)
    await session.waitFor('the runner never read the board', () => holding(world, SEAT_MODEL, 'RESUME-WORD') !== undefined, 40_000).catch(() => undefined)
    const read = holding(world, SEAT_MODEL, 'RESUME-WORD')
    tally.check('the seat reads it at its next tool boundary, as a board packet', said(read).includes('runner-wait') && said(read).includes('crew-board-event:'), `${said(read).slice(-300)} — ${RESUME}`)
    await session.waitFor('the lead never heard the runner end', () => userTextsOf(world).some(text => text.includes('RUNNER-DONE')), 60_000).catch(() => undefined)
    const path = findFiles(world.config, 'board.sqlite')[0]!
    live = open(path, dirname(dirname(dirname(path))).split(/[\\/]/).at(-1)!)
    const posts = live.view().events.filter(event => event.text.includes('RESUME-WORD'))
    tally.check('the board holds the message once, as an ask from the lead that names that one seat', posts.length === 1 && posts[0]!.kind === 'ask' && posts[0]!.author.agentId === 'main' && posts[0]!.mentions.length === 1, `${posts.length} post(s): ${JSON.stringify(posts.map(event => ({ kind: event.kind, from: event.author.agentId, mentions: event.mentions })))} — ${RESUME}`)
    tally.check('the seat ran once: no turn was started for it and no wake was dispatched', bodiesOf(world, SEAT_MODEL).length === 2 && live.view().peerTurns === 0, `${bodiesOf(world, SEAT_MODEL).length} seat requests, ${live.view().peerTurns} wake(s) — a message to a running seat must not resume it`)
    await session.end()
  } catch (error) {
    tally.check('the resume leg ran', false, error instanceof Error ? error.message : String(error))
  } finally {
    record('resume-out.txt', session.stdout())
    live?.close()
    await session.terminate()
    await closeWorld(world)
  }
}

tally.finish()
