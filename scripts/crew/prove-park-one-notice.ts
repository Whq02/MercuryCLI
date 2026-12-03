#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { open } from '../../src/crew/board/store.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf } from './crew-world.ts'

const CHILD_MODEL = 'claude-opus-4-6'
const tally = makeTally('prove-park-one-notice')
const WHERE = 'enqueueCrewmateNotification in src/engine/tasks/local-agent/crewmateTask.tsx must queue the completion of a seat that parked as a meta row (mirrorSwarmNotice in src/crew/board/seam.ts tells it the seat parked), and leave a finished seat\'s completion as it is'

type Row = { payload?: { kind?: string; noticeKind?: string; metaKind?: string; fields?: { name?: string; lifecycle?: { kind?: string; event?: string } | null; operation?: string; mode?: string; isMeta?: boolean; content?: unknown } } }
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const child = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: CHILD_MODEL }) as ScriptedTurn
const queuedWords = (row: Row): string => (typeof row.payload?.fields?.content === 'string' ? row.payload.fields.content : JSON.stringify(row.payload?.fields?.content ?? ''))

tally.section('§1 a seat that parks leaves one row to paint: its parked chat row. Its completion still reaches the lead, as a row the chat does not paint')
const world = await makeWorld('park-one-notice', [
  lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-waiter', input: { name: 'waiter', description: 'Wait for the word', prompt: 'waiter-child. Declare the wait, then finish.', crewmate_type: 'mercury-crew', run_in_background: true, model: CHILD_MODEL } }),
  child({ kind: 'tool_use', name: 'CrewBoard', id: 'declare-wait', input: { op: 'post', clientOpId: 'park-wait', kind: 'ask', text: '@main wake me when about park-trigger' } }),
  child({ kind: 'text', text: 'WAITER-PARKED-REPORT' }),
  child({ kind: 'text', text: 'WAITER-FINISHED-REPORT' }),
  ...Array.from({ length: 12 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' })),
])
const session = bootLead(world, ['--sovereign'], ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate'])
let live: ReturnType<typeof open> | undefined
try {
  session.submit('waiter-parent: launch the waiter, then wait.')
  await session.waitFor('the waiter never declared its wait', () => toolResultOf(world, 'declare-wait') !== null)
  const path = findFiles(world.config, 'board.sqlite')[0]!
  const sessionDir = dirname(dirname(dirname(path)))
  const sid = sessionDir.split(/[\\/]/).at(-1)!
  live = open(path, sid)
  const board = live
  await session.waitFor('the waiter never parked', () => board.screenEvents(0).some(event => event.authorName === 'waiter' && event.lifecycle?.kind === 'parked'))
  const seat = board.seats().find(each => each.name === 'waiter')!
  const sender = { author: { sessionId: sid, agentId: 'fixture-poster', executionId: 'fixture' }, name: 'Fixture poster' }
  board.enroll(sender)
  const posted = board.post(sender, { clientOpId: 'park-trigger', kind: 'result', about: 'park-trigger', text: 'PARK-TRIGGER-WORD' })
  tally.check('the fixture post that wakes the waiter lands', posted.ok, JSON.stringify(posted))
  await session.waitFor('the woken waiter never finished', () => board.screenEvents(0).some(event => event.author.agentId === seat.agent && event.lifecycle?.kind === 'done'))
  await session.waitFor('the lead never received the second completion', () => world.fixture.messageRequests().some(request => JSON.stringify(request.body).includes('WAITER-FINISHED-REPORT') && (request.body as { model?: string }).model === LEAD_MODEL), 30_000).catch(() => undefined)
  await session.end()
  const transcript = join(dirname(sessionDir), `${sid}.jsonl`)
  const rows = readFileSync(transcript, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as Row)
  record('park-transcript.jsonl', rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const parkedRows = rows.filter(row => row.payload?.kind === 'notice' && row.payload.noticeKind === 'crew_chat' && row.payload.fields?.name === 'waiter' && row.payload.fields.lifecycle?.kind === 'parked')
  tally.check('the transcript holds exactly one parked chat row for the seat, naming its wait', parkedRows.length === 1 && parkedRows[0]!.payload?.fields?.lifecycle?.event === 'about park-trigger', `${parkedRows.length} parked rows — partyFeed in src/crew/board/party.ts must record the park once`)
  const notices = rows.filter(row => row.payload?.kind === 'session-meta' && row.payload.metaKind === 'queue-operation' && row.payload.fields?.operation === 'enqueue' && row.payload.fields.mode === 'task-notification' && queuedWords(row).includes(seat.agent))
  const parkedNotice = notices.find(row => queuedWords(row).includes('WAITER-PARKED-REPORT'))
  const finishedNotice = notices.find(row => queuedWords(row).includes('WAITER-FINISHED-REPORT'))
  tally.check('the lead still receives the parked seat\'s completion, with its final message', parkedNotice !== undefined && world.fixture.messageRequests().some(request => (request.body as { model?: string }).model === LEAD_MODEL && JSON.stringify(request.body).includes('WAITER-PARKED-REPORT')), WHERE)
  tally.check('that completion is queued as a meta row, so the chat paints the parked row alone', parkedNotice?.payload?.fields?.isMeta === true, `isMeta is ${JSON.stringify(parkedNotice?.payload?.fields?.isMeta)} — ${WHERE}`)
  tally.check('a seat that finishes with no wait keeps its completed row: its completion is not a meta row', finishedNotice !== undefined && finishedNotice.payload?.fields?.isMeta !== true, `found ${finishedNotice === undefined ? 'no such notice' : `isMeta ${JSON.stringify(finishedNotice.payload?.fields?.isMeta)}`} — ${WHERE}`)
} catch (error) {
  tally.check('the park journey ran', false, error instanceof Error ? error.message : String(error))
} finally {
  record('park-out.txt', session.stdout())
  live?.close()
  await session.terminate()
  await closeWorld(world)
}

tally.finish()
