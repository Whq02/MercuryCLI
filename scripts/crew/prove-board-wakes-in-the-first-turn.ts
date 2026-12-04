#!/usr/bin/env bun
import { dirname } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { open } from '../../src/crew/board/store.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf } from './crew-world.ts'

const CHILD_MODEL = 'claude-opus-4-6'
const tally = makeTally('prove-board-wakes-in-the-first-turn')
const WHERE = 'watchSwarmResumes in src/crew/board/seam.ts must ask its standing context when no turn of the lead has finished yet, and the call in src/daemon/runner/boot/watchCrew.ts must hand it the runner\'s own (relaunchContext) while a turn is in flight'
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const child = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: CHILD_MODEL }) as ScriptedTurn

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
  const before = seatRequests().length
  const sender = { author: { sessionId: sid, agentId: 'fixture-poster', executionId: 'fixture' }, name: 'Fixture poster' }
  board.enroll(sender)
  const posted = board.post(sender, { clientOpId: 'first-turn-trigger', kind: 'result', about: 'first-turn-trigger', text: 'FIRST-TURN-TRIGGER-WORD' })
  tally.check('the post that matches the wait lands', posted.ok, JSON.stringify(posted))
  await session.waitFor('the parked seat was never given a turn', () => seatRequests().length > before, 20_000).catch(() => undefined)
  const woken = seatRequests().slice(before)
  tally.check('the lead has not ended its first turn', !session.stdout().includes('ITS-FIRST-TURN'), 'the proof\'s own gate: the lead\'s second request must still be held')
  tally.check('the parked seat is given its turn while the lead is inside its first turn', woken.length > 0, `${woken.length} seat requests in 20 seconds — ${WHERE}`)
  tally.check('that turn opens with the post that woke it', woken[0]?.includes('FIRST-TURN-TRIGGER-WORD') === true, WHERE)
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

tally.finish()
