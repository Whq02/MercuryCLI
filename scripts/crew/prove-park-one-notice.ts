#!/usr/bin/env bun
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ScriptedTurn } from '../lib/fixtureApi.ts'
import { open } from '../../src/crew/board/store.ts'
import { NOTIFICATION_RESULT_CAP_CHARS } from '../../src/crew/agent-results/summaryRoom.ts'
import { bootLead, closeWorld, findFiles, LEAD_MODEL, makeTally, makeWorld, record, toolResultOf } from './crew-world.ts'

const WAITER_MODEL = 'claude-opus-4-6'
const LONG_MODEL = 'claude-sonnet-4-5'
const tally = makeTally('prove-park-one-notice')
const WHERE = 'enqueueCrewmateNotification in src/engine/tasks/local-agent/crewmateTask.tsx must queue the completion of a seat that parked as a meta row (mirrorSwarmNotice in src/crew/board/seam.ts tells it the seat parked), and leave a finished seat\'s completion as it is'
const CARRY = 'mirrorSwarmNotice in src/crew/board/seam.ts must put the seat\'s final message, bound by boundNotificationResult, on the parked lifecycle as result'

type Lifecycle = { kind?: string; event?: string; result?: string }
type Row = { payload?: { kind?: string; noticeKind?: string; metaKind?: string; fields?: { name?: string; lifecycle?: Lifecycle | null; operation?: string; mode?: string; isMeta?: boolean; content?: unknown; timestamp?: string } } }
const lead = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'fable-5-1', model: LEAD_MODEL }) as ScriptedTurn
const waiter = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'opus-4-6', model: WAITER_MODEL }) as ScriptedTurn
const longwind = (turn: Record<string, unknown>): ScriptedTurn => ({ ...turn, whenModel: 'sonnet-4-5', model: LONG_MODEL }) as ScriptedTurn
const queuedWords = (row: Row): string => (typeof row.payload?.fields?.content === 'string' ? row.payload.fields.content : JSON.stringify(row.payload?.fields?.content ?? ''))
const LONG_REPORT = `LONG-HEAD ${Array.from({ length: NOTIFICATION_RESULT_CAP_CHARS / 4 }, (_, n) => `finding ${n} holds`).join('. ')} LONG-TAIL`
const launch = (name: string, model: string): Record<string, unknown> => ({ name, description: `Wait as ${name}`, prompt: `${name}-child. Declare the wait, then finish.`, crewmate_type: 'mercury-crew', run_in_background: true, model })

let release = (): void => {}
const held = new Promise<void>(resolve => { release = resolve })

