#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { open } from '../../src/crew/board/store.ts'
import { captureRoad, systemTextOf, type ChatRequest } from '../prompt/_localProfileCapture.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf } from './crew-world.ts'

const CHILD_MODEL = 'claude-opus-4-6'
const tally = makeTally('prove-board-wakes-in-the-first-turn')
const WHERE = 'watchSwarmResumes in src/crew/board/seam.ts must ask its standing context when no turn of the lead has finished yet, and the call in src/daemon/runner/boot/watchCrew.ts must hand it the runner\'s own (relaunchContext) while a turn is in flight'
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const child = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: CHILD_MODEL }) as ScriptedTurn

const WIRE = 'a crew chat row is a system row, and neither request plan carries one: planApiConversation and planFamilyConversation in src/engine/messages/apiPlan.ts keep a system row only when it is a local command\'s'
const JOINED = /"(?:text|content)":"(?:joined(?: ·[^"]*)?|Swarm launched)"/

let release = (): void => {}
const held = new Promise<void>(resolve => { release = resolve })

tally.section('§1 a seat that parked is woken by a post that names its wait while the lead is still inside its first turn')
const world = await makeWorld('board-first-turn-wake', [
  lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-waiter', input: { name: 'waiter', description: 'Wait for the word', prompt: 'waiter-child. Declare the wait, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
  lead({ kind: 'paced', deltas: ['LEAD-ENDS-', 'ITS-FIRST-TURN'], gapMs: 20, gate: held }),
  child({ kind: 'tool_use', name: 'CrewBoard', id: 'declare-wait', input: { op: 'post', clientOpId: 'first-turn-wait', kind: 'ask', text: '@main wake me when about first-turn-trigger' } }),
  child({ kind: 'text', text: 'WAITER-PARKED' }),
  child({ kind: 'text', text: 'WAITER-WOKEN' }),
  ...Array.from({ length: 10 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' })),
])
const session = bootLead(world, ['--sovereign'], ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate'])
let live: ReturnType<typeof open> | undefined
const seatRequests = (): string[] => world.fixture.messageRequests().filter(request => (request.body as { model?: string }).model === CHILD_MODEL).map(request => JSON.stringify(request.body))
try {
  session.submit('first-turn-parent: launch the waiter and keep working.')
  await session.waitFor('the waiter never declared its wait', () => toolResultOf(world, 'declare-wait') !== null)
  const path = findFiles(world.config, 'board.sqlite')[0]!
  const sid = dirname(dirname(dirname(path))).split(/[\\/]/).at(-1)!
  live = open(path, sid)
  const board = live
  await session.waitFor('the waiter never parked', () => board.screenEvents(0).some(event => event.authorName === 'waiter' && event.lifecycle?.kind === 'parked'))
  type Block = { type?: string; id?: string; tool_use_id?: string }
  type Turn = { role: string; content: unknown }
  const after = world.fixture.messageRequests().map(request => request.body as { model?: string; messages?: Turn[] }).find(body => body.model === LEAD_MODEL && JSON.stringify(body.messages ?? []).includes('"tool_use_id":"launch-waiter"'))
  const turns = after?.messages ?? []
  const call = turns.findIndex(turn => turn.role === 'assistant' && Array.isArray(turn.content) && (turn.content as Block[]).some(block => block.type === 'tool_use' && block.id === 'launch-waiter'))
  const next = turns[call + 1]
  const opens = Array.isArray(next?.content) ? (next.content as Block[])[0] : undefined
  const rows = readFileSync(join(dirname(dirname(dirname(dirname(path)))), `${sid}.jsonl`), 'utf8').split('\n').filter(line => line.trim() !== '')
  const use = rows.findIndex(line => line.includes('"kind":"tool-use"') && line.includes('"callId":"launch-waiter"'))
  const joined = rows.findIndex(line => line.includes('"noticeKind":"crew_chat"') && line.includes('"lifecycle":{"kind":"joined"}'))
  const result = rows.findIndex(line => line.includes('"kind":"tool-result"') && line.includes('"callId":"launch-waiter"'))
  tally.check("the proof's own ground: in the transcript the seat's joined row stands between its launch's call and that call's result", use !== -1 && use < joined && joined < result, `call at ${use}, joined at ${joined}, result at ${result} of ${rows.length} records`)
  tally.check("in the lead's request after a background launch, the launch's result follows its call directly and no word of the joined row is sent", call !== -1 && next?.role === 'user' && opens?.type === 'tool_result' && opens.tool_use_id === 'launch-waiter' && !JOINED.test(JSON.stringify(turns)), `call at ${call} of ${turns.length} messages, then ${next?.role}: ${JSON.stringify(opens ?? null).slice(0, 160)} — ${WIRE}`)
  const woke = (): string[] => seatRequests().filter(request => request.includes('FIRST-TURN-TRIGGER-WORD'))
  const sender = { author: { sessionId: sid, agentId: 'fixture-poster', executionId: 'fixture' }, name: 'Fixture poster' }
  board.enroll(sender)
  const posted = board.post(sender, { clientOpId: 'first-turn-trigger', kind: 'result', about: 'first-turn-trigger', text: 'FIRST-TURN-TRIGGER-WORD' })
  tally.check('the post that matches the wait lands', posted.ok, JSON.stringify(posted))
  await session.waitFor('the parked seat was never given a turn', () => woke().length > 0, 20_000).catch(() => undefined)
  const woken = woke()
  tally.check('the lead has not ended its first turn', !session.stdout().includes('ITS-FIRST-TURN'), 'the proof\'s own gate: the lead\'s second request must still be held')
  tally.check('the parked seat is given a turn that holds the post, while the lead is inside its first turn', woken.length > 0, `${woken.length} seat requests held the post in 20 seconds — ${WHERE}`)
  release()
  await session.waitFor('the lead never ended its first turn', () => session.stdout().includes('ITS-FIRST-TURN'), 30_000).catch(() => undefined)
  tally.check('the lead then ends its first turn', session.stdout().includes('ITS-FIRST-TURN'), 'the held request must answer once released')
  await session.waitFor('the woken seat never parked again', () => board.seats().find(seat => seat.name === 'waiter')?.state === 'parked' && board.view().peerTurns === 1, 30_000).catch(() => undefined)
  tally.check('one wake was dispatched, no more', board.view().peerTurns === 1, `${board.view().peerTurns} dispatched — the first-turn road must claim a wake once, as every wake is claimed`)
  await session.end()
} catch (error) {
  tally.check('the first-turn journey ran', false, error instanceof Error ? error.message : String(error))
} finally {
  release()
  record('first-turn-out.txt', session.stdout())
  live?.close()
  await session.terminate()
  await closeWorld(world)
}

tally.section('§2 the same on an OpenAI-shaped road: a hosted chat-completions lead launches a background seat, and its next request holds the call and then its result')
try {
  const isSeat = (request: ChatRequest): boolean => systemTextOf(request).includes('<subagent-doctrine>')
  let steps = 0
  const chat = await captureRoad({
    road: 'zai',
    task: 'Delegate one fixture task to a background crewmate.',
    maxTurns: 6,
    mode: 'flow',
    reply: request => {
      if (isSeat(request)) return { kind: 'text', text: 'CHAT-SEAT-DONE' }
      steps++
      if (steps === 1) return { kind: 'tool_calls', calls: [{ name: 'ToolSearch', args: { query: 'select:Crewmate' } }] }
      if (steps === 2) return { kind: 'tool_calls', calls: [{ name: 'Crewmate', args: { description: 'chat seat', prompt: 'Reply with the single word CHAT-SEAT-DONE.', run_in_background: true } }] }
      return { kind: 'text', text: 'CHAT-LEAD-DONE' }
    },
  })
  type Call = { id?: string; function?: { name?: string } }
  const launched = chat.requests.filter(request => !isSeat(request)).filter(request => request.messages.some(message => (message.tool_calls as Call[] | undefined)?.some(call => call.function?.name === 'Crewmate')))
  const sound = launched.map(request => {
    const at = request.messages.findIndex(message => (message.tool_calls as Call[] | undefined)?.some(call => call.function?.name === 'Crewmate'))
    const id = (request.messages[at]!.tool_calls as Call[]).find(call => call.function?.name === 'Crewmate')!.id
    const next = request.messages[at + 1]
    return next?.role === 'tool' && next.tool_call_id === id && !JOINED.test(JSON.stringify(request.messages))
  })
  record('chat-road-after-launch.json', JSON.stringify(launched.at(-1)?.messages.map(message => ({ role: message.role, tool_calls: message.tool_calls, tool_call_id: message.tool_call_id })) ?? [], null, 2))
  tally.check('a seat was launched in the background on that road and answered', chat.requests.some(isSeat) && launched.length > 0, `${chat.requests.length} requests, ${launched.length} of the lead's after the launch; ${chat.stderr.slice(-200)}`)
  tally.check("in every request of the lead after the launch, the tool message that follows the launch's call is that call's result, and no word of the joined row is sent", launched.length > 0 && sound.every(Boolean), `${sound.filter(Boolean).length} of ${launched.length} requests — ${WIRE}`)
} catch (error) {
  tally.check('the chat-completions leg ran', false, error instanceof Error ? error.message : String(error))
}

tally.finish()