tally.section('§1 a seat that parks leaves one row to paint: its parked chat row, which carries its final message. Its completion still reaches the lead, as a row the chat does not paint')
const world = await makeWorld('park-one-notice', [
  lead({ kind: 'text', text: 'LEAD-READY' }),
  lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-waiter', input: launch('waiter', WAITER_MODEL) }),
  lead({ kind: 'tool_use', name: 'Crewmate', id: 'launch-longwind', input: launch('longwind', LONG_MODEL) }),
  lead({ kind: 'paced', deltas: ['LEAD-HELD-', 'UNTIL-BOTH-QUEUED'], gapMs: 20, gate: held }),
  waiter({ kind: 'tool_use', name: 'CrewBoard', id: 'declare-wait', input: { op: 'post', clientOpId: 'park-wait', kind: 'ask', text: '@main wake me when about park-trigger' } }),
  waiter({ kind: 'text', text: 'WAITER-PARKED-REPORT' }),
  waiter({ kind: 'text', text: 'WAITER-FINISHED-REPORT' }),
  longwind({ kind: 'tool_use', name: 'CrewBoard', id: 'declare-long-wait', input: { op: 'post', clientOpId: 'long-wait', kind: 'ask', text: '@main wake me when about never-comes' } }),
  longwind({ kind: 'text', text: LONG_REPORT }),
  ...Array.from({ length: 12 }, () => lead({ kind: 'text', text: 'LEAD-IDLE' })),
])
const session = bootLead(world, ['--sovereign'], ['Crewmate', 'CrewBoard', 'Bash', 'ResumeCrewmate'])
let live: ReturnType<typeof open> | undefined
try {
  session.submit('ready-check: say the word.')
  await session.waitFor('the lead never finished its first turn', () => session.stdout().includes('LEAD-READY') && session.frames.some(frame => (frame as { type?: string }).type === 'turn_end' || (frame as { type?: string }).type === 'outcome'))
  session.submit('waiter-parent: launch both seats, then wait.')
  await session.waitFor('the waiter never declared its wait', () => toolResultOf(world, 'declare-wait') !== null)
  const path = findFiles(world.config, 'board.sqlite')[0]!
  const sessionDir = dirname(dirname(dirname(path)))
  const sid = sessionDir.split(/[\\/]/).at(-1)!
  live = open(path, sid)
  const board = live
  const parkedOf = (name: string): Lifecycle | undefined => board.screenEvents(0).find(event => event.authorName === name && event.lifecycle?.kind === 'parked')?.lifecycle
  await session.waitFor('the waiter never parked', () => parkedOf('waiter') !== undefined)
  await session.waitFor('longwind never parked', () => parkedOf('longwind') !== undefined)
  const seat = board.seats().find(each => each.name === 'waiter')!
  const sender = { author: { sessionId: sid, agentId: 'fixture-poster', executionId: 'fixture' }, name: 'Fixture poster' }
  board.enroll(sender)

  tally.check('the parked event carries the seat\'s final message', parkedOf('waiter')?.result === 'WAITER-PARKED-REPORT', `result is ${JSON.stringify(parkedOf('waiter')?.result?.slice(0, 80))} — ${CARRY}`)
  const long = parkedOf('longwind')?.result ?? ''
  const kept = long.replace(/\n\[\.\.\. [\d,.\s]+ characters omitted[^\]]*\]\n/, '')
  tally.check(`a final message over the notification's bound of ${NOTIFICATION_RESULT_CAP_CHARS.toLocaleString()} characters is carried cut to that bound, head and tail, with the omission said`, long.startsWith('LONG-HEAD') && long.endsWith('LONG-TAIL') && long.includes('characters omitted') && kept.length === NOTIFICATION_RESULT_CAP_CHARS, `the report is ${LONG_REPORT.length} characters; carried ${long.length}, of which ${kept.length} are the report's own — ${CARRY}`)
  const read = JSON.stringify(board.read(sender, { since: 0 }))
  const packet = board.boundary(sender, new Set())?.text ?? ''
  tally.check('no seat reads it: another seat\'s board read and its boundary packet hold neither final message', !read.includes('WAITER-PARKED-REPORT') && !read.includes('LONG-HEAD') && !packet.includes('WAITER-PARKED-REPORT') && !packet.includes('LONG-HEAD'), 'the completion is a mirror post: read in src/crew/board/store/reading.ts and the deliveries in src/crew/board/store/posting.ts must leave mirror posts out')
  const panel = board.view().events.filter(event => event.lifecycle?.kind === 'parked')
  tally.check('the panel\'s snapshot holds the parked events without their final messages', panel.length === 2 && panel.every(event => !('result' in (event.lifecycle ?? {}))) && !JSON.stringify(board.view()).includes('LONG-HEAD'), 'snapshot in src/crew/board/store.ts must drop result from a parked lifecycle')

  const posted = board.post(sender, { clientOpId: 'park-trigger', kind: 'result', about: 'park-trigger', text: 'PARK-TRIGGER-WORD' })
  tally.check('the fixture post that wakes the waiter lands', posted.ok, JSON.stringify(posted))
  await session.waitFor('the woken waiter never finished', () => board.screenEvents(0).some(event => event.author.agentId === seat.agent && event.lifecycle?.kind === 'done'))
  const leadBodies = (): string[] => world.fixture.messageRequests().filter(request => (request.body as { model?: string }).model === LEAD_MODEL).map(request => JSON.stringify(request.body))
  tally.check('the lead was held in its turn while both completions queued', !leadBodies().some(body => body.includes('WAITER-FINISHED-REPORT')), 'the proof\'s own gate: the lead must not have taken a completion before the release')
  release()
  await session.waitFor('the lead never received the finished completion', () => leadBodies().some(body => body.includes('WAITER-FINISHED-REPORT')), 30_000).catch(() => undefined)
  const mixed = leadBodies().find(body => body.includes('WAITER-FINISHED-REPORT'))
  tally.check('a parked seat\'s meta completion delivered in one batch with a finished seat\'s spoken one: the lead\'s next request holds the parked seat\'s final message', mixed !== undefined && mixed.includes('WAITER-PARKED-REPORT'), `the request with the finished report ${mixed === undefined ? 'never came' : 'lacks the parked report'} — foldNotifications in src/daemon/runner/turnDriver.ts and recordNoticeRows in src/daemon/runner/boot/bindTurnInputs.ts must still hand a meta completion to the model`)
  const lastBody = leadBodies().at(-1) ?? ''
  const notifications = lastBody.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? []
  const outside = notifications.reduce((rest, block) => rest.replace(block, ''), lastBody)
  const carriers = (words: string): number => notifications.filter(block => block.includes(words)).length
  const once = carriers('WAITER-PARKED-REPORT') === 1 && carriers('LONG-HEAD') === 1 && !outside.includes('WAITER-PARKED-REPORT') && !outside.includes('LONG-HEAD')
  tally.check('the lead\'s request holds each parked seat\'s final message in one notification and nowhere else: the chat row that carries it is never sent to the model', once, `notifications carrying the waiter's: ${carriers('WAITER-PARKED-REPORT')}, longwind's: ${carriers('LONG-HEAD')}; outside a notification: waiter ${outside.includes('WAITER-PARKED-REPORT')}, longwind ${outside.includes('LONG-HEAD')} — a crew_chat row must stay out of the request, or its result is paid for on every turn`)
  record('lead-last-request.json', leadBodies().at(-1) ?? '')
  await session.end()

  const transcript = join(dirname(sessionDir), `${sid}.jsonl`)
  const rows = readFileSync(transcript, 'utf8').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as Row)
  record('park-transcript.jsonl', rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  const parkedRows = rows.filter(row => row.payload?.kind === 'notice' && row.payload.noticeKind === 'crew_chat' && row.payload.fields?.name === 'waiter' && row.payload.fields.lifecycle?.kind === 'parked')
  tally.check('the transcript holds exactly one parked chat row for the seat, naming its wait and carrying its final message', parkedRows.length === 1 && parkedRows[0]!.payload?.fields?.lifecycle?.event === 'about park-trigger' && parkedRows[0]!.payload?.fields?.lifecycle?.result === 'WAITER-PARKED-REPORT', `${parkedRows.length} parked rows, lifecycle ${JSON.stringify(parkedRows[0]?.payload?.fields?.lifecycle)?.slice(0, 160)} — ${CARRY}`)
  const queueRows = (operation: string): Row[] => rows.filter(row => row.payload?.kind === 'session-meta' && row.payload.metaKind === 'queue-operation' && row.payload.fields?.operation === operation && row.payload.fields.mode === 'task-notification')
  const notices = queueRows('enqueue').filter(row => queuedWords(row).includes(seat.agent))
  const parkedNotice = notices.find(row => queuedWords(row).includes('WAITER-PARKED-REPORT'))
  const finishedNotice = notices.find(row => queuedWords(row).includes('WAITER-FINISHED-REPORT'))
  tally.check('the lead still receives the parked seat\'s completion, with its final message', parkedNotice !== undefined && leadBodies().some(body => body.includes('WAITER-PARKED-REPORT')), WHERE)
  tally.check('that completion is queued as a meta row, so the chat paints the parked row alone', parkedNotice?.payload?.fields?.isMeta === true, `isMeta is ${JSON.stringify(parkedNotice?.payload?.fields?.isMeta)} — ${WHERE}`)
  const takenAt = (notice: Row | undefined): string | undefined => queueRows('dequeue').find(row => (row.payload?.fields as { sentAt?: string } | undefined)?.sentAt === (notice?.payload?.fields as { sentAt?: string } | undefined)?.sentAt)?.payload?.fields?.timestamp
  const apartMs = Math.abs(Date.parse(takenAt(parkedNotice) ?? '') - Date.parse(takenAt(finishedNotice) ?? ''))
  tally.check('the two were one batch: the lead took the parked completion and the finished one within 50 ms of each other', apartMs <= 50, `parked taken at ${takenAt(parkedNotice)}, finished at ${takenAt(finishedNotice)} — the proof holds the lead in its turn until both are queued; if they were taken apart, the hold failed`)
  tally.check('a seat that finishes with no wait keeps its completed row: its completion is not a meta row', finishedNotice !== undefined && finishedNotice.payload?.fields?.isMeta !== true, `found ${finishedNotice === undefined ? 'no such notice' : `isMeta ${JSON.stringify(finishedNotice.payload?.fields?.isMeta)}`} — ${WHERE}`)
} catch (error) {
  tally.check('the park journey ran', false, error instanceof Error ? error.message : String(error))
} finally {
  release()
  record('park-out.txt', session.stdout())
  live?.close()
  await session.terminate()
  await closeWorld(world)
}

tally.finish()
