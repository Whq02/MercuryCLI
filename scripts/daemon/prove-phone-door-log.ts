#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { getSessionId, getSessionProjectDir, switchSession } from '../../src/boot/process-state/processState.ts'
import { makeConcourseControl } from '../../src/daemon/run/concourseControl.ts'
import { withdrawAfterExit } from '../../src/daemon/run/sweep.ts'
import { createAssistantMessage } from '../../src/engine/message-shapes/factories.ts'
import type { AssistantMessage } from '../../src/engine/message-shapes/message.ts'
import { NO_RESPONSE_REQUESTED } from '../../src/engine/message-shapes/rejectionText.ts'
import type { LegacyTurnYield } from '../../src/engine/loop/project-legacy.ts'
import { transcriptReaderCensus } from '../../src/sessions/transcripts/transcriptBytes.ts'
import { settledSidechainMessages } from '../../src/sessions/transcripts/settledSidechainMessages.ts'
import { getCrewmateTranscriptPath, getProjectDir } from '../../src/sessions/transcripts/paths.ts'
import { asAgentId, asSessionId } from '../../src/sessions/transcripts/ids.ts'
import { claimSessionWriter } from '../../src/sessions/transcripts/sessionWriter.ts'
import { adoptResumedSessionFile, closeAsksLeftStanding, closeCrewmateTranscript, flushSessionStorage, recordAskRow, recordSidechainTranscript, recordTurnEnd, resetProjectForTesting } from '../../src/sessions/transcripts/writer.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'
import { makeConcourseDispatchHandler, readConcourseDispatches } from '../../src/daemon/concourse-workers/concourseDispatch.ts'
import { onceParkLands, parkConcourseSession, parkReply } from '../../src/daemon/concourse-workers/park.ts'
import { DaemonBreaker } from '../../src/daemon/control/daemonBreaker.ts'
import { TaskRoster } from '../../src/daemon/roster/roster.ts'
import { concourseDeltaPath, concourseWorkersPath, readSessionRowsSnapshot, readSessionWorkers, updateConcourseWorkers } from '../../src/daemon/concourse-workers/store.ts'
import { daemonDir as ownDaemonDir } from '../../src/daemon/control/controlSocket.ts'
import { listObligations } from '../../src/crew/crewmates/obligations.ts'
import { createActs } from '../../src/daemon/phone-door/chat/acts.ts'
import { createProjection, LOG_VERSION, type Logged, MISSING_INPUT } from '../../src/daemon/phone-door/chat/entries.ts'
import { knownFacts } from '../../src/daemon/phone-door/chat/known.ts'
import { openLines } from '../../src/daemon/phone-door/chat/lines.ts'
import { type AsksHeard, openChatLog } from '../../src/daemon/phone-door/chat/log.ts'
import { readTranscript } from '../../src/daemon/phone-door/chat/records.ts'
import { createWatches } from '../../src/daemon/phone-door/chat/watch.ts'
import { askIdOf, type Connection, type LiveAsk, type ServedProfile } from '../../src/daemon/phone-door/seam.ts'
import type { ChatId, FolderId, ProfileId } from '../../src/daemon/phone-door/wire/directory.ts'
import { machineFrame, type MachineFrame, phoneFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import type { DeviceId } from '../../src/daemon/phone-door/wire/pairing.ts'
import { faultText, readJson } from '../../src/daemon/phone-door/wire/shape.ts'
import { SESSION_VERBS } from '../../src/daemon/runner-wire/sessionVerbs.ts'
import { interruptArm, type InterruptPorts } from '../../src/daemon/runner/interruptArm.ts'
import { clientPresenceLooksAgain, clientPresenceVerdict, noteClientPresence } from '../../src/daemon/control/clientPresence.ts'
import { answerPermissionAsk, holdCloudSeatAsk, holdWorkerAsk } from '../../src/daemon/session-seat/permissionAsks.ts'
import { seatOf } from '../../src/daemon/session-seat/state.ts'
import { onSeatPartialRow } from '../../src/daemon/session-seat/stream.ts'
import { isolationAwarenessNote } from '../../src/sessions/transcripts/isolationNote.ts'
import { publishSessionAsks, publishSessionFacts, readSessionAsks, readSessionTail, type SessionAskSettlementV1, type SessionAsksV1, type SessionFactsV1 } from '../../src/engine/connector/seatProjections.ts'
import type { PermissionUpdate } from '../../src/permissions/rules/permissions.ts'

const HINT = 'a chat\'s log is made in src/daemon/phone-door/chat: records.ts reads the transcript, entries.ts turns each stored record into entries, log.ts numbers them'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const SESSION = '72c97c92-f2e1-44c8-be22-6160efd22b89'
const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const P3 = '33333333-3333-4333-8333-333333333333'
const P4 = '44444444-4444-4444-8444-444444444444'
const T1 = 'e447b00b-1f6f-4803-801a-b08471d224c6'
const T2 = 'c492ac31-35ec-4ba1-9611-c37d873375ed'
const LONG = Array.from({ length: 900 }, (_, line) => `line ${line} of a long tool output`).join('\n')
const USAGE = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 }
const P5 = '55555555-5555-4555-8555-555555555555'
const P6 = '66666666-6666-4666-8666-666666666666'
const T3 = 'ddd93190-f1ff-47fa-89a1-8ddb39907e9d'

let clock = Date.UTC(2026, 11, 12, 6, 0, 0)
const tick = (): string => new Date((clock += 7)).toISOString()
const uuid = (n: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const queue = (operation: string, id: string, content?: string): Record<string, unknown> => ({ type: 'queue-operation', operation, timestamp: tick(), sessionId: SESSION, commandUuid: id, mode: 'prompt', sentAt: new Date(clock).toISOString(), ...(content === undefined ? {} : { content }) })
const said = (n: number, id: string, text: string, stop: string | null, more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'assistant', uuid: uuid(n), timestamp: tick(), sessionId: SESSION, message: { id, model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text }], stop_reason: stop, usage: USAGE }, ...more })

const settledLater = said(3, 'msg_2', 'FIRST-DONE.', null, { inReplyTo: [{ uuid: P2, at: '2026-12-12T06:00:00.063Z' }] })
const ROWS: Array<Record<string, unknown>> = [
  { type: 'model', model: 'claude-opus-4-8', sessionId: SESSION },
  queue('enqueue', P1, 'write it'),
  queue('dequeue', P1),
  { type: 'turn-start', sessionId: SESSION, turnId: T1, timestamp: tick() },
  { type: 'user', uuid: P1, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'write it' } },
  { type: 'attachment', uuid: uuid(90), timestamp: tick(), sessionId: SESSION, attachment: { type: 'user_context' } },
  said(1, 'msg_1', 'Writing.', null),
  { type: 'assistant', uuid: uuid(2), timestamp: tick(), sessionId: SESSION, message: { id: 'msg_1', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: '/tmp/held.txt', content: 'held\n' } }], stop_reason: 'tool_use', usage: USAGE } },
  queue('enqueue', P2, 'a line sent mid-turn'),
  queue('enqueue', P3, 'a line taken back'),
  queue('pop', P3, 'a line taken back'),
  { type: 'user', uuid: uuid(10), timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: LONG }] } },
  queue('remove', P2),
  { type: 'attachment', uuid: uuid(91), timestamp: tick(), sessionId: SESSION, attachment: { type: 'queued_command' } },
  settledLater,
  { ...settledLater, message: { ...(settledLater.message as object), stop_reason: 'end_turn' } },
  { type: 'turn-end', sessionId: SESSION, turnId: T1, status: 'completed', timestamp: tick() },
  { type: 'system', subtype: 'compact_boundary', uuid: uuid(20), timestamp: tick(), sessionId: SESSION, content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 4321 } },
  { type: 'user', uuid: uuid(21), timestamp: tick(), sessionId: SESSION, isCompactSummary: true, message: { role: 'user', content: 'A summary of what came before.' } },
  queue('enqueue', P4, '/model'),
  queue('dequeue', P4),
  { type: 'turn-start', sessionId: SESSION, turnId: T2, timestamp: tick() },
  { type: 'user', uuid: uuid(30), timestamp: tick(), sessionId: SESSION, isMeta: true, message: { role: 'user', content: '<local-command-caveat>not a request</local-command-caveat>' } },
  { type: 'user', uuid: uuid(31), timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'The /model command needs the foreground session.' } },
  { type: 'turn-end', sessionId: SESSION, turnId: T2, status: 'refused', timestamp: tick() },
  { type: 'last-prompt', lastPrompt: 'write it', sessionId: SESSION },
  { ...queue('enqueue', P5), content: undefined },
  queue('dequeue', P5),
  { type: 'turn-start', sessionId: SESSION, turnId: T3, timestamp: tick() },
  { type: 'user', uuid: P5, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: [{ type: 'text', text: 'a line in blocks' }] } },
  { ...queue('enqueue', P6), content: undefined },
  queue('remove', P6),
  { type: 'attachment', uuid: uuid(92), timestamp: tick(), sessionId: SESSION, attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'blocks taken in mid-turn' }], source_uuid: P6, sentAt: '2026-12-12T06:00:01.000Z' } },
  queue('enqueue', 'msg-7', 'a line a host program named itself'),
  queue('remove', 'msg-7'),
  { type: 'turn-end', sessionId: SESSION, turnId: T3, status: 'completed', timestamp: tick() },
]

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-log-')))
try {
  const whole = encodeSeedTranscript(ROWS, SESSION)
  const file = join(scratch, `${SESSION}.jsonl`)
  writeFileSync(file, whole)

  const project = (path: string, budget: number, session = SESSION): Logged[] => {
    const projection = createProjection(session)
    const logged: Logged[] = []
    let offset = 0
    for (;;) {
      const read = readTranscript(path, offset, budget)
      offset = read.next
      for (const record of read.records) {
        for (const entered of projection.take(record)) logged.push({ n: logged.length + 1, at: entered.at, entry: entered.entry })
      }
      if (!read.more) return logged
    }
  }
  const first = project(file, Infinity)
  const shape = first.map(logged => (logged.entry.is === 'row' ? `${logged.entry.row.type}${'state' in logged.entry.row ? `:${logged.entry.row.state}` : ''}` : logged.entry.is))
  const expected = ['queued', 'prompt', 'turn:started', 'text', 'tool_call', 'step', 'queued', 'queued', 'withdrawn', 'tool_result', 'prompt', 'text', 'step', 'outcome', 'compaction:ended', 'queued', 'prompt', 'turn:started', 'outcome', 'turn:started', 'prompt', 'prompt', 'queued', 'prompt', 'outcome']
  check('each stored record gives the entries the wire names for it, in the transcript\'s order', j(shape) === j(expected), `${j(shape)} where ${j(expected)} was expected`)
  const seqs = first.flatMap(logged => (logged.entry.is === 'row' ? [logged.entry.row.seq] : []))
  check('the numbers run from 1 with no hole, and the rows count themselves from 1 in their seq', first.every((logged, at) => logged.n === at + 1) && seqs.every((seq, at) => seq === at + 1), `${j(first.map(logged => logged.n))} · ${j(seqs)}`)

  const entry = (n: number): Logged['entry'] | undefined => first[n - 1]?.entry
  const promptIds = first.flatMap(logged => (logged.entry.is === 'queued' || logged.entry.is === 'prompt' ? [`${logged.entry.is}:${logged.entry.prompt.id}`] : logged.entry.is === 'withdrawn' ? [`withdrawn:${logged.entry.id}:${logged.entry.why}`] : []))
  check('a line comes back under the id it was sent with: queued then prompt when a turn takes it, at its start or in its middle, and withdrawn when it is taken back', j(promptIds.slice(0, 8)) === j([`queued:${P1}`, `prompt:${P1}`, `queued:${P2}`, `queued:${P3}`, `withdrawn:${P3}:taken_back`, `prompt:${P2}`, `queued:${P4}`, `prompt:${P4}`]), j(promptIds))
  const restarted = join(scratch, 'restarted.jsonl')
  writeFileSync(restarted, encodeSeedTranscript([queue('enqueue', P1, 'a line its runner lost'), { ...queue('pop', P1), reason: 'lost' }, queue('enqueue', P2, 'a line carried by an older build'), queue('enqueue', P2, 'a line carried by an older build'), queue('dequeue', P2)], SESSION))
  const acrossRestarts = project(restarted, Infinity).flatMap(logged => (logged.entry.is === 'queued' || logged.entry.is === 'prompt' ? [`${logged.entry.is}:${logged.entry.prompt.id}`] : logged.entry.is === 'withdrawn' ? [`withdrawn:${logged.entry.id}:${logged.entry.why}`] : []))
  check('a line its runner wrote as lost is withdrawn as ended, and a line an older build wrote twice when it carried it is queued once and taken once', j(acrossRestarts) === j([`queued:${P1}`, `withdrawn:${P1}:ended`, `queued:${P2}`, `prompt:${P2}`]), j(acrossRestarts))
  const blocks = first.flatMap(logged => (logged.entry.is === 'prompt' && typeof logged.entry.prompt.content !== 'string' ? [`${logged.entry.prompt.id}:${j(logged.entry.prompt.content)}`] : []))
  check('a line sent as blocks comes back as its prompt, whether a turn takes it at its start or in its middle', j(blocks) === j([`${P5}:${j([{ type: 'text', text: 'a line in blocks' }])}`, `${P6}:${j([{ type: 'text', text: 'blocks taken in mid-turn' }])}`]), j(blocks))
  const foreign = promptIds.slice(10)
  const made = /^queued:([0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(foreign[0] ?? '')?.[1]
  check('a line stored under an id that is no UUID is given one made from that id, the same wherever it is named', made !== undefined && j(foreign) === j([`queued:${made}`, `prompt:${made}`]), j(foreign))
  const turn = entry(3)
  check('a turn\'s start names the turn, the lines it took and the model the session is on', turn?.is === 'row' && turn.row.type === 'turn' && turn.row.turn_id === T1 && j(turn.row.message_ids) === j([P1]) && turn.row.model === 'claude-opus-4-8', j(turn))
  const text = entry(12)
  const steps = first.filter(logged => logged.entry.is === 'row' && logged.entry.row.type === 'step')
  check('a message written twice, first open and then with its stop reason, is one text row and one step', text?.is === 'row' && text.row.type === 'text' && text.row.text === 'FIRST-DONE.' && j(text.row.in_reply_to) === j([{ id: P2, at: '2026-12-12T06:00:00.063Z' }]) && steps.length === 2 && first.filter(logged => logged.entry.is === 'row' && logged.entry.row.type === 'text').length === 2, j(first.filter(logged => logged.entry.is === 'row' && (logged.entry.row.type === 'text' || logged.entry.row.type === 'step'))))
  const call = entry(5)
  check('a call keeps its block\'s place in its message', call?.is === 'row' && call.row.type === 'tool_call' && call.row.block === 1 && call.row.call_id === 'toolu_1' && call.row.tool === 'Write', j(call))
  const result = entry(10)
  check('a long tool output is cut as the runner cuts a cell\'s, and the call it answers is named', result?.is === 'row' && result.row.type === 'tool_result' && result.row.call_id === 'toolu_1' && result.row.status === 'ok' && result.row.output.length < LONG.length / 4 && result.row.output.startsWith('line 0 of a long tool output'), result?.is === 'row' && result.row.type === 'tool_result' ? `${result.row.output.length} of ${LONG.length} characters` : j(result))
  const ended = entry(14)
  check('a turn\'s end is its outcome: the stored status, the steps and usage of its records, the last stop reason', ended?.is === 'row' && ended.row.type === 'outcome' && ended.row.turn_id === T1 && ended.row.status === 'completed' && ended.row.steps === 2 && ended.row.stop === 'end_turn' && ended.row.usage.input_tokens === 26 && ended.row.usage.output_tokens === 10, j(ended))
  const refused = entry(19)
  check('a refused command\'s outcome carries the words the session stored for it', refused?.is === 'row' && refused.row.type === 'outcome' && refused.row.status === 'refused' && refused.row.error?.message === 'The /model command needs the foreground session.', j(refused))
  const fold = entry(15)
  check('a compaction is one row and takes no number from what came before it', fold?.is === 'row' && fold.row.type === 'compaction' && fold.row.state === 'ended' && fold.row.trigger === 'auto' && fold.row.tokens_before === 4321, j(fold))

  const unread = first.flatMap(logged => {
    const read = readJson(machineFrame, j({ kind: 'entry', chat: `1.${SESSION}`, n: logged.n, at: logged.at, entry: logged.entry }), 'frame')
    return read.ok ? [] : [`${logged.n}: ${faultText(read.fault)}`]
  })
  check('every entry, sent as a frame, is read by the wire\'s own reader', unread.length === 0, unread.join(' | '))

  const SHARED_NOTE = isolationAwarenessNote({ isolation: 'shared', workspaceId: '/work/site' })
  const WORKTREE_NOTE = isolationAwarenessNote({ isolation: 'worktree-isolated', workspaceId: '/work/site', branchName: 'mercury/d0fc63d7' })
  const HIS_FIRST = 'Read the home page and tell me what it says.'
  const HIS_LATER = '[ground] is a word I typed myself\n\nand this is the rest of my line'
  const begunBy = (name: string, firstContent: unknown, queuedWords: string | undefined): Logged[] => {
    const at = join(scratch, `${name}.jsonl`)
    writeFileSync(
      at,
      encodeSeedTranscript(
        [
          { ...queue('enqueue', P1), content: queuedWords },
          queue('dequeue', P1),
          { type: 'turn-start', sessionId: SESSION, turnId: T1, timestamp: tick() },
          { type: 'user', uuid: P1, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: firstContent } },
          said(1, 'msg_1', 'Read.', 'end_turn'),
          { type: 'turn-end', sessionId: SESSION, turnId: T1, status: 'completed', timestamp: tick() },
          queue('enqueue', P2, HIS_LATER),
          queue('dequeue', P2),
          { type: 'turn-start', sessionId: SESSION, turnId: T2, timestamp: tick() },
          { type: 'user', uuid: P2, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: HIS_LATER } },
          { type: 'turn-end', sessionId: SESSION, turnId: T2, status: 'completed', timestamp: tick() },
        ],
        SESSION,
      ),
    )
    return project(at, Infinity)
  }
  const linesOf = (logged: Logged[]): string[] => logged.flatMap(told => (told.entry.is === 'queued' || told.entry.is === 'prompt' ? [`${told.entry.is}: ${j(told.entry.prompt.content)}`] : []))
  const inShared = linesOf(begunBy('noted-shared', `${SHARED_NOTE}\n\n${HIS_FIRST}`, `${SHARED_NOTE}\n\n${HIS_FIRST}`))
  const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
  const inWorktree = linesOf(begunBy('noted-worktree', [{ type: 'text', text: WORKTREE_NOTE }, { type: 'text', text: HIS_FIRST }, picture], undefined))
  check(
    'a chat\'s first line is his words alone: the note Mercury puts before it for the model, about the folder it works in, is not his line, whether the line is words or blocks, and a picture in it is named without its bytes; and a later line of his that begins with the same mark is left whole',
    j(inShared) === j([`queued: ${j(HIS_FIRST)}`, `prompt: ${j(HIS_FIRST)}`, `queued: ${j(HIS_LATER)}`, `prompt: ${j(HIS_LATER)}`]) && j(inWorktree) === j([`prompt: ${j([{ type: 'text', text: HIS_FIRST }, { type: 'image', media_type: 'image/png', data: '' }])}`, `queued: ${j(HIS_LATER)}`, `prompt: ${j(HIS_LATER)}`]),
    `${j(inShared)} · ${j(inWorktree)}`,
  )

  check('read a record at a time, the log is the same entries under the same numbers', j(project(file, 1)) === j(first), j(project(file, 1).map(logged => logged.n)))

  const growing = join(scratch, 'growing.jsonl')
  writeFileSync(growing, '')
  const noAsks = (): AsksHeard => ({ open: [], settled: [], unwaited: new Set<string>() })
  const BEFORE_EVERY_LINE = new Date(0).toISOString()
  const log = openChatLog(SESSION, growing, join(scratch, 'growing-asks.jsonl'), noAsks, { whole: true, since: BEFORE_EVERY_LINE })
  const bytes = Buffer.from(whole, 'utf8')
  let drifted = ''
  for (let at = 0; at < bytes.length; at += 211) {
    appendFileSync(growing, bytes.subarray(at, at + 211))
    await log.read()
    for (let n = 1; n <= log.head(); n++) {
      if (drifted === '' && j(log.entry(n)) !== j(first[n - 1])) drifted = `entry ${n} after ${Math.min(at + 211, bytes.length)} bytes: ${j(log.entry(n))} where ${j(first[n - 1])} stands`
    }
  }
  check('followed as it grows, cut anywhere in a line, the log never renumbers an entry and ends as the whole read does', drifted === '' && log.head() === first.length, drifted || `${log.head()} entries where ${first.length} stand`)
  const facts = log.facts(0)
  check('a log knows its head, its last line and who said it, and counts the replies of Mercury’s main thread after its mark', facts?.head === first.length && facts.last?.from === 'you' && facts.last.text === 'a line a host program named itself' && facts.unread === 2, j(facts))
  const mercurySaid = first.flatMap(logged => (logged.entry.is === 'row' && logged.entry.row.type === 'text' && logged.entry.row.parent_call_id === undefined ? [logged.n] : []))
  check('a mark at the first reply leaves only the second unread, and a mark at the head leaves nothing', mercurySaid.length === 2 && log.facts(mercurySaid[0]!)?.unread === 1 && log.facts(log.head())?.unread === 0, j({ mercurySaid, atFirst: log.facts(mercurySaid[0]!), atHead: log.facts(log.head()) }))
  const light = openChatLog(SESSION, file, join(scratch, 'light-asks.jsonl'), noAsks, { whole: false, since: BEFORE_EVERY_LINE })
  await light.read()
  check('a log that keeps no entries counts the same head, last line and unread as one that keeps them all', j(light.facts(0)) === j(facts) && light.entry(1) === undefined, j(light.facts(0)))
  const afterEveryLine = openChatLog(SESSION, file, join(scratch, 'after-asks.jsonl'), noAsks, { whole: false, since: new Date(Date.parse(first.at(-1)!.at) + 1).toISOString() })
  await afterEveryLine.read()
  check('a log first read after the door was first enabled has its whole history as its baseline, and one begun after has none', afterEveryLine.baseline() === first.length && light.baseline() === 0, j({ after: afterEveryLine.baseline(), before: light.baseline() }))
  const comeBack = join(scratch, 'come-back.jsonl')
  writeFileSync(
    comeBack,
    encodeSeedTranscript(
      [
        queue('enqueue', P1, 'a line after a restart'),
        queue('dequeue', P1),
        { type: 'turn-start', sessionId: SESSION, turnId: T1, timestamp: tick() },
        { type: 'user', uuid: P1, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'a line after a restart' } },
        { ...createAssistantMessage({ content: NO_RESPONSE_REQUESTED }), timestamp: tick(), sessionId: SESSION },
        said(95, 'msg_resumed', 'The reply to it.', 'end_turn'),
        { type: 'turn-end', sessionId: SESSION, turnId: T1, status: 'completed', timestamp: tick() },
      ],
      SESSION,
    ),
  )
  const resumedRows = project(comeBack, Infinity).flatMap(logged => (logged.entry.is === 'row' ? [logged.entry.row] : []))
  const resumedLog = openChatLog(SESSION, comeBack, join(scratch, 'come-back-asks.jsonl'), noAsks, { whole: false, since: BEFORE_EVERY_LINE })
  await resumedLog.read()
  const resumedFacts = resumedLog.facts(0)
  check(
    'the reply Mercury puts in for itself when a session comes back after a line it never answered is no entry, as at the computer: the turn shows only its real reply and counts one step, and the chat reads that reply as its last line and 1 unread',
    j(resumedRows.flatMap(row => (row.type === 'text' ? [row.text] : []))) === j(['The reply to it.']) && resumedRows.find(row => row.type === 'outcome')?.steps === 1 && resumedFacts?.unread === 1 && resumedFacts.last?.text === 'The reply to it.',
    j({ rows: resumedRows.map(row => row.type), resumedFacts }),
  )

  const crowded = join(scratch, 'crowded.jsonl')
  const crowdedRows = Array.from({ length: 9000 }, (_, at) => said(20_000 + at, `msg_crowded_${at}`, `A reply among many, the ${at}th, ${'and some words '.repeat(16)}`, 'end_turn'))
  writeFileSync(crowded, encodeSeedTranscript(crowdedRows, SESSION))
  const crowd = Array.from({ length: 40 }, (_, at) => {
    const path = join(scratch, `crowd-${at}.jsonl`)
    linkSync(crowded, path)
    return openChatLog(SESSION, path, join(scratch, `crowd-${at}-asks.jsonl`), noAsks, { whole: false, since: BEFORE_EVERY_LINE })
  })
  let loopTurns = 0
  let movedInOneTurn = 0
  let heads = crowd.map(each => each.head())
  let crowdReads = true
  const loopTurned = (): void => {
    const now = crowd.map(each => each.head())
    movedInOneTurn = Math.max(movedInOneTurn, now.filter((head, at) => head !== heads[at]).length)
    heads = now
    loopTurns += 1
    if (crowdReads) setImmediate(loopTurned)
  }
  setImmediate(loopTurned)
  await Promise.all(crowd.map(each => each.read()))
  crowdReads = false
  loopTurned()
  check(
    `forty chats read at once (${Math.round((statSync(crowded).size * crowd.length) / 1e6)} MB) are read one slice of one chat per turn of the daemon's loop: in no turn did the log of more than one chat move (the most was ${movedInOneTurn}, over ${loopTurns} turns), and each chat counts all its replies`,
    movedInOneTurn === 1 && crowd.every(each => each.facts(0)?.unread === 9000),
    j({ movedInOneTurn, loopTurns, facts: crowd.slice(0, 2).map(each => each.facts(0)?.unread) }),
  )

  const CHAT = `1.${SESSION}` as ChatId
  const live = join(scratch, 'live.jsonl')
  const half = whole.split('\n').slice(0, 14).join('\n') + '\n'
  writeFileSync(live, half)
  const changed: string[] = []
  const LIVE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const daemonDir = join(scratch, 'daemon')
  mkdirSync(daemonDir, { recursive: true })
  const speaking = join(scratch, 'speaking.jsonl')
  const SAID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const spoken = join(scratch, 'spoken.jsonl')
  const sent: Array<Record<string, unknown>> = []
  const replies: Array<Record<string, unknown> | Error> = []
  const answered = (): Promise<Record<string, unknown>> => {
    const reply = replies.shift() ?? { ok: false, code: 'ENOCONN', error: 'no reply was scripted' }
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)
  }
  const profile: ServedProfile = { id: 1, name: 'Proof', home: scratch, daemonDir, own: true, rpc: ((request: Record<string, unknown>) => (sent.push(request), answered())) as unknown as ServedProfile['rpc'] }
  const linesFile = join(scratch, 'door', 'chat', 'lines.jsonl')
  const lines = openLines(linesFile)
  const JOINED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const LEAVING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const LEFT = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  const ASKING = '99999999-9999-4999-8999-999999999999'
  const asking = join(scratch, 'asking.jsonl')
  const folder = join(scratch, 'door')
  const joining = join(scratch, 'joining.jsonl')
  const long = join(scratch, 'long.jsonl')
  const listed = new Map([[SESSION, live], [LIVE, speaking], [JOINED, joining], [LEAVING, long], [LEFT, long], [SAID, spoken], [ASKING, asking]])
  const place = (chat: { session: string }): { transcript: string; workspace: string } | null => {
    const transcript = listed.get(chat.session)
    return transcript === undefined ? null : { transcript, workspace: scratch }
  }
  const watches = createWatches({ place, chatChanged: chat => void changed.push(chat.session), profile: id => (id === 1 ? profile : null), folder }, lines)
  const FOLDER = '1.0123456789ab' as FolderId
  const begunChats: string[] = []
  const marks: string[] = []
  const phoneLine = (chat: { session: string }): { taken(): void; dropped(): void } => {
    marks.push(`${chat.session} marked with ${sent.length} sent`)
    return { taken: () => void marks.push(`taken with ${sent.length} sent`), dropped: () => void marks.push(`dropped with ${sent.length} sent`) }
  }
  const phoneStart = (): ((chat: { session: string }) => void) => {
    marks.push(`a token with ${sent.length} sent`)
    return chat => void marks.push(`${chat.session} begun with ${sent.length} sent`)
  }
  const acts = createActs({ place, profile: id => (id === 1 ? profile : null), workspaceOf: folder => (folder === FOLDER ? { profile: 1, workspace: scratch } : null), chatChanged: chat => void begunChats.push(chat.session), phoneLine, phoneStart }, lines, watches, 150)
  type Told = { frames: MachineFrame[]; refused: string[]; unsent: number; weighed: number; close: () => void; phone: Connection }
  const phone = (device: string): Told => {
    const closing: Array<() => void> = []
    const told: Told = {
      frames: [],
      refused: [],
      unsent: 0,
      weighed: 0,
      close: () => closing.forEach(then => then()),
      phone: {
        device: device as DeviceId,
        life: device,
        tell: frame => void told.frames.push(frame),
        backlog: () => {
          told.weighed += 1
          return told.unsent
        },
        refuse: words => void told.refused.push(words),
        onClose: then => void closing.push(then),
      },
    }
    return told
  }
  const until = async (held: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + 10_000
    while (!held() && Date.now() < deadline) await Bun.sleep(10)
    return held()
  }
  const numbers = (told: Told): number[] => told.frames.flatMap(frame => (frame.kind === 'entry' ? [frame.n] : []))
  const watching = (told: Told): number[] => told.frames.flatMap(frame => (frame.kind === 'watching' ? [frame.head] : []))
  const entries = (told: Told): Array<{ n: number; entry: Logged['entry'] }> => told.frames.flatMap(frame => (frame.kind === 'entry' ? [{ n: frame.n, entry: frame.entry }] : []))
  const halfHead = project(live, Infinity).length

  const one = phone('one')
  watches.watch(one.phone, { kind: 'watch', chat: CHAT, after: 0 })
  await until(() => watching(one).length === 1)
  check('a watch from 0 is answered with every entry in order and then watching, whose head is the last number', j(numbers(one)) === j(Array.from({ length: halfHead }, (_, at) => at + 1)) && j(watching(one)) === j([halfHead]) && one.frames.at(-1)?.kind === 'watching', `${j(numbers(one))} then watching ${j(watching(one))}, head ${halfHead}`)
  check('what a chat\'s log holds is what the directory is told of it', j(watches.facts({ profile: 1, session: SESSION })?.head) === j(halfHead), j(watches.facts({ profile: 1, session: SESSION })))

  const two = phone('two')
  watches.watch(two.phone, { kind: 'watch', chat: CHAT, after: halfHead - 3 })
  await until(() => watching(two).length === 1)
  check('a phone that comes back with the last number it holds is sent exactly what it missed', j(numbers(two)) === j([halfHead - 2, halfHead - 1, halfHead]) && j(watching(two)) === j([halfHead]), `${j(numbers(two))} then watching ${j(watching(two))}`)
  const same = entries(two).every(told => j(told.entry) === j(entries(one).find(held => held.n === told.n)?.entry))
  check('and each is the entry the first phone holds under that number', same, j(two.frames))

  appendFileSync(live, whole.slice(half.length))
  await until(() => numbers(one).at(-1) === first.length && numbers(two).at(-1) === first.length)
  check('what the session logs next reaches every watcher as the next numbers, and the directory is told the chat moved', j(numbers(one)) === j(first.map(logged => logged.n)) && numbers(two).at(-1) === first.length && j(entries(one).map(told => told.entry)) === j(first.map(logged => logged.entry)) && changed.includes(SESSION), `${j(numbers(one))} · ${j(numbers(two))} · changed ${j(changed)}`)

  writeFileSync(joining, half)
  const early = phone('early')
  watches.watch(early.phone, { kind: 'watch', chat: `1.${JOINED}` as ChatId, after: 0 })
  await until(() => watching(early).length === 1)
  const joiner = phone('joiner')
  appendFileSync(joining, whole.slice(half.length))
  watches.watch(joiner.phone, { kind: 'watch', chat: `1.${JOINED}` as ChatId, after: 0 })
  await until(() => watching(joiner).length === 1)
  await until(() => numbers(early).at(-1) === first.length)
  check('a phone that joins a chat just as it grows does not take the new rows from a phone already watching it', numbers(joiner).at(-1) === first.length && numbers(early).at(-1) === first.length, `the joining phone holds ${numbers(joiner).at(-1)}, the earlier one ${numbers(early).at(-1)}, of ${first.length}`)
  early.close()
  joiner.close()

  writeFileSync(long, encodeSeedTranscript(Array.from({ length: 20 }, (_, at) => said(100 + at, `msg_long_${at}`, 'long words '.repeat(6000), 'end_turn')), LEAVING))
  const stranded = phone('stranded')
  watches.watch(stranded.phone, { kind: 'watch', chat: `1.${LEAVING}` as ChatId, after: 0 })
  listed.delete(LEAVING)
  watches.left({ profile: 1, session: LEAVING })
  await until(() => stranded.frames.length > 0)
  const told = (phone: Told): string => {
    const counts = new Map<string, number>()
    for (const frame of phone.frames) {
      const named = `${frame.kind}${'chat' in frame ? ` of ${frame.chat}` : ''}`
      counts.set(named, (counts.get(named) ?? 0) + 1)
    }
    return counts.size === 0 ? 'nothing' : [...counts].map(([named, count]) => `${count} ${named}`).join(', ')
  }
  check('a chat that leaves the listing while it is still being read for a phone answers that phone gone, not a log', j(stranded.frames.map(frame => frame.kind)) === j(['gone']) && watches.facts({ profile: 1, session: LEAVING }) === null, told(stranded))

  const longHead = project(long, Infinity).length
  const quitter = phone('quitter')
  const staying = phone('staying')
  watches.watch(quitter.phone, { kind: 'watch', chat: `1.${LEFT}` as ChatId, after: 0 })
  watches.unwatch(quitter.phone)
  watches.watch(staying.phone, { kind: 'watch', chat: `1.${LEFT}` as ChatId, after: 0 })
  await until(() => watching(staying).length === 1)
  check('a phone that stops watching while the chat is still being read for it is sent nothing of that chat, and a phone that asked after it is served', quitter.frames.length === 0 && j(watching(staying)) === j([longHead]), `${told(quitter)} · ${told(staying)}`)

  const turning = phone('turning')
  turning.unsent = 2 * 1024 * 1024
  watches.watch(turning.phone, { kind: 'watch', chat: CHAT, after: 0 })
  await until(() => turning.weighed > 0)
  watches.watch(turning.phone, { kind: 'watch', chat: `1.${JOINED}` as ChatId, after: 0 })
  turning.unsent = 0
  await until(() => watching(turning).length > 0)
  check('a phone that turns to another chat while its link is slow is sent the chat it turned to and nothing of the one it left', turning.frames.every(frame => 'chat' in frame && frame.chat === `1.${JOINED}`) && j(watching(turning)) === j([first.length]), told(turning))
  quitter.close()
  staying.close()
  turning.close()

  const ending = createWatches({ place, chatChanged: () => {}, profile: () => null, folder: join(scratch, 'ending-door') }, lines)
  const last = phone('last')
  ending.watch(last.phone, { kind: 'watch', chat: CHAT, after: 0 })
  ending.end()
  await new Promise(resolve => setImmediate(resolve))
  check('a watch that arrives as the door ends is told nothing and leaves no chat open behind it', last.frames.length === 0 && ending.facts({ profile: 1, session: SESSION }) === null, `${told(last)} · ${j(ending.facts({ profile: 1, session: SESSION }))}`)

  watches.unwatch(two.phone)
  const three = phone('three')
  watches.watch(three.phone, { kind: 'watch', chat: `1.${P1}` as ChatId, after: 0 })
  watches.watch(three.phone, { kind: 'watch', chat: CHAT, after: first.length + 5 })
  await until(() => three.frames.length === 2)
  check('a chat that is not listed, and a number the log never reached, are answered gone and nothing else', j(three.frames) === j([{ kind: 'gone', chat: `1.${P1}` }, { kind: 'gone', chat: CHAT }]), j(three.frames))

  const before = two.frames.length
  listed.delete(SESSION)
  watches.left({ profile: 1, session: SESSION })
  check('a chat that leaves the listing tells its watchers gone, and a phone that had left it nothing', one.frames.at(-1)?.kind === 'gone' && two.frames.length === before && watches.facts({ profile: 1, session: SESSION }) === null, `${j(one.frames.at(-1))} · ${two.frames.length - before} frames to the phone that left`)
  one.close()

  const TALK = `1.${LIVE}` as ChatId
  const thought = { type: 'assistant', uuid: uuid(40), timestamp: tick(), sessionId: LIVE, message: { id: 'msg_live', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'thinking', thinking: 'A thought.', signature: 'sig' }], stop_reason: null, usage: USAGE } }
  writeFileSync(speaking, encodeSeedTranscript([queue('enqueue', P1, 'say hello'), queue('dequeue', P1), { type: 'turn-start', sessionId: LIVE, turnId: T1, timestamp: tick() }, thought], LIVE))
  const seat = seatOf('concourse-w-proof')
  seat.sessionId = LIVE
  const stream = (row: Record<string, unknown> & { type: string }): void => onSeatPartialRow(seat, row, daemonDir)
  type Piece = { offset: number; type: string; message: string; block: number | null; text: string | null }
  const pieces = (told: Told): Piece[] => told.frames.flatMap(frame => (frame.kind === 'partial' ? [{ offset: frame.offset, type: frame.row.type, message: frame.row.message_id, block: 'block' in frame.row ? frame.row.block : null, text: 'text' in frame.row ? frame.row.text : null }] : []))
  const heard = (told: Told, message: string): string => pieces(told).filter(piece => piece.type === 'text_delta' && piece.message === message).reduce((text, piece) => text.slice(0, piece.offset) + piece.text, '')

  const four = phone('four')
  watches.watch(four.phone, { kind: 'watch', chat: TALK, after: 0 })
  await until(() => watching(four).length === 1)
  stream({ type: 'block_start', message_id: 'msg_live', block: 0, of: 'reasoning' })
  stream({ type: 'block_start', message_id: 'msg_live', block: 1, of: 'text' })
  stream({ type: 'text_delta', message_id: 'msg_live', block: 1, text: 'Hello ' })
  await until(() => heard(four, 'msg_live') === 'Hello ')
  const tailNow = readSessionTail(LIVE, daemonDir)
  check('the tail file a daemon publishes names the text block it carries', tailNow?.text === 'Hello ' && tailNow.messageId === 'msg_live' && tailNow.textBlock === 1 && tailNow.textBlockAt === 0, j(tailNow))
  check('live text reaches a watcher as its block\'s start and then its words, at the offset where they go', j(pieces(four)) === j([{ offset: 0, type: 'block_start', message: 'msg_live', block: 1, text: null }, { offset: 0, type: 'text_delta', message: 'msg_live', block: 1, text: 'Hello ' }]), j(pieces(four)))
  stream({ type: 'text_delta', message_id: 'msg_live', block: 1, text: 'there.' })
  await until(() => heard(four, 'msg_live') === 'Hello there.')
  check('more words come as a delta at the end of what was sent', j(pieces(four).at(-1)) === j({ offset: 6, type: 'text_delta', message: 'msg_live', block: 1, text: 'there.' }), j(pieces(four)))

  const five = phone('five')
  watches.watch(five.phone, { kind: 'watch', chat: TALK, after: 0 })
  await until(() => heard(five, 'msg_live') === 'Hello there.')
  check('a phone that opens the chat in mid-sentence is told, after watching, the block\'s start and its words so far as one delta at 0', five.frames.findIndex(frame => frame.kind === 'watching') < five.frames.findIndex(frame => frame.kind === 'partial') && j(pieces(five)) === j([{ offset: 0, type: 'block_start', message: 'msg_live', block: 1, text: null }, { offset: 0, type: 'text_delta', message: 'msg_live', block: 1, text: 'Hello there.' }]), j(five.frames.map(frame => frame.kind)) + j(pieces(five)))

  appendFileSync(speaking, encodeSeedTranscript([{ type: 'assistant', uuid: uuid(41), timestamp: tick(), sessionId: LIVE, message: { id: 'msg_live', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text: 'Hello there.' }], stop_reason: 'end_turn', usage: USAGE } }], LIVE))
  const committed = (told: Told): number => told.frames.findIndex(frame => frame.kind === 'entry' && frame.entry.is === 'row' && frame.entry.row.type === 'text' && frame.entry.row.message_id === 'msg_live' && frame.entry.row.block === 1)
  await until(() => committed(four) >= 0 && committed(five) >= 0)
  stream({ type: 'text_delta', message_id: 'msg_live', block: 1, text: ' Late words.' })
  stream({ type: 'block_start', message_id: 'msg_two', block: 0, of: 'text' })
  stream({ type: 'text_delta', message_id: 'msg_two', block: 0, text: 'Oops' })
  await until(() => heard(four, 'msg_two') === 'Oops')
  const late = four.frames.slice(committed(four)).filter(frame => frame.kind === 'partial' && frame.row.message_id === 'msg_live')
  check('the text row that commits a block carries the block the live text named, and no live text of that block follows it', committed(four) >= 0 && late.length === 0 && heard(four, 'msg_two') === 'Oops', `text row at frame ${committed(four)}, then ${j(late)}`)
  stream({ type: 'retracted', message_id: 'msg_two' })
  await until(() => pieces(four).at(-1)?.type === 'retracted')
  check('a reply the session takes back is told as retracted', j(pieces(four).at(-1)) === j({ offset: 0, type: 'retracted', message: 'msg_two', block: null, text: null }), j(pieces(four).at(-1)))

  stream({ type: 'block_start', message_id: 'msg_three', block: 0, of: 'text' })
  stream({ type: 'text_delta', message_id: 'msg_three', block: 0, text: 'One.' })
  stream({ type: 'block_start', message_id: 'msg_three', block: 1, of: 'tool_call' })
  stream({ type: 'block_start', message_id: 'msg_three', block: 2, of: 'text' })
  stream({ type: 'text_delta', message_id: 'msg_three', block: 2, text: 'Two.' })
  await until(() => pieces(four).some(piece => piece.message === 'msg_three' && piece.block === 2 && piece.text === 'Two.'))
  const second = readSessionTail(LIVE, daemonDir)
  const twoAt = pieces(four).find(piece => piece.message === 'msg_three' && piece.block === 2 && piece.type === 'text_delta')
  check('a message\'s second text block is its own block: the tail says where its words begin, and its live text starts again at 0', second?.text === 'One.Two.' && second.textBlock === 2 && second.textBlockAt === 4 && j(twoAt) === j({ offset: 0, type: 'text_delta', message: 'msg_three', block: 2, text: 'Two.' }), `${j(second)} · ${j(pieces(four).filter(piece => piece.message === 'msg_three'))}`)
  const unreadPartials = [...four.frames, ...five.frames].flatMap(frame => {
    if (frame.kind !== 'partial') return []
    const read = readJson(machineFrame, j(frame), 'frame')
    return read.ok ? [] : [faultText(read.fault)]
  })
  check('every live frame is read by the wire\'s own reader', unreadPartials.length === 0, unreadPartials.join(' | '))
  four.close()
  five.close()

  const TALKED = `1.${SAID}` as ChatId
  const L1 = '77777777-7777-4777-8777-777777777777'
  const L2 = '88888888-8888-4888-8888-888888888888'
  const line = (id: string, words: string): { type: 'prompt'; id: string; content: string; sent_at: string; origin: { kind: string; device: string } } => ({ type: 'prompt', id, content: words, sent_at: '2026-12-12T06:10:00.000Z', origin: { kind: 'phone', device: 'sender' } })
  const sender = phone('sender')
  await acts.say(sender.phone, { kind: 'say', op: 'op-0', chat: `1.${P1}` as ChatId, prompt: line(L1, 'to nobody') })
  check('a line for a chat that is not listed is refused as no such chat, and nothing is sent to a daemon', j(sender.frames) === j([{ kind: 'receipt', op: 'op-0', receipt: { to: 'refused', why: 'no_such_chat' } }]) && sent.length === 0, `${j(sender.frames)} · ${j(sent)}`)
  const unreadLine = readJson(phoneFrame, j({ kind: 'say', op: 'op-1', chat: TALKED, prompt: line('0123456789abcdef0123456789abcdef', 'under an id that is no UUID') }), 'frame')
  check('a line whose id is not a UUID is no frame of the wire, so none reaches a session', !unreadLine.ok && faultText(unreadLine.fault).includes('a UUID for its id'), j(unreadLine))
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: L1, state: 'working', stateRevision: 2 })
  await acts.say(sender.phone, { kind: 'say', op: 'op-2', chat: TALKED, prompt: line(L1, 'hello from the phone') })
  check('a line is sent as the terminal sends one: the session\'s dispatch, under the phone\'s own id, as the operator\'s words', j(sent) === j([{ op: 'sessionDispatch', clientMessageId: L1, prompt: 'hello from the phone', workspaceDir: '', targetSessionId: SAID, by: 'operator:phone:sender', sentAt: '2026-12-12T06:10:00.000Z' }]) && j(sender.frames.at(-1)) === j({ kind: 'receipt', op: 'op-2', receipt: { to: 'say', result: { accepted: true } } }), `${j(sent)} · ${j(sender.frames.at(-1))}`)
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: L1, state: 'working', stateRevision: 2, replay: 'replayed' })
  await acts.say(sender.phone, { kind: 'say', op: 'op-3', chat: TALKED, prompt: line(L1, 'hello from the phone') })
  check('the same line sent again is answered as a duplicate', j(sender.frames.at(-1)) === j({ kind: 'receipt', op: 'op-3', receipt: { to: 'say', result: { accepted: false, reason: 'duplicate' } } }), j(sender.frames.at(-1)))
  const receipts = sender.frames.length
  replies.push({ ok: false, code: 'EUNCONFIRMED', error: 'The runner has not confirmed this message.' })
  await acts.say(sender.phone, { kind: 'say', op: 'op-4', chat: TALKED, prompt: line(L2, 'not yet confirmed') })
  check('a line the session has not confirmed gets no receipt: it is not said to be taken, nor refused', sender.frames.length === receipts && sent.length === 3, j(sender.frames.slice(receipts)))

  const refusedWith = async (op: string, id: string, error: string, more: Record<string, unknown> = {}): Promise<string> => {
    const before = sender.frames.length
    replies.push({ ok: false, code: 'EREFUSED', error, state: 'failed', stateRevision: 3, ...more })
    await acts.say(sender.phone, { kind: 'say', op, chat: TALKED, prompt: line(id, 'a line the session cannot take') })
    return j(sender.frames.slice(before))
  }
  const NOT_REVIVED = 'the session could not be revived: its transcript is lost'
  const NO_RUNNER = 'the session has no live runner — a replay revives it and delivers into the same chat'
  const runnerId = 'concourse-w1'
  writeFileSync(concourseWorkersPath(daemonDir), j({ version: 1, workers: { [runnerId]: { runnerId, sessionId: SAID, workspaceId: scratch, spawnedAt: 1, pid: process.pid } } }))
  let seenAtKill: unknown
  const noChannel = parkConcourseSession(SAID, 'operator', { kill: short => {
    seenAtKill = readSessionWorkers(daemonDir)[short]?.parkIntent?.pid
    return false
  } }, daemonDir)
  const afterRefusal = readSessionWorkers(daemonDir)[runnerId]
  check('the park intent is on disk before the signal, and a missing kill channel leaves a live runner neither parked nor retiring', seenAtKill === process.pid && noChannel.outcome === 'refused' && noChannel.reason === 'no-kill-channel' && afterRefusal?.pid === process.pid && afterRefusal.parkedAt === undefined && afterRefusal.parkIntent === undefined, j({ seenAtKill, noChannel, afterRefusal }))
  const emptyRoster = new TaskRoster({ dir: daemonDir, breaker: new DaemonBreaker(), maxInflight: 1 })
  const dispatch = makeConcourseDispatchHandler({ dir: daemonDir, admit: async () => { throw new Error('an existing chat needs no admission') }, deliver: (short, row) => emptyRoster.reply(short, row) })
  const request = { targetSessionId: SAID, clientMessageId: uuid(73), workspaceDir: scratch, prompt: 'a line the session cannot take' }
  const noDelivery = await dispatch(request)
  const replayed = await dispatch(request)
  const NOT_WRITTEN = 'the runner is not on the roster'
  check('a refused delivery and its replay say why the roster would not take the line', !noDelivery.ok && !replayed.ok && noDelivery.error === NOT_WRITTEN && replayed.error === NOT_WRITTEN, j({ noDelivery, replayed }))
  updateConcourseWorkers(workers => {
    workers[runnerId]!.parkIntent = { by: 'operator', token: 'last', pid: process.pid, at: Date.now() }
  }, daemonDir)
  const digest = (): string => (JSON.parse(readFileSync(concourseDeltaPath(daemonDir), 'utf8')) as { rows: string }).rows
  const intending = digest()
  const intended = readSessionRowsSnapshot(daemonDir)
  const beganWaiting = Date.now()
  const cancelled = onceParkLands(runnerId, daemonDir)
  updateConcourseWorkers(workers => { delete workers[runnerId]!.parkIntent }, daemonDir)
  const withdrawn = readSessionRowsSnapshot(daemonDir)
  const woke = await cancelled
  const elapsed = Date.now() - beganWaiting
  check('withdrawing only the park intent changes the published rows and wakes an existing dispatch without the exit deadline', intending !== digest() && intended.state === 'known' && intended.workers[runnerId]?.parkIntent !== undefined && withdrawn.state === 'known' && withdrawn.workers[runnerId]?.parkIntent === undefined && woke && elapsed < 5000, j({ intending, after: digest(), woke, elapsed }))
  updateConcourseWorkers(workers => {
    workers[runnerId]!.parkIntent = { by: 'operator', token: 'last-again', pid: process.pid, at: Date.now() }
  }, daemonDir)
  const leaving = await parkReply(runnerId, daemonDir, 0)
  const refusing = makeConcourseDispatchHandler({ dir: daemonDir, admit: async () => { throw new Error('no new chat') }, deliver: async () => { throw new Error('no living runner') }, revive: async () => ({ ok: false, error: 'its transcript is lost' }) })
  const sending = refusing({ ...request, clientMessageId: uuid(71) })
  const waiting = await until(() => readConcourseDispatches(daemonDir)[uuid(71)]?.heldReason === 'session-retiring')
  updateConcourseWorkers(workers => {
    const rec = workers[runnerId]!
    delete rec.pid
    delete rec.parkIntent
    rec.parkedAt = Date.now()
  }, daemonDir)
  const parked = await parkReply(runnerId, daemonDir)
  const refusedOnWake = await sending
  check('the park verb says still leaving while a runner remains and parked only after its exit', leaving.outcome === 'draining' && leaving.detail.includes('still leaving') && parked.outcome === 'applied' && parked.detail === `parked ${runnerId}`, j({ leaving, parked }))
  check('a held line replays without another send and a failed revive tells the phone why', waiting && !refusedOnWake.ok && refusedOnWake.error === NOT_REVIVED && refusedOnWake.heldReason === undefined, j({ waiting, refusedOnWake }))
  const notDelivered = (op: string, words: string): string => j([{ kind: 'receipt', op, receipt: { to: 'not_delivered', words } }])
  const neverTaken = [await refusedWith('op-5', uuid(71), NOT_REVIVED), await refusedWith('op-6', uuid(72), NO_RUNNER), await refusedWith('op-7', uuid(73), NOT_WRITTEN)]
  check('a line the session will never take is answered not delivered, in the daemon\'s own sentence: not revived, no runner, not written to the runner', j(neverTaken) === j([notDelivered('op-5', NOT_REVIVED), notDelivered('op-6', NO_RUNNER), notDelivered('op-7', NOT_WRITTEN)]), j(neverTaken))
  const heldLine = await refusedWith('op-8', uuid(74), 'paused by operator — resume the session and this message delivers on its own', { state: 'queued', heldReason: 'session-paused' })
  check('a line the daemon holds for a paused session gets no receipt: it waits', heldLine === '[]', heldLine)
  writeFileSync(join(daemonDir, 'concourse-workers.json'), JSON.stringify({ version: 1, workers: { 'concourse-w1': { runnerId: 'concourse-w1', sessionId: SAID, workspaceId: scratch, spawnedAt: 1, stoppedAt: 2 } } }))
  const toStopped = await refusedWith('op-9', uuid(75), 'stopped — the session was stopped on purpose; resume it to bring it back')
  check('a line for a session stopped on purpose is refused as ended', toStopped === j([{ kind: 'receipt', op: 'op-9', receipt: { to: 'refused', why: 'ended' } }]), toStopped)
  replies.push(new Error('the daemon did not answer'))
  const unanswered = await acts.say(sender.phone, { kind: 'say', op: 'op-10', chat: TALKED, prompt: line(uuid(76), 'into silence') }).then(() => 'answered', () => 'thrown')
  const marked = ['taken', 'dropped', 'taken', 'dropped', 'dropped', 'dropped', 'dropped', 'dropped', 'dropped'].flatMap((told, at) => [`${SAID} marked with ${at} sent`, `${told} with ${at + 1} sent`])
  check(
    'the door marks a session as the phone\'s before a line said on a phone is handed to the daemon, and says once what became of it: taken when the daemon accepted it or wrote it and has not confirmed it; dropped when it was a duplicate, refused, held, for a stopped session, or the daemon did not answer; a line for a chat that is not listed marks nothing',
    unanswered === 'thrown' && j(marks) === j(marked),
    `${unanswered} · ${j(marks)}`,
  )
  marks.length = 0

  const BEGUN = 'abababab-abab-4bab-8bab-abababababab'
  const starter = phone('starter')
  const begin = (op: string, folder: FolderId, id: string, profileId = '1'): Promise<void> => acts.start(starter.phone, { kind: 'start', op, profile: profileId as ProfileId, folder, prompt: line(id, 'begin here') })
  const sentBeforeStart = sent.length
  await begin('s-0', '1.ffffffffffff' as FolderId, uuid(80))
  await begin('s-1', FOLDER, uuid(81), '2')
  check('a chat begun in a folder that is not listed, or under a profile the folder is not of, is refused as no such folder, and nothing is sent to a daemon', j(starter.frames) === j([{ kind: 'receipt', op: 's-0', receipt: { to: 'refused', why: 'no_such_folder' } }, { kind: 'receipt', op: 's-1', receipt: { to: 'refused', why: 'no_such_folder' } }]) && sent.length === sentBeforeStart, `${j(starter.frames)} · ${sent.length - sentBeforeStart} sent`)
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(82), state: 'starting', stateRevision: 1, sessionId: BEGUN })
  const beginning = begin('s-2', FOLDER, uuid(82))
  await until(() => begunChats.length === 1)
  const toldBeforeListed = starter.frames.length
  const lookAskedFor = j(begunChats)
  listed.set(BEGUN, spoken)
  await beginning
  check(
    'a chat is begun as the daemon begins one: the session\'s dispatch into the folder, under the phone\'s own id, as the operator\'s words; the directory is asked to look, and the receipt names the new chat once the list holds it',
    j(sent.at(-1)) === j({ op: 'sessionDispatch', clientMessageId: uuid(82), prompt: 'begin here', workspaceDir: scratch, by: 'operator:phone:starter', sentAt: '2026-12-12T06:10:00.000Z' }) && lookAskedFor === j([BEGUN]) && toldBeforeListed === 2 && j(starter.frames.slice(2)) === j([{ kind: 'receipt', op: 's-2', receipt: { to: 'start', chat: `1.${BEGUN}` } }]),
    `${j(sent.at(-1))} · looked for ${lookAskedFor} · told ${toldBeforeListed} before the list held it · ${j(starter.frames.slice(2))}`,
  )
  listed.delete(BEGUN)
  replies.push({ ok: false, code: 'EREFUSED', error: 'the folder is not a directory', state: 'failed', stateRevision: 1 })
  await begin('s-3', FOLDER, uuid(83))
  const notBegun = j(starter.frames.slice(3))
  const SEATS_TAKEN = 'every seat is taken: 5 live sessions hold the 5 seats'
  replies.push({ ok: false, code: 'EREFUSED', error: SEATS_TAKEN, state: 'queued', stateRevision: 1, heldReason: 'seat' }, { ok: true, op: 'concourseWithdraw', withdrawn: true })
  await begin('s-4', FOLDER, uuid(84))
  const heldStart = { takenBack: j(sent.at(-1)), told: j(starter.frames.slice(4)) }
  replies.push({ ok: false, code: 'EREFUSED', error: SEATS_TAKEN, state: 'queued', stateRevision: 1, heldReason: 'seat' }, { ok: true, op: 'concourseWithdraw', withdrawn: false })
  await begin('s-5', FOLDER, uuid(85))
  check(
    'a chat the daemon will not begin is answered not delivered in the daemon\'s own sentence; one it holds is taken back first, so nothing begins later behind those words, and when it cannot be taken back nothing is said',
    notBegun === j([{ kind: 'receipt', op: 's-3', receipt: { to: 'not_delivered', words: 'the folder is not a directory' } }]) && heldStart.takenBack === j({ op: 'concourseWithdraw', clientMessageId: uuid(84) }) && heldStart.told === j([{ kind: 'receipt', op: 's-4', receipt: { to: 'not_delivered', words: SEATS_TAKEN } }]) && starter.frames.length === 5,
    `${notBegun} · ${j(heldStart)} · ${j(starter.frames.slice(5))}`,
  )
  replies.length = 0
  const UNLISTED = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd'
  const sentBeforeSilence = sent.length
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(86), state: 'starting', stateRevision: 1, sessionId: UNLISTED })
  await begin('s-6', FOLDER, uuid(86))
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(87), state: 'queued', stateRevision: 1 })
  await begin('s-7', FOLDER, uuid(87))
  replies.push({ ok: false, code: 'EUNCONFIRMED', error: 'The runner has not confirmed this message.' })
  await begin('s-8', FOLDER, uuid(88))
  replies.push(new Error('the daemon did not answer'))
  const unansweredStart = await begin('s-9', FOLDER, uuid(89)).then(() => 'answered', () => 'thrown')
  check(
    'a chat begun on the phone gets no receipt, and nothing is taken back, while what became of it is not known: its session is named and the list does not hold it yet, no session is named, the runner has not confirmed, or the daemon does not answer',
    starter.frames.length === 5 && unansweredStart === 'thrown' && j(sent.slice(sentBeforeSilence).map(request => request.op)) === j(['sessionDispatch', 'sessionDispatch', 'sessionDispatch', 'sessionDispatch']) && begunChats.at(-1) === UNLISTED,
    `${j(starter.frames.slice(5))} · ${unansweredStart} · ${j(sent.slice(sentBeforeSilence).map(request => request.op))} · ${j(begunChats)}`,
  )
  listed.set(BEGUN, spoken)
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(82), state: 'working', stateRevision: 2, sessionId: BEGUN, replay: 'replayed' })
  await begin('s-10', FOLDER, uuid(82))
  listed.delete(BEGUN)
  const launches = sent.flatMap((request, at) => (at >= sentBeforeStart && request.op === 'sessionDispatch' ? [`a token with ${at} sent`] : []))
  check(
    'a chat begun on a phone takes its token from the door before its launch is handed to the daemon, each launch its own, and a launch refused for its folder takes none; the session is made the phone\'s the moment the daemon names it, whether or not the list holds it yet, and never for a launch that was not begun or one sent again',
    launches.length === 9 && j(marks.filter(mark => mark.startsWith('a token'))) === j(launches) && j(marks.filter(mark => !mark.startsWith('a token'))) === j([`${BEGUN} begun with ${sentBeforeStart + 1} sent`, `${UNLISTED} begun with ${sentBeforeSilence + 1} sent`]) && j(starter.frames.slice(5)) === j([{ kind: 'receipt', op: 's-10', receipt: { to: 'start', chat: `1.${BEGUN}` } }]),
    `${j(marks)} · ${j(launches)} · ${j(starter.frames.slice(5))}`,
  )

  const notAPrompt = { type: 'prompt', id: uuid(77), content: [{ type: 'film' }], sent_at: '2026-12-12T06:10:00.000Z' }
  const misspoken = phone('misspoken')
  const beforeMisspoken = { sent: sent.length, marks: marks.length }
  await acts.say(misspoken.phone, { kind: 'say', op: 'u-1', chat: TALKED, prompt: notAPrompt as never })
  await acts.start(misspoken.phone, { kind: 'start', op: 'u-2', profile: '1' as ProfileId, folder: FOLDER, prompt: notAPrompt as never })
  check(
    'a line, or the first line of a new chat, that the wire lets through and the session\'s own reader would not take is answered not delivered with the words, under its op: the socket stays up, nothing is sent to a daemon, and neither a line nor a start is made the phone\'s',
    misspoken.frames.length === 2 && misspoken.frames.every((frame, at) => frame.kind === 'receipt' && frame.op === ['u-1', 'u-2'][at] && frame.receipt.to === 'not_delivered' && frame.receipt.words.startsWith('a prompt Mercury does not take: ')) && misspoken.refused.length === 0 && sent.length === beforeMisspoken.sent && marks.length === beforeMisspoken.marks,
    j({ frames: misspoken.frames, refused: misspoken.refused, sent: sent.length - beforeMisspoken.sent, marks: marks.slice(beforeMisspoken.marks) }),
  )

  writeFileSync(spoken, encodeSeedTranscript([queue('enqueue', L1, 'hello from the phone'), queue('enqueue', P3, 'typed at the terminal')], SAID))
  const reader = phone('reader')
  watches.watch(reader.phone, { kind: 'watch', chat: TALKED, after: 0 })
  await until(() => watching(reader).length === 1)
  const origins = entries(reader).map(told => (told.entry.is === 'queued' ? `${told.entry.prompt.id}:${j(told.entry.prompt.origin ?? null)}` : told.entry.is))
  check('a line the phone said comes back under its id as that phone\'s, and a line typed at the terminal as nobody\'s phone', j(origins) === j([`${L1}:${j({ kind: 'phone', device: 'sender' })}`, `${P3}:null`]), j(origins))
  const again = openLines(linesFile).dressed({ is: 'queued', prompt: line(L1, 'hello from the phone') })
  check('which phone said a line is kept in the door\'s own folder, across a restart of the door', again.is === 'queued' && j(again.prompt.origin) === j({ kind: 'phone', device: 'sender' }), j(again))
  sender.close()
  reader.close()

  const ASKED = `1.${ASKING}` as ChatId
  const asker = { profile: 1, session: ASKING }
  const A1 = '12121212-1212-4212-8212-121212121212'
  const askedAt = Date.UTC(2026, 11, 12, 6, 20, 0)
  type Asked = { id: string; call: string; agent?: string; named?: true; virtual?: true }
  const reading = (open: readonly Asked[], settled: readonly SessionAskSettlementV1[] = []): SessionAsksV1 => ({
    schema: 1,
    sessionId: ASKING,
    asks: open.map(ask => ({ requestId: ask.id, toolUseId: ask.call, toolName: 'Write', input: { file_path: '/tmp/held.txt' }, askedAt, ...(ask.agent === undefined ? {} : { agentId: ask.agent, limitMs: 60_000 }), ...(ask.named === true ? { named: true as const } : {}), ...(ask.virtual === true ? { virtual: true as const } : {}) })),
    ...(settled.length === 0 ? {} : { settled: [...settled] }),
  })
  const asLine = (entry: Logged['entry']): string =>
    entry.is === 'row' ? entry.row.type : entry.is === 'ask' ? `ask ${entry.id}` : entry.is === 'settled' ? `settled ${entry.ask} by ${entry.by.kind === 'phone' ? `phone ${entry.by.device}` : entry.by.kind}: ${entry.answer.outcome}${entry.answer.outcome === 'deny' && entry.answer.message !== undefined ? ` (${entry.answer.message})` : ''}` : entry.is
  const logOf = (phoneTold: Told): string[] => entries(phoneTold).map(({ entry }) => asLine(entry))
  const raised = (id: string, call: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'ask', sessionId: ASKING, step: 'raised', requestId: id, callId: call, tool: 'Write', ...more })
  const left = (id: string, call: string, how: string, allow: boolean, more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'ask', sessionId: ASKING, step: 'left', requestId: id, callId: call, how, allow, ...more })
  const originalSession = getSessionId()
  const originalProject = getSessionProjectDir()
  const recoveryStore = join(scratch, 'recovery')
  const projectDir = getProjectDir(recoveryStore)
  mkdirSync(recoveryStore, { recursive: true })
  mkdirSync(projectDir, { recursive: true })
  for (const runnerFirst of [false, true]) {
    const sessionId = asSessionId(uuid(runnerFirst ? 981 : 982))
    const transcript = join(projectDir, `${sessionId}.jsonl`)
    const id = uuid(983)
    const call = 'toolu_race'
    const initial = encodeSeedTranscript([
      { type: 'assistant', uuid: uuid(984), sessionId, message: { id: 'msg_race', role: 'assistant', model: 'fixture', content: [{ type: 'tool_use', id: call, name: 'Write', input: { file_path: 'note' } }], stop_reason: 'tool_use', usage: USAGE } },
      { ...raised(id, call), sessionId },
    ], sessionId)
    writeFileSync(transcript, initial)
    const stamp = (more: Record<string, unknown>): void => writeFileSync(concourseWorkersPath(recoveryStore), j({ version: 1, workers: { [runnerId]: { runnerId, workspaceId: recoveryStore, sessionId, spawnedAt: 1, ...more } } }))
    const absent = (): boolean => false
    stamp({ crash: { respawning: true } })
    const restarting = await withdrawAfterExit(sessionId, absent, recoveryStore)
    stamp({})
    const heldOver = await withdrawAfterExit(sessionId, () => true, recoveryStore)
    const deciding = withdrawAfterExit(sessionId, absent, recoveryStore)
    stamp({ pid: process.pid })
    const returned = await deciding
    check('a scheduled respawn, a runner held by a predecessor and a replacement appearing during the decision each prevent a daemon withdrawal', !restarting && !heldOver && !returned && readFileSync(transcript, 'utf8') === initial, j({ restarting, heldOver, returned }))
    stamp({})
    let replacement: Promise<void> | undefined
    if (runnerFirst) await claimSessionWriter(transcript)
    const done = await withdrawAfterExit(sessionId, () => {
      if (existsSync(`${transcript}.writer.lock`)) replacement ??= claimSessionWriter(transcript)
      return false
    }, recoveryStore)
    await replacement
    switchSession(sessionId, projectDir)
    adoptResumedSessionFile()
    const closed = await closeAsksLeftStanding()
    await flushSessionStorage()
    const disk = readTranscript(transcript, 0, Infinity).records.filter(r => r.row.type === 'ask' && r.row.step === 'left')
    const log = project(transcript, 1, sessionId).map(r => `${r.n} ${asLine(r.entry)}`)
    const ordinals = readFileSync(transcript, 'utf8').trim().split('\n').map(line => Number(JSON.parse(line).creationOrdinal))
    check(
      `${runnerFirst ? 'a replacement already holding the writer' : 'the daemon as the replacement starts'} writes the one withdrawal and the door numbers it once`,
      done === !runnerFirst && (runnerFirst || replacement !== undefined) && closed === Number(runnerFirst) && disk.length === 1 && disk[0]?.row.how === 'withdrawn' && disk[0].row.allow === false && ordinals.every((n, at) => n === at + 1) && j(log) === j(['1 tool_call', '2 step', `3 ask ${id}`, `4 settled ${id} by turn_end: deny`]),
      j({ done, closed, disk, ordinals, log }),
    )
    resetProjectForTesting()
  }
  const parentId = asSessionId(uuid(990))
  const parent = join(projectDir, `${parentId}.jsonl`)
  writeFileSync(parent, encodeSeedTranscript([{ type: 'turn-start', turnId: T1, sessionId: parentId }], parentId))
  switchSession(parentId, projectDir)
  adoptResumedSessionFile()
  const firstChild = asAgentId('a12345678')
  const otherChild = asAgentId('a87654321')
  const childReply = (n: number, call: string, text: string): AssistantMessage => ({
    type: 'assistant', uuid: uuid(n), timestamp: tick(), message: { id: `msg_child_${n}`, role: 'assistant', model: 'fixture', content: [{ type: 'tool_use', id: call, name: 'Read', input: { file_path: text } }], stop_reason: 'tool_use', usage: USAGE },
  } as AssistantMessage)
  const childAsks = async (id: string, agentId: string, message: AssistantMessage, callId: string): Promise<void> => {
    const source = { agentId, messageUuid: message.uuid }
    await recordAskRow({ step: 'raised', requestId: id, callId, tool: 'Read' }, source)
    await recordAskRow({ step: 'left', requestId: id, callId, how: 'answered', allow: false, by: 'phone:glass' }, source)
  }
  const folded = childReply(991, 'shared', 'first-input')
  const dropped = childReply(992, 'dropped', 'never-saved')
  const nextCall = childReply(993, 'next', 'second-input')
  const otherCall = childReply(994, 'shared', 'other-input')
  const heldAsk = uuid(995)
  const lostAsk = uuid(996)
  await childAsks(heldAsk, firstChild, folded, 'shared')
  await childAsks(lostAsk, firstChild, dropped, 'dropped')
  await flushSessionStorage()
  const notYet = readFileSync(parent, 'utf8')
  check('an early child ask and its answer write neither parent row before the child call lands, even across a flush', !notYet.includes(heldAsk) && !notYet.includes(lostAsk))
  async function* streamed(): AsyncGenerator<LegacyTurnYield> {
    yield { type: 'stream_event', event: { type: 'message_start' } } as LegacyTurnYield
    yield dropped
    yield { type: 'tombstone', message: dropped }
    yield folded
    yield { type: 'stream_event', event: { type: 'message_stop' } } as LegacyTurnYield
  }
  for await (const message of settledSidechainMessages(streamed())) if (message.type === 'assistant') await recordSidechainTranscript([message], firstChild)
  await flushSessionStorage()
  await recordSidechainTranscript([nextCall], firstChild)
  await recordSidechainTranscript([otherCall], otherChild)
  await flushSessionStorage()
  await childAsks(uuid(997), firstChild, nextCall, 'next')
  await childAsks(uuid(998), otherChild, otherCall, 'shared')
  await childAsks(uuid(999), firstChild, folded, 'shared')
  closeCrewmateTranscript(firstChild)
  closeCrewmateTranscript(otherChild)
  await flushSessionStorage()
  const saved = readFileSync(parent, 'utf8')
  const tiny = project(parent, 1, parentId)
  const all = project(parent, Infinity, parentId)
  const inputs = tiny.flatMap(({ n, entry }) => entry.is === 'ask' && entry.request.kind === 'tool' ? [[n, entry.request.agent_id, entry.request.input.file_path]] : [])
  const departures = tiny.flatMap(({ n, entry }) => entry.is === 'settled' && entry.by.kind === 'phone' && entry.by.device === 'glass' && entry.answer.outcome === 'deny' ? [n] : [])
  check('a tombstoned message never releases either row, and the parent stores a locator, not the child input', !saved.includes(lostAsk) && !saved.includes('first-input') && !saved.includes('other-input') && saved.includes(heldAsk))
  check('early and late child asks, calls asked in reverse and the same call id on a second child all have their own input and one leaving at the same numbers on tiny and whole reads', j(tiny) === j(all) && j(inputs) === j([[2, firstChild, 'first-input'], [4, firstChild, 'second-input'], [6, otherChild, 'other-input'], [8, firstChild, 'first-input']]) && j(departures) === j([3, 5, 7, 9]), j({ inputs, departures }))
  const unreadId = uuid(1001)
  const childChat = `1.${parentId}` as ChatId
  const childRef = { agentId: firstChild, messageUuid: folded.uuid }
  await recordAskRow({ step: 'raised', requestId: unreadId, callId: 'shared', tool: 'Read' }, childRef)
  await flushSessionStorage()
  unlinkSync(getCrewmateTranscriptPath(firstChild))
  const withoutFile = project(parent, 1, parentId)
  const oldAsk = withoutFile[1]?.entry
  check('deleting a child file preserves the number and tool of a historical ask, its real settler and every subsequent entry', j(withoutFile.slice(0, all.length).map(({ n, entry }) => [n, asLine(entry)])) === j(all.map(({ n, entry }) => [n, asLine(entry)])) && oldAsk?.is === 'ask' && oldAsk.request.tool_name === 'Read' && oldAsk.request.agent_id === firstChild && j(oldAsk.request.input) === '{}' && oldAsk.request.description?.includes('not on this computer') === true, j(withoutFile.map(({ n, entry }) => [n, asLine(entry)])))
  listed.set(parentId, parent)
  const unreadPhone = phone('missing')
  watches.watch(unreadPhone.phone, { kind: 'watch', chat: childChat, after: 0 })
  await until(() => watching(unreadPhone).length === 1)
  const answerMissing = async (outcome: 'allow' | 'deny', op: string): Promise<void> => acts.answer(unreadPhone.phone, { kind: 'answer', chat: childChat, op, ask: askIdOf(unreadId), answer: { outcome } })
  const sentBefore = sent.length
  await answerMissing('allow', 'missing-yes')
  const denied = unreadPhone.frames.at(-1)
  check('a phone cannot allow a standing call whose input it cannot read, and is told why', sent.length === sentBefore && denied?.kind === 'receipt' && denied.receipt.to === 'not_answered' && denied.receipt.words.includes('not on this computer'), j(denied))
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await answerMissing('deny', 'missing-no')
  const missingRefusal = unreadPhone.frames.at(-1)
  check('the phone can still deny the call without seeing its missing input', sent.length === sentBefore + 1 && sent.at(-1)?.allow === false && missingRefusal?.kind === 'receipt' && missingRefusal.receipt.to === 'answer' && missingRefusal.receipt.taken, j(missingRefusal))
  replies.length = 0
  writeFileSync(concourseWorkersPath(daemonDir), j({ version: 1, workers: { [runnerId]: { runnerId, sessionId: parentId, workspaceId: scratch, spawnedAt: 1, pid: process.pid } } }))
  publishSessionAsks({ schema: 1, sessionId: parentId, asks: [{ requestId: unreadId, toolUseId: 'shared', toolName: 'Read', agentId: firstChild, named: true, input: { file_path: 'runner-input' }, askedAt }] }, daemonDir)
  const sameDevice = phone('missing')
  watches.watch(sameDevice.phone, { kind: 'watch', chat: childChat, after: 0 })
  await until(() => watching(sameDevice).length === 1)
  const firstView = entries(unreadPhone).find(frame => frame.n === 10)?.entry
  const secondView = entries(sameDevice).find(frame => frame.n === 10)?.entry
  const beforeBlind = sent.length
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await answerMissing('allow', 'blind-after-other-saw')
  const stillBlind = unreadPhone.frames.at(-1)
  check('a connection shown a child ask without input cannot borrow a yes from another connection of its own device', firstView?.is === 'ask' && firstView.request.description?.includes('not on this computer') === true && sent.length === beforeBlind && stillBlind?.kind === 'receipt' && stillBlind.receipt.to === 'not_answered', j({ firstView, stillBlind }))
  replies.length = 0
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await acts.answer(sameDevice.phone, { kind: 'answer', chat: childChat, op: 'other-saw', ask: askIdOf(unreadId), answer: { outcome: 'allow' } })
  const fullAnswer = sameDevice.frames.at(-1)
  check('a second connection of that device is sent the exact recovered input and can allow it', secondView?.is === 'ask' && secondView.request.input.file_path === 'runner-input' && fullAnswer?.kind === 'receipt' && fullAnswer.receipt.to === 'answer' && fullAnswer.receipt.taken, j({ secondView, fullAnswer }))
  replies.length = 0
  sameDevice.close()
  unreadPhone.close()
  watches.left({ profile: 1, session: parentId })
  const liveChild = phone('runner-held')
  watches.watch(liveChild.phone, { kind: 'watch', chat: childChat, after: 0 })
  await until(() => watching(liveChild).length === 1)
  const fromCache = phone('missing')
  watches.watch(fromCache.phone, { kind: 'watch', chat: childChat, after: 10 })
  await until(() => watching(fromCache).length === 1)
  const unseen = sent.length
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await acts.answer(fromCache.phone, { kind: 'answer', chat: childChat, op: 'cached-yes', ask: askIdOf(unreadId), answer: { outcome: 'allow' } })
  const changedAsk = fromCache.frames.at(-1)
  replies.length = 0
  check('a connection resuming after the missing ask cannot allow it merely because another connection saw the recovered input', entries(fromCache).length === 0 && sent.length === unseen && changedAsk?.kind === 'receipt' && changedAsk.receipt.to === 'not_answered' && changedAsk.receipt.words.includes('Answer it at the computer'), j(changedAsk))
  watches.watch(fromCache.phone, { kind: 'watch', chat: childChat, after: 0 })
  await until(() => watching(fromCache).length === 2)
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await acts.answer(fromCache.phone, { kind: 'answer', chat: childChat, op: 'reread-yes', ask: askIdOf(unreadId), answer: { outcome: 'allow' } })
  const afterRead = fromCache.frames.at(-1)
  check('reading the ask again with its input on this connection makes it answerable', entries(fromCache).some(row => row.n === 10 && row.entry.is === 'ask' && row.entry.request.input.file_path === 'runner-input') && afterRead?.kind === 'receipt' && afterRead.receipt.to === 'answer' && afterRead.receipt.taken, j(afterRead))
  fromCache.close()
  const restored = entries(liveChild).find(frame => frame.n === 10)?.entry
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied' })
  await acts.answer(liveChild.phone, { kind: 'answer', chat: childChat, op: 'runner-yes', ask: askIdOf(unreadId), answer: { outcome: 'allow' } })
  const taken = liveChild.frames.at(-1)
  check('when only the child file is missing and the live runner still holds that exact ask, the phone sees its input and can allow it', restored?.is === 'ask' && restored.request.input.file_path === 'runner-input' && taken?.kind === 'receipt' && taken.receipt.to === 'answer' && taken.receipt.taken && sent.at(-1)?.allow === true, j({ restored, taken }))
  liveChild.close()
  watches.left({ profile: 1, session: parentId })
  listed.delete(parentId)
  resetProjectForTesting()
  const spanningId = asSessionId(uuid(1010))
  const spanning = join(projectDir, `${spanningId}.jsonl`)
  writeFileSync(spanning, encodeSeedTranscript([{ type: 'last-prompt', lastPrompt: 'x'.repeat(512 * 1024), sessionId: spanningId }], spanningId))
  switchSession(spanningId, projectDir)
  adoptResumedSessionFile()
  const unmarked = await closeAsksLeftStanding()
  await recordTurnEnd(uuid(1011), 'completed')
  await recordSidechainTranscript([folded], firstChild)
  await flushSessionStorage()
  await recordAskRow({ step: 'raised', requestId: heldAsk, callId: 'shared', tool: 'Read' }, childRef)
  for (const turn of [1012, 1013, 1014]) await recordTurnEnd(uuid(turn), 'completed')
  await flushSessionStorage()
  closeCrewmateTranscript(firstChild)
  const ends = readTranscript(spanning, 0, Infinity).records.flatMap(({ row }) => row.type === 'turn-end' ? [row.asksClear === true] : [])
  const beforeResume = transcriptReaderCensus.bytesRead
  const resumed = await closeAsksLeftStanding()
  const recoveryBytes = transcriptReaderCensus.bytesRead - beforeResume
  await recordTurnEnd(uuid(1015), 'completed')
  await flushSessionStorage()
  const afterResume = readTranscript(spanning, 0, Infinity).records.map(({ row }) => row)
  check('a child ask spanning three parent outcomes stops the writer marking them clear; resume reads back only to a clear turn and withdraws the child once', unmarked === 0 && j(ends) === j([true, false, false, false]) && resumed === 1 && recoveryBytes < 512 * 1024 && afterResume.filter(row => row.type === 'ask' && row.how === 'withdrawn' && row.requestId === heldAsk).length === 1 && afterResume.at(-1)?.asksClear === true, j({ unmarked, ends, resumed, recoveryBytes }))
  resetProjectForTesting()
  switchSession(originalSession, originalProject)
  const asksRows = (rows: Array<Record<string, unknown>>): void => appendFileSync(asking, encodeSeedTranscript(rows, ASKING))
  writeFileSync(asking, encodeSeedTranscript([queue('enqueue', A1, 'write it'), queue('dequeue', A1), { type: 'turn-start', sessionId: ASKING, turnId: T1, timestamp: tick() }], ASKING))
  const glass = phone('glass')
  watches.watch(glass.phone, { kind: 'watch', chat: ASKED, after: 0 })
  await until(() => watching(glass).length === 1)
  asksRows([raised('ask-1', 'toolu_a'), { ...said(59, 'msg_before', 'writing the note', null), sessionId: ASKING }])
  await until(() => logOf(glass).includes('text'))
  const beforeItsCall = logOf(glass)
  asksRows([{ type: 'assistant', uuid: uuid(60), timestamp: tick(), sessionId: ASKING, message: { id: 'msg_ask', model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_a', name: 'Write', input: { file_path: '/tmp/held.txt', content: 'held\n' } }], stop_reason: 'tool_use', usage: USAGE } }])
  await until(() => logOf(glass).includes('ask ask-1'))
  check(
    'an ask is logged from the session\'s own rows: a raised row written before the call it asks about waits for the call, and stands right after the record that holds it',
    !beforeItsCall.some(entry => entry.startsWith('ask')) && j(logOf(glass)) === j([...beforeItsCall, 'tool_call', 'step', 'ask ask-1']),
    `${j(beforeItsCall)} then ${j(logOf(glass))}`,
  )

  asksRows([
    left('ask-1', 'toolu_a', 'answered', true, { by: 'operator' }),
    left('ask-1', 'toolu_a', 'answered', true, { by: 'operator' }),
    raised('ask-2', 'toolu_a'),
    left('ask-2', 'toolu_a', 'answered', false, { by: 'phone:glass' }),
    raised('ask-3', 'toolu_a', { expires: new Date(askedAt + 60_000).toISOString() }),
    left('ask-3', 'toolu_a', 'expired', false),
    raised('ask-5', 'toolu_not_logged'),
    left('ask-5', 'toolu_not_logged', 'answered', true, { by: 'operator' }),
    raised('ask-4', 'toolu_a'),
    left('ask-4', 'toolu_a', 'withdrawn', false),
  ])
  await until(() => logOf(glass).some(line => line.startsWith('settled ask-4')))
  const asksLogged = logOf(glass).slice(logOf(glass).indexOf('ask ask-1'))
  const wanted = [
    'ask ask-1',
    'settled ask-1 by terminal: allow',
    'ask ask-2',
    'settled ask-2 by phone glass: deny',
    'ask ask-3',
    'settled ask-3 by timeout: deny',
    'ask ask-4',
    'settled ask-4 by turn_end: deny',
  ]
  check('each ask is settled once, at the row that says it left, by who settled it and with the answer: the terminal, a phone, the clock, or the turn moving on when it was withdrawn', j(asksLogged) === j(wanted), j(asksLogged))
  const third = entries(glass).find(entered => entered.entry.is === 'ask' && entered.entry.id === 'ask-3')?.entry
  check('an ask drawn from its rows carries the call it asks about and when it runs out', third?.is === 'ask' && third.expires === new Date(askedAt + 60_000).toISOString() && third.request.kind === 'tool' && third.request.tool_name === 'Write' && j(third.request.input) === j({ file_path: '/tmp/held.txt', content: 'held\n' }), j(third))
  const readAgain = project(asking, 1, ASKING).map(logged => asLine(logged.entry))
  check(
    'an ask whose call is in no record of the session is not logged, nor its leaving: not by the reader that followed the chat, nor by one that reads it again a record at a time, and the two logs are one',
    !logOf(glass).some(line => line.includes('ask-5')) && j(readAgain) === j(logOf(glass)),
    `${j(logOf(glass))} · ${j(readAgain)}`,
  )
  const unreadAsks = glass.frames.flatMap(frame => {
    const read = readJson(machineFrame, j(frame), 'frame')
    return read.ok ? [] : [faultText(read.fault)]
  })
  check('every ask and settlement, sent as a frame, is read by the wire\'s own reader', unreadAsks.length === 0, unreadAsks.join(' | '))

  const actor = phone('actor')
  const asOnce = (op: string): string => createHash('sha256').update(`actor\n${op}`).digest('hex')
  const acted = (): string => `${j(sent.at(-1))} · ${j(actor.frames.at(-1))}`
  const answeredWith = (request: Record<string, unknown>, op: string, receipt: Record<string, unknown>): boolean => j(sent.at(-1)) === j({ op: 'sessionControl', ...request }) && j(actor.frames.at(-1)) === j({ kind: 'receipt', op, receipt })
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied', withdrawn: true, text: 'a line taken back' })
  await acts.withdraw(actor.phone, { kind: 'withdraw', op: 'w-1', chat: ASKED, id: L2 })
  check('a take-back goes to the session as the terminal\'s does and is answered with the words that came back', answeredWith({ action: 'withdraw-send', sessionId: ASKING, by: 'phone:actor', clientMessageId: L2 }, 'w-1', { to: 'withdraw', result: { withdrawn: true, text: 'a line taken back' } }), acted())
  replies.push({ ok: true, op: 'sessionControl', outcome: 'refused', withdrawn: false, reason: 'taken', detail: 'the runner already took the line' })
  await acts.withdraw(actor.phone, { kind: 'withdraw', op: 'w-2', chat: ASKED, id: L2 })
  check('a take-back of a line a turn already took is answered taken', j(actor.frames.at(-1)) === j({ kind: 'receipt', op: 'w-2', receipt: { to: 'withdraw', result: { withdrawn: false, reason: 'taken' } } }), acted())

  replies.push({ ok: true, op: 'sessionControl', outcome: 'noop', detail: `turn ${T2} is not running in concourse-w1, so nothing was interrupted` })
  await acts.interrupt(actor.phone, { kind: 'interrupt', op: 'i-1', chat: ASKED, turn: T2 })
  check('a stop carries the turn it names to the session, and one the session cut nothing for is answered not interrupted', answeredWith({ action: 'interrupt', sessionId: ASKING, by: 'phone:actor', turnId: T2, clientOpId: asOnce('i-1') }, 'i-1', { to: 'interrupt', result: { interrupted: false } }), acted())
  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied', detail: 'interrupt concourse-w1' })
  await acts.interrupt(actor.phone, { kind: 'interrupt', op: 'i-2', chat: ASKED, turn: T1 })
  check('a stop the session cut its turn for is answered interrupted, and goes once, under an id made of the phone and its op', answeredWith({ action: 'interrupt', sessionId: ASKING, by: 'phone:actor', turnId: T1, clientOpId: asOnce('i-2') }, 'i-2', { to: 'interrupt', result: { interrupted: true } }), acted())

  const atWork = new AbortController()
  const runner = { live: { inFlightAbort: atWork as AbortController | null, currentTurnId: null as string | null }, holdsReleased: 0 }
  const runnerStop = interruptArm({ live: runner.live, driver: { releaseHold: () => void (runner.holdsReleased += 1) }, interruptOutcomes: new Map<string, boolean>(), isConcourseWorker: true } as unknown as InterruptPorts)
  const stop = (params: { turn_id?: string; op_id?: string }): ReturnType<typeof runnerStop> => runnerStop(params, { id: 0 }, new AbortController().signal)
  const beforeItsId = await stop({ turn_id: T1, op_id: 'stale-1' })
  const afterEarly = { aborted: atWork.signal.aborted, holdsReleased: runner.holdsReleased }
  runner.live.currentTurnId = T2
  const other = await stop({ turn_id: T1 })
  const afterOther = { aborted: atWork.signal.aborted, holdsReleased: runner.holdsReleased }
  const named = await stop({ turn_id: T2 })
  check(
    'in the runner, a stop that names a turn already over cuts nothing, whether the turn that began after it has its id yet or not: that turn is not aborted and its hold is not released; the stop that names the turn at work cuts it',
    j([beforeItsId, afterEarly, other, afterOther]) === j([{ interrupted: false }, { aborted: false, holdsReleased: 0 }, { interrupted: false }, { aborted: false, holdsReleased: 0 }]) && named.interrupted && atWork.signal.aborted && runner.holdsReleased === 1,
    j({ beforeItsId, afterEarly, other, afterOther, named, aborted: atWork.signal.aborted, holdsReleased: runner.holdsReleased }),
  )
  const unnamedTurn = new AbortController()
  runner.live.inFlightAbort = unnamedTurn
  runner.live.currentTurnId = null
  const releasedBefore = runner.holdsReleased
  const unnamed = await stop({})
  check('a stop that names no turn, as the terminal\'s, cuts the turn at work before it has its id', unnamed.interrupted && unnamedTurn.signal.aborted && runner.holdsReleased === releasedBefore + 1, j({ unnamed, aborted: unnamedTurn.signal.aborted, released: runner.holdsReleased - releasedBefore }))

  const suggested: PermissionUpdate = { type: 'addRules', rules: [{ toolName: 'Write', ruleContent: '/tmp/**' }], behavior: 'allow', destination: 'session' }
  const QUESTIONS = { questions: [{ id: 'q-db', question: 'Which database?', header: 'Database', options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: 'A server' }], multiSelect: false }, { question: 'Which checks?', header: 'Checks', options: [{ label: 'Lint', description: 'Style' }, { label: 'Tests', description: 'The fast tier' }], multiSelect: true }] }
  const REVIEW = { summary: 'A page that lists the week.', blockers: [], specFiles: ['/tmp/spec.md'] }
  const SHOWN = { file_path: '/tmp/held.txt', content: 'held\n' }
  publishSessionAsks(
    {
      schema: 1,
      sessionId: ASKING,
      asks: [
        { requestId: 'ask-9', toolUseId: 'toolu_a', toolName: 'Write', input: SHOWN, suggestions: [suggested], askedAt },
        { requestId: 'ask-q', toolUseId: 'toolu_q', toolName: 'AskUserQuestion', input: QUESTIONS, askedAt },
        { requestId: 'ask-p', toolUseId: 'toolu_p', toolName: 'ApolloReview', input: REVIEW, askedAt },
      ],
    },
    daemonDir,
  )
  const answers = async (op: string, ask: string, answer: Record<string, unknown>, reply?: Record<string, unknown>): Promise<{ sent: Record<string, unknown> | null; refused: string | null; receipt: unknown }> => {
    const before = { sent: sent.length, refused: actor.refused.length, frames: actor.frames.length }
    if (reply !== undefined) replies.push(reply)
    await acts.answer(actor.phone, { kind: 'answer', op, chat: ASKED, ask: ask as LiveAsk['id'], answer: answer as never })
    const receipt = actor.frames[before.frames]
    const told = receipt?.kind === 'receipt' && receipt.op === op && actor.refused.length === before.refused ? receipt.receipt : null
    return { sent: sent[before.sent] ?? null, refused: told?.to === 'not_answered' ? told.words : null, receipt: told }
  }
  const APPLIED = { ok: true, op: 'sessionControl', outcome: 'applied', detail: 'allowed Write for concourse-w1' }
  const asAnswer = (op: string, ask: string, allow: boolean, answer: Record<string, unknown>): string => j({ op: 'sessionControl', action: 'answer-permission', sessionId: ASKING, by: 'phone:actor', requestId: ask, allow, answer, clientOpId: asOnce(op) })

  const plainAnswer = await answers('a-1', 'ask-9', { outcome: 'allow' }, APPLIED)
  check('an answer goes to the session\'s ask as the terminal\'s does, and the one that settles it is told taken', j(plainAnswer.sent) === asAnswer('a-1', 'ask-9', true, {}) && j(plainAnswer.receipt) === j({ to: 'answer', taken: true }), j(plainAnswer))
  const laterAnswer = await answers('a-2', 'ask-9', { outcome: 'deny', message: 'not that file', stop: true }, { ok: true, op: 'sessionControl', outcome: 'refused', detail: 'unknown or already-answered permission request' })
  check('an answer that comes after the ask was settled is told not taken, and a refusal carries its words and its stop', j(laterAnswer.sent) === asAnswer('a-2', 'ask-9', false, { feedback: 'not that file', interrupt: true }) && j(laterAnswer.receipt) === j({ to: 'answer', taken: false }), j(laterAnswer))
  const unreadAnswer = await answers('a-3', 'ask-9', { outcome: 'allow', rules: 'all of them' })
  check('an answer the session would not read comes back not answered, with the words, under its own op: the socket stays up and nothing is sent', unreadAnswer.sent === null && unreadAnswer.refused?.startsWith('an answer Mercury does not take: rules') === true, j(unreadAnswer))
  const goneAnswer = await answers('a-4', 'ask-0', { outcome: 'allow' })
  check('an answer to an ask that does not stand is told not taken, and nothing is sent', goneAnswer.sent === null && goneAnswer.refused === null && j(goneAnswer.receipt) === j({ to: 'answer', taken: false }), j(goneAnswer))

  const rewrittenAnswer = await answers('a-5', 'ask-9', { outcome: 'allow', input: { file_path: '/tmp/another.txt', content: 'other\n' } })
  check('an allow that carries an input for a tool that collects none is refused with the words, and nothing reaches the session', rewrittenAnswer.sent === null && rewrittenAnswer.refused === 'an allow for Write carries no input: the tool runs with what the ask showed', j(rewrittenAnswer))
  const ruledAnswer = await answers('a-6', 'ask-9', { outcome: 'allow', rules: [{ destination: 'session', behavior: 'allow', rules: [{ ruleContent: '/tmp/**', toolName: 'Write' }], type: 'addRules' }] }, APPLIED)
  const inventedAnswer = await answers('a-7', 'ask-9', { outcome: 'allow', rules: [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'userSettings' }] })
  check('an answer may carry the rule the ask suggested, by its value, and no rule of its own', isDeepStrictEqual(ruledAnswer.sent, JSON.parse(asAnswer('a-6', 'ask-9', true, { permissionUpdates: [suggested] }))) && inventedAnswer.sent === null && inventedAnswer.refused === 'an answer may carry only the rules the ask itself suggested', j({ ruledAnswer, inventedAnswer }))

  const chosen = { 'q-db': 'SQLite', 'Which checks?': '"Lint", "Tests"' }
  const questionAnswered = await answers('a-8', 'ask-q', { outcome: 'allow', input: { questions: [{ question: 'A question the phone made up', header: 'X', options: [] }], answers: chosen } }, APPLIED)
  check('a question is answered with its answers alone: the door joins them to the questions the ask carried, and questions the phone sends are not read', j(questionAnswered.sent) === asAnswer('a-8', 'ask-q', true, { updatedInput: { ...QUESTIONS, answers: chosen, outcome: { kind: 'answers-submitted' } } }), j(questionAnswered))
  const strayKey = await answers('a-9', 'ask-q', { outcome: 'allow', input: { answers: { ...chosen, 'A question the phone made up': 'yes' } } })
  const partialAnswer = await answers('a-10', 'ask-q', { outcome: 'allow', input: { answers: { 'q-db': 'SQLite' } } })
  const emptyAnswer = await answers('a-11', 'ask-q', { outcome: 'allow' })
  const extraField = await answers('a-12', 'ask-q', { outcome: 'allow', input: { answers: chosen, metadata: { source: 'phone' } } })
  check('an answer that names a question that was not asked, leaves one unanswered, or carries a field of its own is refused with the words', [strayKey, partialAnswer, emptyAnswer, extraField].every(told => told.sent === null) && strayKey.refused === 'an answer names a question that was not asked: A question the phone made up' && partialAnswer.refused === 'a question was left without an answer: Which checks?' && emptyAnswer.refused === 'a question was left without an answer: q-db' && extraField.refused === 'an answer to a question carries answers, annotations and outcome, and it carries metadata', j([strayKey.refused, partialAnswer.refused, emptyAnswer.refused, extraField.refused]))
  const talkOver = await answers('a-13', 'ask-q', { outcome: 'allow', input: { outcome: { kind: 'discussion-requested', questionId: 'q-db' } } }, APPLIED)
  check('a wish to talk a question over is taken with the answers so far', j(talkOver.sent) === asAnswer('a-13', 'ask-q', true, { updatedInput: { ...QUESTIONS, answers: {}, outcome: { kind: 'discussion-requested', questionId: 'q-db' } } }), j(talkOver))

  const bareReview = await answers('a-14', 'ask-p', { outcome: 'allow' })
  const wholeReview = await answers('a-15', 'ask-p', { outcome: 'allow', input: { ...REVIEW, summary: 'Another plan altogether.', decision: 'build-ask-first' } }, APPLIED)
  const moreQuestions = await answers('a-16', 'ask-p', { outcome: 'allow', input: { decision: 'more-questions', refineNote: ' ask about sign-in ' } }, APPLIED)
  const notedBuild = await answers('a-17', 'ask-p', { outcome: 'allow', input: { decision: 'build', refineNote: 'and hurry' } })
  check('a review allowed with no decision is refused; with one it goes as the ask\'s own input and that decision, and words go only with more questions', bareReview.sent === null && bareReview.refused === 'an allowed review names its decision, one of build, build-ask-first, more-questions' && j(wholeReview.sent) === asAnswer('a-15', 'ask-p', true, { updatedInput: { ...REVIEW, decision: 'build-ask-first' } }) && j(moreQuestions.sent) === asAnswer('a-16', 'ask-p', true, { updatedInput: { ...REVIEW, decision: 'more-questions', refineNote: 'ask about sign-in' } }) && notedBuild.sent === null && notedBuild.refused === `refineNote goes with more-questions and is a string of at most 4000 characters`, j({ bareReview, wholeReview, moreQuestions, notedBuild }))

  replies.push({ ok: true, op: 'sessionControl', outcome: 'applied', detail: 'switched' })
  await acts.setModel(actor.phone, { kind: 'set_model', op: 'm-1', chat: ASKED, model: 'claude-opus-4-8' })
  const switchedNow = answeredWith({ action: 'set-model', sessionId: ASKING, by: 'phone:actor', model: 'claude-opus-4-8', clientOpId: asOnce('m-1') }, 'm-1', { to: 'set_model', result: { model: 'claude-opus-4-8', at: 'now' } })
  replies.push({ ok: true, op: 'sessionControl', outcome: 'queued', detail: 'claude-opus-4-8 applies when this turn ends' })
  await acts.setModel(actor.phone, { kind: 'set_model', op: 'm-2', chat: ASKED, model: 'claude-opus-4-8' })
  check('a model is set through the session\'s own switch, under an id made of the phone and its op: at once when it is idle, at the turn\'s end when it is at work', switchedNow && j(actor.frames.at(-1)) === j({ kind: 'receipt', op: 'm-2', receipt: { to: 'set_model', result: { model: 'claude-opus-4-8', at: 'turn_end' } } }), acted())
  replies.push({ ok: true, op: 'sessionControl', outcome: 'refused', detail: 'no model is known as gpt-0' })
  await acts.setModel(actor.phone, { kind: 'set_model', op: 'm-3', chat: ASKED, model: 'gpt-0' })
  check('a model the session will not switch to is answered not switched, in the session\'s own words', j(actor.frames.at(-1)) === j({ kind: 'receipt', op: 'm-3', receipt: { to: 'not_switched', words: 'no model is known as gpt-0' } }), acted())

  const UNREACHED = 'daemon unreachable (ECONNREFUSED)'
  const notRunningSo = (so: string): string => `Mercury is not running for Proof on the computer, so ${so}.`
  const throughRoad = async (op: string, reply: Record<string, unknown>): Promise<string> => {
    const before = sender.frames.length
    replies.push(reply)
    await acts.say(sender.phone, { kind: 'say', op, chat: TALKED, prompt: line(uuid(120 + Number(op.slice(2))), 'a line its daemon may not have heard') })
    return j(sender.frames.slice(before))
  }
  const reachedNothing: Array<[string, Record<string, unknown>]> = [
    ['r-1', { ok: false, code: 'ENOCONN', error: UNREACHED, frameWritten: false }],
    ['r-2', { ok: false, code: 'ETIMEOUT', error: 'daemon did not answer within 20000ms (ETIMEOUT)', frameWritten: false }],
    ['r-3', { ok: false, code: 'ETOOLARGE', error: 'request exceeds 1MB — shorten the prompt or send in parts' }],
    ['r-4', { ok: false, code: 'ESTARTING', error: 'daemon starting (adoption / lock acquisition in progress)' }],
    ['r-5', { ok: false, code: 'EPROTO', error: 'proto mismatch (server=21, client=22) — daemon and CLI versions differ; restart Mercury' }],
    ['r-6', { ok: false, code: 'EAUTH', error: 'sessionDispatch rejected: this client didn\'t present the daemon control key' }],
  ]
  const toldNotDelivered: string[] = []
  for (const [op, reply] of reachedNothing) toldNotDelivered.push(await throughRoad(op, reply))
  check(
    'a line whose call certainly reached nothing is answered not delivered: with no daemon to reach, in words that name the profile and no folder of the computer; and in the road\'s own words when the daemon was not reached in time before a byte was written, or refused the frame before reading it (too large, another protocol, still starting, no key)',
    j(toldNotDelivered) === j(reachedNothing.map(([op, reply]) => notDelivered(op, reply.code === 'ENOCONN' ? notRunningSo('the line was not delivered') : String(reply.error)))),
    j(toldNotDelivered),
  )
  const notVerified = { ok: false, code: 'EOPERATOR', error: 'sessionDispatch acts for the operator, so the daemon did not take it' }
  const refusedLine = await throughRoad('r-7', notVerified)
  replies.push(notVerified)
  await begin('s-21', FOLDER, uuid(141))
  const reason = 'Mercury could not verify the request from this phone for Proof.'
  check(
    'a refused send names the profile and says what did not happen, without a process number or a terminal instruction',
    refusedLine === notDelivered('r-7', `Not delivered. ${reason}`) && j(starter.frames.slice(-1)) === notDelivered('s-21', `Chat not started. ${reason}`),
    j({ refusedLine, chat: starter.frames.at(-1) }),
  )
  const mayHaveReached: Array<[string, Record<string, unknown>]> = [
    ['r-8', { ok: false, code: 'ENOCONN', error: 'daemon closed without a reply (ENOCONN)', frameWritten: true }],
    ['r-9', { ok: false, code: 'ETIMEOUT', error: 'daemon did not answer within 20000ms (ETIMEOUT)', frameWritten: true }],
    ['r-10', { ok: false, code: 'EBADMSG', error: 'malformed daemon reply', frameWritten: true }],
    ['r-11', { ok: false, code: 'ENOCONN', error: 'the daemon that holds this session is unreachable' }],
    ['r-12', { ok: false, code: 'EUNKNOWN', error: 'daemon error — the records could not be read' }],
  ]
  const toldOfMaybe: string[] = []
  for (const [op, reply] of mayHaveReached) toldOfMaybe.push(await throughRoad(op, reply))
  check(
    'a line whose call may have reached the session is not said to be undelivered: the frame written and no reply, a reply that cannot be read, a daemon that holds the session out of reach of the one that was asked, a fault inside the daemon',
    toldOfMaybe.every(told => told === '[]'),
    j(toldOfMaybe),
  )
  replies.push({ ok: false, code: 'ENOCONN', error: UNREACHED, frameWritten: false })
  await begin('s-20', FOLDER, uuid(140))
  replies.push({ ok: false, code: 'ENOCONN', error: UNREACHED, frameWritten: false })
  await acts.withdraw(actor.phone, { kind: 'withdraw', op: 'w-20', chat: ASKED, id: L2 })
  const tookBack = actor.frames.at(-1)
  replies.push({ ok: false, code: 'ENOCONN', error: UNREACHED, frameWritten: false })
  await acts.setModel(actor.phone, { kind: 'set_model', op: 'm-20', chat: ASKED, model: 'claude-opus-4-8' })
  const switched = actor.frames.at(-1)
  replies.push({ ok: false, code: 'ENOCONN', error: UNREACHED, frameWritten: false })
  await acts.interrupt(actor.phone, { kind: 'interrupt', op: 'i-20', chat: ASKED, turn: T1 })
  check(
    'every other act whose daemon is not running is answered, in words that name the profile: a chat begun and a take-back not delivered, a model not switched; a stop not interrupted, as before',
    j(starter.frames.at(-1)) === j({ kind: 'receipt', op: 's-20', receipt: { to: 'not_delivered', words: notRunningSo('the chat was not begun') } }) &&
      j(tookBack) === j({ kind: 'receipt', op: 'w-20', receipt: { to: 'not_delivered', words: notRunningSo('the line was not taken back') } }) &&
      j(switched) === j({ kind: 'receipt', op: 'm-20', receipt: { to: 'not_switched', words: notRunningSo('the model was not switched') } }) &&
      j(actor.frames.at(-1)) === j({ kind: 'receipt', op: 'i-20', receipt: { to: 'interrupt', result: { interrupted: false } } }),
    j({ started: starter.frames.at(-1), tookBack, switched, stopped: actor.frames.at(-1) }),
  )

  const REPEATED = '0000000e-0000-4000-8000-000000000000'
  const AGAIN = `1.${REPEATED}` as ChatId
  const [saidLongAgo, takenBack, stillWaits, neverSaid, heldByItsDaemon, begunByItsDaemon] = [150, 151, 152, 153, 154, 155].map(uuid) as [string, string, string, string, string, string]
  const repeated = join(scratch, 'repeated.jsonl')
  writeFileSync(repeated, encodeSeedTranscript([queue('enqueue', saidLongAgo, 'a line said long ago'), queue('dequeue', saidLongAgo), queue('enqueue', takenBack, 'a line taken back'), queue('pop', takenBack), queue('enqueue', stillWaits, 'a line that waits')], REPEATED))
  listed.set(REPEATED, repeated)
  const repeater = phone('repeater')
  const receiptsOf = (ops: readonly string[]): unknown[] => ops.map(op => repeater.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : [])))
  const SAID_BEFORE = { to: 'say', result: { accepted: false, reason: 'duplicate' } }
  const sentBeforeTheRepeats = sent.length
  await acts.say(repeater.phone, { kind: 'say', op: 'd-1', chat: AGAIN, prompt: line(saidLongAgo, 'a line said long ago') })
  await acts.say(repeater.phone, { kind: 'say', op: 'd-2', chat: AGAIN, prompt: line(stillWaits, 'a line that waits') })
  await acts.say(repeater.phone, { kind: 'say', op: 'd-3', chat: AGAIN, prompt: line(takenBack, 'a line taken back') })
  check(
    'a line whose id the chat’s transcript already holds is answered as a duplicate from the transcript and is not sent to its daemon again, however long ago it was said: one a turn took, one that still waits, one that was taken back',
    j(receiptsOf(['d-1', 'd-2', 'd-3'])) === j([[SAID_BEFORE], [SAID_BEFORE], [SAID_BEFORE]]) && sent.length === sentBeforeTheRepeats,
    j({ receipts: receiptsOf(['d-1', 'd-2', 'd-3']), sent: sent.slice(sentBeforeTheRepeats) }),
  )
  await acts.withdraw(repeater.phone, { kind: 'withdraw', op: 'd-4', chat: AGAIN, id: takenBack })
  await acts.withdraw(repeater.phone, { kind: 'withdraw', op: 'd-5', chat: AGAIN, id: saidLongAgo })
  check(
    'a take-back sent again is answered from the transcript and is not sent to its daemon: taken back, with the line’s words, where the transcript says the line was taken back; taken, where a turn took it',
    j(receiptsOf(['d-4', 'd-5'])) === j([[{ to: 'withdraw', result: { withdrawn: true, text: 'a line taken back' } }], [{ to: 'withdraw', result: { withdrawn: false, reason: 'taken' } }]]) && sent.length === sentBeforeTheRepeats,
    j({ receipts: receiptsOf(['d-4', 'd-5']), sent: sent.slice(sentBeforeTheRepeats) }),
  )
  const startedBefore = starter.frames.length
  await begin('d-6', FOLDER, saidLongAgo)
  check(
    'a chat begun again under the id of the line that began a listed chat is answered with that chat and no second chat is begun',
    j(starter.frames.slice(startedBefore)) === j([{ kind: 'receipt', op: 'd-6', receipt: { to: 'start', chat: AGAIN } }]) && sent.length === sentBeforeTheRepeats,
    j({ told: starter.frames.slice(startedBefore), sent: sent.slice(sentBeforeTheRepeats) }),
  )

  const NOT_RUNNING = { ok: false, code: 'ENOCONN', error: `no Mercury daemon answers for ${daemonDir}`, frameWritten: false }
  const dispatchesFile = join(daemonDir, 'concourse-dispatches.json')
  const dispatchesNow = existsSync(dispatchesFile) ? (JSON.parse(readFileSync(dispatchesFile, 'utf8')) as { dispatches: Record<string, unknown> }).dispatches : {}
  const heldRecord = (id: string, more: Record<string, unknown>): Record<string, unknown> => ({ schema: 1, clientMessageId: id, promptDigest: 'd', state: 'working', stateRevision: 2, acceptedAt: 1, ...more })
  const offline = [{ state: 'starting' }, { state: 'failed', deliveredAt: 2 }, { state: 'failed' }]
  for (const [i, fields] of offline.entries()) {
    for (const id of [uuid(160 + i), uuid(170 + i)]) dispatchesNow[id] = heldRecord(id, { sessionId: REPEATED, ...fields })
  }
  writeFileSync(dispatchesFile, j({ version: 1, dispatches: { ...dispatchesNow, [heldByItsDaemon]: heldRecord(heldByItsDaemon, { sessionId: REPEATED }), [begunByItsDaemon]: heldRecord(begunByItsDaemon, { sessionId: REPEATED }) } }))
  const repeaterOnce = (op: string): string => createHash('sha256').update(`repeater\n${op}`).digest('hex')
  const answerAsk = SESSION_VERBS.answerAsk.daemon.action
  writeFileSync(
    join(daemonDir, 'concourse-control-ops.json'),
    j({ version: 1, ops: Object.fromEntries([['o-6', answerAsk], ['o-7', SESSION_VERBS.interrupt.daemon.action]].map(([op, action]) => [repeaterOnce(op!), { clientOpId: repeaterOnce(op!), action, sessionId: REPEATED, outcome: 'applied', atMs: 1 }])) }),
  )
  publishSessionAsks({ ...reading([{ id: 'ask-standing', call: 'toolu_r' }]), sessionId: REPEATED }, daemonDir)
  const sentBeforeTheStop = sent.length
  replies.push(NOT_RUNNING)
  await acts.say(repeater.phone, { kind: 'say', op: 'o-1', chat: AGAIN, prompt: line(neverSaid, 'a line its daemon never had') })
  replies.push(NOT_RUNNING)
  await acts.say(repeater.phone, { kind: 'say', op: 'o-2', chat: AGAIN, prompt: line(heldByItsDaemon, 'a line its daemon took before it stopped') })
  replies.push(NOT_RUNNING)
  await begin('o-3', FOLDER, begunByItsDaemon)
  const begunAgain = starter.frames.at(-1)
  replies.push(NOT_RUNNING)
  await acts.answer(repeater.phone, { kind: 'answer', op: 'o-4', chat: AGAIN, ask: askIdOf('ask-standing'), answer: { outcome: 'deny' } })
  replies.push({ ok: false, code: 'ETIMEOUT', error: 'daemon did not answer within 10000ms (ETIMEOUT)', frameWritten: true })
  await acts.answer(repeater.phone, { kind: 'answer', op: 'o-5', chat: AGAIN, ask: askIdOf('ask-standing'), answer: { outcome: 'deny' } })
  const askedOfTheDaemon = sent.length - sentBeforeTheStop
  await acts.answer(repeater.phone, { kind: 'answer', op: 'o-6', chat: AGAIN, ask: askIdOf('ask-settled'), answer: { outcome: 'allow' } })
  replies.push(NOT_RUNNING)
  await acts.interrupt(repeater.phone, { kind: 'interrupt', op: 'o-7', chat: AGAIN, turn: T1 })
  const stoppedTold = receiptsOf(['o-1', 'o-2', 'o-4', 'o-5', 'o-6', 'o-7'])
  check(
    'an act whose daemon is not running is answered from what that daemon durably holds, never left waiting: a line it never had is not delivered; a line, or a chat begun, that it took before it stopped is answered as taken; an answer is not answered, in words, also when the daemon was asked and never replied; an answer and a stop it had already applied under the same op are answered as they were',
    j(stoppedTold) ===
      j([
        [{ to: 'not_delivered', words: notRunningSo('the line was not delivered') }],
        [SAID_BEFORE],
        [{ to: 'not_answered', words: notRunningSo('the answer was not taken') }],
        [{ to: 'not_answered', words: 'Mercury did not say whether it took this answer. The chat shows the request as answered once it has.' }],
        [{ to: 'answer', taken: true }],
        [{ to: 'interrupt', result: { interrupted: true } }],
      ]) &&
      j(begunAgain) === j({ kind: 'receipt', op: 'o-3', receipt: { to: 'start', chat: AGAIN } }) &&
      askedOfTheDaemon === 5 &&
      !j(stoppedTold).includes(daemonDir),
    j({ stoppedTold, begunAgain, askedOfTheDaemon }),
  )

  const beforeOffline = starter.frames.length
  const beforeCalls = sent.length
  for (const i of offline.keys()) {
    replies.push(NOT_RUNNING, NOT_RUNNING)
    await acts.say(repeater.phone, { kind: 'say', op: `offline-${i}`, chat: AGAIN, prompt: line(uuid(160 + i), 'a line sent again') })
    await begin(`offline-start-${i}`, FOLDER, uuid(170 + i))
  }
  const saidOffline = receiptsOf(['offline-0', 'offline-1', 'offline-2'])
  const begunOffline = starter.frames.slice(beforeOffline)
  check(
    'an unreachable owner cannot settle a retry while the line or start is unconfirmed, even after the runner took it and failed; a definite refusal still says not delivered',
    sent.length - beforeCalls === 6 && j(saidOffline) === j([[], [], [{ to: 'not_delivered', words: notRunningSo('the line was not delivered') }]]) && j(begunOffline) === notDelivered('offline-start-2', notRunningSo('the chat was not begun')),
    j({ calls: sent.length - beforeCalls, saidOffline, begunOffline }),
  )
  const hasty = createWatches({ place, chatChanged: () => {}, profile: id => (id === 1 ? profile : null), folder }, lines, 150)
  const actsInHaste = createActs({ place, profile: id => (id === 1 ? profile : null), workspaceOf: () => null, chatChanged: () => {}, phoneLine, phoneStart }, lines, hasty)
  const unsure = phone('unsure')
  const toldUnsure = (op: string): unknown[] => unsure.frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
  const daemonSaid: string[] = []
  const daemonSays = console.error
  console.error = (...words: unknown[]) => void daemonSaid.push(words.join(' '))
  const setAside = `${repeated}.aside`
  const agedLine = { kind: 'say' as const, op: 'k-1', chat: AGAIN, prompt: line(saidLongAgo, 'a line said long ago') }
  const sentBeforeUnsure = sent.length
  renameSync(repeated, setAside)
  mkdirSync(repeated)
  await actsInHaste.say(unsure.phone, agedLine)
  await actsInHaste.say(unsure.phone, agedLine)
  const whileUnreadable = { told: toldUnsure('k-1').length, sent: sent.length - sentBeforeUnsure, said: daemonSaid.length }
  rmdirSync(repeated)
  renameSync(setAside, repeated)
  await acts.say(unsure.phone, agedLine)
  const onceItReads = { told: toldUnsure('k-1'), sent: sent.length - sentBeforeUnsure }
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(156), state: 'working', stateRevision: 2 })
  await acts.say(unsure.phone, { kind: 'say', op: 'k-2', chat: AGAIN, prompt: line(uuid(156), 'a line never said before') })
  check(
    'a line for a chat whose transcript cannot be read, under an id its daemon’s record does not hold, is neither sent on nor answered, and the daemon says why once in its log without the line’s words; when the transcript reads again the same id is answered once, as the duplicate it is; and a line that chat does not hold is delivered once',
    j(whileUnreadable) === j({ told: 0, sent: 0, said: 1 }) && daemonSaid[0]!.includes(REPEATED) && !daemonSaid[0]!.includes('a line said long ago') && j(onceItReads) === j({ told: [SAID_BEFORE], sent: 0 }) && j(toldUnsure('k-2')) === j([{ to: 'say', result: { accepted: true } }]) && sent.length - sentBeforeUnsure === 1,
    j({ whileUnreadable, daemonSaid, onceItReads, fresh: toldUnsure('k-2'), sent: sent.slice(sentBeforeUnsure) }),
  )
  const sentBeforeTheCut = sent.length
  const neverRead = { kind: 'say' as const, op: 'k-3', chat: AGAIN, prompt: line(uuid(157), 'a line the cut may hide') }
  appendFileSync(repeated, '{"a line cut sho')
  await actsInHaste.say(unsure.phone, neverRead)
  await actsInHaste.say(unsure.phone, { ...agedLine, op: 'k-4' })
  const whileCutShort = { told: toldUnsure('k-3').length, sent: sent.length - sentBeforeTheCut, heldInWhatWasRead: toldUnsure('k-4') }
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: heldByItsDaemon, state: 'working', stateRevision: 2, replay: 'replayed' })
  await actsInHaste.say(unsure.phone, { kind: 'say', op: 'k-5', chat: AGAIN, prompt: line(heldByItsDaemon, 'a line its daemon took before it stopped') })
  const sentToItsDaemon = sent.slice(sentBeforeTheCut).map(request => (request as { clientMessageId?: string }).clientMessageId)
  appendFileSync(repeated, 'rt"}\n')
  replies.push({ ok: true, op: 'sessionDispatch', clientMessageId: uuid(157), state: 'working', stateRevision: 2 })
  await acts.say(unsure.phone, neverRead)
  check(
    'a transcript that ends in a line cut short is not read whole either: a line whose id is not in what could be read, and not in its daemon’s record, is left unanswered until the transcript reads whole, then delivered once; a line whose id is in what could be read is the duplicate it is; a line that daemon’s record holds is sent to it and answered by it',
    j(whileCutShort) === j({ told: 0, sent: 0, heldInWhatWasRead: [SAID_BEFORE] }) && j(toldUnsure('k-5')) === j([SAID_BEFORE]) && j(sentToItsDaemon) === j([heldByItsDaemon]) && j(toldUnsure('k-3')) === j([{ to: 'say', result: { accepted: true } }]) && sent.length - sentBeforeTheCut === 2,
    j({ whileCutShort, held: toldUnsure('k-5'), sentToItsDaemon, then: toldUnsure('k-3'), sent: sent.length - sentBeforeTheCut }),
  )
  hasty.end()
  const sentBeforeItWasGone = sent.length
  const saidBeforeItWasGone = daemonSaid.length
  renameSync(repeated, setAside)
  const keeperAfterItWasGone = createWatches({ place, chatChanged: () => {}, profile: id => (id === 1 ? profile : null), folder }, lines, 150)
  replies.push(NOT_RUNNING)
  await createActs({ place, profile: id => (id === 1 ? profile : null), workspaceOf: () => null, chatChanged: () => {}, phoneLine, phoneStart }, lines, keeperAfterItWasGone).say(unsure.phone, { ...agedLine, op: 'k-6' })
  replies.splice(0)
  keeperAfterItWasGone.end()
  renameSync(setAside, repeated)
  console.error = daemonSays
  check(
    'with the chat’s daemon not running, its transcript gone and the line’s id older than that daemon’s record reaches, a keeper that never read that transcript does not say the line was undelivered: it leaves it unanswered, sends nothing and says why in its log',
    toldUnsure('k-6').length === 0 && sent.length === sentBeforeItWasGone && daemonSaid.length === saidBeforeItWasGone + 1,
    j({ told: toldUnsure('k-6'), sent: sent.slice(sentBeforeItWasGone), daemonSaid: daemonSaid.slice(saidBeforeItWasGone) }),
  )

  const nowhere = `1.${P1}` as ChatId
  const unlisted = sent.length
  const stray = phone('stray')
  await acts.withdraw(stray.phone, { kind: 'withdraw', op: 'n-1', chat: nowhere, id: L2 })
  await acts.interrupt(stray.phone, { kind: 'interrupt', op: 'n-2', chat: nowhere, turn: T1 })
  await acts.answer(stray.phone, { kind: 'answer', op: 'n-3', chat: nowhere, ask: 'ask-9' as LiveAsk['id'], answer: { outcome: 'allow' } })
  await acts.setModel(stray.phone, { kind: 'set_model', op: 'n-4', chat: nowhere, model: 'claude-opus-4-8' })
  check('each act on a chat that is not listed is refused as no such chat, and nothing is sent', sent.length === unlisted && j(stray.frames) === j(['n-1', 'n-2', 'n-3', 'n-4'].map(op => ({ kind: 'receipt', op, receipt: { to: 'refused', why: 'no_such_chat' } }))), j(stray.frames))
  const unreadReceipts = [...actor.frames, ...stray.frames].flatMap(frame => {
    const read = readJson(machineFrame, j(frame), 'frame')
    return read.ok ? [] : [faultText(read.fault)]
  })
  check('every receipt, sent as a frame, is read by the wire\'s own reader', unreadReceipts.length === 0, unreadReceipts.join(' | '))

  asksRows([raised('ask-8', 'toolu_a'), raised('ask-9', 'toolu_a')])
  const stillAsked = reading([{ id: 'ask-8', call: 'toolu_a', named: true }, { id: 'ask-9', call: 'toolu_a', named: true }])
  watches.asks(asker, stillAsked)
  await until(() => logOf(glass).at(-1) === 'ask ask-9')
  const held = glass.frames.filter(frame => frame.kind === 'entry')
  glass.close()
  watches.end()

  const startedAgain = { place, chatChanged: () => {}, profile: (id: number) => (id === 1 ? profile : null), folder }
  publishSessionAsks(stillAsked, daemonDir)
  const stillOpen = createWatches(startedAgain, lines)
  const back = phone('back')
  stillOpen.watch(back.phone, { kind: 'watch', chat: ASKED, after: 0 })
  await until(() => watching(back).length === 1)
  check('after the door starts again a chat\'s asks stand at the numbers they had, and the asks still open stay open', j(back.frames.filter(frame => frame.kind === 'entry')) === j(held), `${j(logOf(back))} where ${held.length} entries stood`)
  stillOpen.end()

  asksRows([left('ask-8', 'toolu_a', 'answered', true, { by: 'operator' }), left('ask-9', 'toolu_a', 'withdrawn', false)])
  publishSessionAsks(reading([]), daemonDir)
  const moved = createWatches(startedAgain, lines)
  const later = phone('later')
  moved.watch(later.phone, { kind: 'watch', chat: ASKED, after: 0 })
  await until(() => watching(later).length === 1)
  check(
    'an ask that left while the door was away is settled before the chat is served again, from the row that says how it left: as the terminal\'s with its answer, and by the turn moving on when the runner that took the session back wrote it withdrawn',
    j(logOf(later).slice(-4)) === j(['ask ask-8', 'ask ask-9', 'settled ask-8 by terminal: allow', 'settled ask-9 by turn_end: deny']) && later.frames.at(-1)?.kind === 'watching' && j(later.frames.filter(frame => frame.kind === 'entry').slice(0, held.length)) === j(held),
    j(logOf(later).slice(-5)),
  )
  const plain = phone('plain')
  moved.watch(plain.phone, { kind: 'watch', chat: ASKED, after: 0 })
  await until(() => watching(plain).length === 1)
  const headBefore = entries(plain).length
  moved.asks(asker, reading([{ id: 'ask-u', call: 'toolu_a' }, { id: 'ask-n', call: 'toolu_a', named: true }]))
  await until(() => logOf(plain).at(-1) === 'ask ask-u')
  moved.asks(asker, reading([], [{ requestId: 'ask-u', how: 'answered', at: askedAt + 95_000, by: 'phone:plain', allow: true }]))
  await until(() => logOf(plain).at(-1)?.startsWith('settled ask-u') === true)
  check(
    'an ask from a runner that names none (a runner built before the ask rows) is logged from what its daemon publishes, at the head once its call is in the log, and settled when it leaves; an ask its runner named is logged only from the session\'s rows',
    j(logOf(plain).slice(headBefore)) === j(['ask ask-u', 'settled ask-u by phone plain: allow']),
    j(logOf(plain).slice(headBefore)),
  )
  asksRows([raised('ask-m', 'toolu_a')])
  await until(() => logOf(plain).at(-1) === 'ask ask-m')
  const mainAt = entries(plain).at(-1)?.n ?? 0
  const CHECK_CALL = 'project-check-0123'
  const alongside = reading([{ id: 'ask-c', call: 'toolu_of_a_crewmate', agent: 'agent-1' }, { id: 'ask-p', call: CHECK_CALL, virtual: true }, { id: 'ask-o', call: `${CHECK_CALL}-of-an-old-runner` }, { id: 'ask-m', call: 'toolu_a', named: true }])
  publishSessionAsks(alongside, daemonDir)
  moved.asks(asker, alongside)
  await until(() => logOf(plain).at(-1) === 'ask ask-p')
  const standingAlongside = logOf(plain).slice(headBefore + 2)
  const answeredAlongside: Array<{ ask: string; sent: unknown; receipt: unknown }> = []
  for (const [op, id] of [['c-1', 'ask-c'], ['c-2', 'ask-p']] as const) {
    const before = { sent: sent.length, frames: plain.frames.length }
    replies.push(APPLIED)
    await acts.answer(plain.phone, { kind: 'answer', op, chat: ASKED, ask: id as LiveAsk['id'], answer: { outcome: 'allow' } })
    answeredAlongside.push({ ask: id, sent: (sent[before.sent] as { requestId?: unknown } | undefined)?.requestId ?? null, receipt: plain.frames.slice(before.frames).find(frame => frame.kind === 'receipt') ?? null })
  }
  const leftAlongside = reading([{ id: 'ask-m', call: 'toolu_a', named: true }], [
    { requestId: 'ask-c', how: 'answered', at: askedAt + 96_000, by: 'phone:plain', allow: true },
    { requestId: 'ask-p', how: 'answered', at: askedAt + 97_000, by: 'phone:plain', allow: true },
    { requestId: 'ask-o', how: 'answered', at: askedAt + 98_000, by: 'operator', allow: true },
  ])
  publishSessionAsks(leftAlongside, daemonDir)
  moved.asks(asker, leftAlongside)
  await until(() => logOf(plain).some(line => line.startsWith('settled ask-o')))
  const mainStill = entries(plain).find(entered => entered.entry.is === 'ask' && entered.entry.id === 'ask-m')?.n
  check(
    'a child ask sent by an older runner and a project check’s virtual ask are unnamed and are read from what the daemon publishes: the crewmate’s is shown at once, and so is the check’s, which its runner marks as an ask of a virtual call; a phone answers both, and both are settled when they leave; an old runner’s ask of a virtual call, unmarked, is shown only once it has left, as before; a main-thread ask of the same chat stands at its own row, open, the while',
    j(standingAlongside) === j(['ask ask-m', 'ask ask-c', 'ask ask-p']) &&
      answeredAlongside.every(told => told.sent === told.ask && j((told.receipt as { receipt?: unknown } | null)?.receipt) === j({ to: 'answer', taken: true })) &&
      j(logOf(plain).slice(headBefore + 5)) === j(['settled ask-c by phone plain: allow', 'settled ask-p by phone plain: allow', 'ask ask-o', 'settled ask-o by terminal: allow']) &&
      mainStill === mainAt && !logOf(plain).some(line => line.startsWith('settled ask-m')),
    j({ standingAlongside, answeredAlongside, after: logOf(plain).slice(headBefore + 2), mainAt, mainStill }),
  )
  asksRows([left('ask-m', 'toolu_a', 'answered', true, { by: 'operator' })])
  await until(() => logOf(plain).at(-1) === 'settled ask-m by terminal: allow')
  publishSessionAsks(reading([]), daemonDir)
  moved.asks(asker, reading([]))
  moved.asks(asker, reading([{ id: 'ask-v', call: 'toolu_a' }]))
  await until(() => logOf(plain).at(-1) === 'ask ask-v')
  const heldTo = entries(plain).at(-1)?.n ?? 0
  asksRows([raised('ask-w', 'toolu_a'), left('ask-w', 'toolu_a', 'answered', true, { by: 'operator' })])
  await until(() => logOf(plain).at(-1) === 'settled ask-w by terminal: allow')
  const heldByTheDoor = plain.frames.filter(frame => frame.kind === 'entry')
  moved.end()
  publishSessionAsks(reading([{ id: 'ask-v', call: 'toolu_a' }]), daemonDir)
  const builtAgain = createWatches(startedAgain, lines)
  const resumer = phone('resumer')
  builtAgain.watch(resumer.phone, { kind: 'watch', chat: ASKED, after: heldTo })
  await until(() => watching(resumer).length === 1)
  const anew = phone('anew')
  builtAgain.watch(anew.phone, { kind: 'watch', chat: ASKED, after: 0 })
  await until(() => watching(anew).length === 1)
  const afterHeld = resumer.frames.filter(frame => frame.kind === 'entry')
  const ONLY_PUBLISHED = ['ask-c', 'ask-p']
  const withoutPublishedInputs = (frames: MachineFrame[]): unknown[] =>
    frames.map(frame => (frame.kind === 'entry' && frame.entry.is === 'ask' && ONLY_PUBLISHED.includes(frame.entry.id) ? { ...frame, entry: { ...frame.entry, request: { tool_use_id: frame.entry.request.tool_use_id, tool_name: frame.entry.request.tool_name } } } : frame))
  const anewEntries = anew.frames.filter(frame => frame.kind === 'entry')
  const shownWithout = anewEntries.filter(frame => frame.kind === 'entry' && frame.entry.is === 'ask' && ONLY_PUBLISHED.includes(frame.entry.id))
  check(
    'a door built again in the same home puts each ask its runner names none for, and its settlement, back at its own number among the entries drawn from the session’s rows, so nothing after them moves: unnamed asks shown and settled (an old runner’s main and child asks, project checks’), one still standing, then a named ask raised and settled, then the door built again: a phone that held the chat to N is sent from N + 1 exactly the named ask and its settlement it had not seen, and a phone reading from 1 is sent the same log, the standing ask open at its number; the input of an ask that only its runner published (an old runner’s crewmate’s, a project check’s) is not kept by the door, so once that ask is settled the log built again shows it without its input',
    j(afterHeld) === j(heldByTheDoor.filter(frame => frame.kind === 'entry' && frame.n > heldTo)) && j(logOf(resumer)) === j(['ask ask-w', 'settled ask-w by terminal: allow']) && j(withoutPublishedInputs(anewEntries)) === j(withoutPublishedInputs(heldByTheDoor)) && heldByTheDoor.some(frame => frame.kind === 'entry' && frame.entry.is === 'settled' && frame.entry.ask === 'ask-c') && shownWithout.length === 2 && shownWithout.every(frame => frame.kind === 'entry' && frame.entry.is === 'ask' && j(frame.entry.request.input) === '{}' && frame.entry.request.description === MISSING_INPUT),
    j({ heldTo, afterHeld: logOf(resumer), before: logOf(plain).slice(-12), anew: logOf(anew).slice(-12), shownWithout }),
  )
  const journalText = readdirSync(join(folder, 'chat', 'asks')).map(name => readFileSync(join(folder, 'chat', 'asks', name), 'utf8')).join('')
  check('the door’s journal of asks keeps ids, places and tool names, never an input or an answer’s words', journalText !== '' && !journalText.includes('/tmp/held.txt') && !journalText.includes('"message"'), journalText.slice(0, 400))
  builtAgain.end()
  publishSessionAsks(reading([]), daemonDir)
  const askedPlaced = [{ name: asker, place: place(asker)! }]
  const keeperBefore = createWatches(startedAgain, lines)
  keeperBefore.listed(askedPlaced)
  await keeperBefore.ready()
  keeperBefore.end()
  const keptOfTheAsked = (JSON.parse(readFileSync(join(folder, 'chat', 'facts.json'), 'utf8')) as { chats: Record<string, { read?: unknown }> }).chats[ASKED]?.read ?? null
  const readBeforeTheNext = transcriptReaderCensus.bytesRead
  const keeperNext = createWatches(startedAgain, lines)
  keeperNext.listed(askedPlaced)
  await keeperNext.ready()
  const shownFromTheStore = transcriptReaderCensus.bytesRead - readBeforeTheNext < statSync(asking).size
  const actsOfTheNext = createActs({ place, profile: id => (id === 1 ? profile : null), workspaceOf: () => null, chatChanged: () => {}, phoneLine, phoneStart }, lines, keeperNext)
  const fromHome = phone('from-home')
  const sentBeforeHome = sent.length
  await actsOfTheNext.answer(fromHome.phone, { kind: 'answer', op: 'h-1', chat: ASKED, ask: askIdOf('ask-c'), answer: { outcome: 'allow' } })
  check(
    'a keeper that shows a chat from what the family’s folder keeps, with no phone watching it, still refuses an allow on a settled ask whose input is not on this computer, in the same words as the keeper before, and sends nothing',
    keptOfTheAsked !== null && shownFromTheStore && j(fromHome.frames) === j([{ kind: 'receipt', op: 'h-1', receipt: { to: 'not_answered', words: MISSING_INPUT } }]) && sent.length === sentBeforeHome,
    j({ kept: keptOfTheAsked !== null, shownFromTheStore, told: fromHome.frames, sent: sent.slice(sentBeforeHome) }),
  )
  keeperNext.end()

  const PAGED = '12121212-1212-4121-8121-121212121212'
  const PAGED_CHAT = `1.${PAGED}` as ChatId
  const LONG_TURN = uuid(69_999)
  const turnOf = (at: number, more: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> => [
    queue('enqueue', uuid(50_000 + at), `line ${at}`),
    queue('dequeue', uuid(50_000 + at)),
    { type: 'turn-start', sessionId: PAGED, turnId: uuid(60_000 + at), timestamp: tick() },
    ...more,
    said(70_000 + at, `msg_paged_${at}`, `answer ${at}`, 'end_turn'),
    { type: 'turn-end', sessionId: PAGED, turnId: uuid(60_000 + at), status: 'completed', timestamp: tick() },
  ]
  const worked = (at: number): Array<Record<string, unknown>> => [
    { type: 'assistant', uuid: uuid(80_000 + at), timestamp: tick(), sessionId: PAGED, message: { id: `msg_work_${at}`, model: 'claude-opus-4-8', role: 'assistant', content: [{ type: 'text', text: `step ${at}` }, { type: 'tool_use', id: `toolu_work_${at}`, name: 'Bash', input: { command: `echo ${at}` } }], stop_reason: 'tool_use', usage: USAGE } },
    { type: 'user', uuid: uuid(90_000 + at), timestamp: tick(), sessionId: PAGED, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_work_${at}`, content: `${at}` }] } },
  ]
  const work = (cycles: number, from: number): Array<Record<string, unknown>> => Array.from({ length: cycles }, (_, at) => worked(from + at)).flat()
  const paged = join(scratch, 'paged.jsonl')
  writeFileSync(
    paged,
    encodeSeedTranscript(
      [...Array.from({ length: 30 }, (_, at) => turnOf(at)).flat(), queue('enqueue', uuid(59_999), 'the long work'), queue('dequeue', uuid(59_999)), { type: 'turn-start', sessionId: PAGED, turnId: LONG_TURN, timestamp: tick() }, ...work(50, 0)],
      PAGED,
    ),
  )
  listed.set(PAGED, paged)
  const paging = createWatches({ place, chatChanged: () => {}, profile: id => (id === 1 ? profile : null), folder: join(scratch, 'paging-door') }, lines)
  type EntryFrame = Extract<MachineFrame, { kind: 'entry' }>
  type PageFrame = Extract<MachineFrame, { kind: 'page' }>
  const sentTo = (told: Told): EntryFrame[] => told.frames.flatMap(frame => (frame.kind === 'entry' ? [frame] : []))
  const pagesOf = (told: Told): PageFrame[] => told.frames.flatMap(frame => (frame.kind === 'page' ? [frame] : []))
  const toldWatching = (told: Told): Extract<MachineFrame, { kind: 'watching' }> | undefined => told.frames.flatMap(frame => (frame.kind === 'watching' ? [frame] : []))[0]
  const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from + 1) }, (_, at) => from + at)
  const watchesEnd = async (device: string, chat: ChatId, least: number): Promise<Told> => {
    const told = phone(device)
    paging.watch(told.phone, { kind: 'watch', chat, after: 0, least })
    await until(() => toldWatching(told) !== undefined)
    return told
  }
  const pageBack = async (told: Told, chat: ChatId, before: number, least: number): Promise<PageFrame | undefined> => {
    const had = pagesOf(told).length
    paging.earlier(told.phone, { kind: 'earlier', chat, before, least })
    await until(() => pagesOf(told).length > had)
    return pagesOf(told)[had]
  }
  const entire = phone('entire')
  paging.watch(entire.phone, { kind: 'watch', chat: PAGED_CHAT, after: 0 })
  await until(() => toldWatching(entire) !== undefined)
  const wholeLog = new Map(sentTo(entire).map(frame => [frame.n, frame]))
  const head = wholeLog.size
  const asWhole = (told: Told): boolean => sentTo(told).every(frame => j(frame) === j(wholeLog.get(frame.n)))
  const isA = (n: number, type: string): boolean => {
    const entry = wholeLog.get(n)?.entry
    return entry?.is === 'row' ? entry.row.type === type : entry?.is === type
  }
  const turnRow = sentTo(entire).find(frame => frame.entry.is === 'row' && frame.entry.row.type === 'turn' && frame.entry.row.turn_id === LONG_TURN)
  const longFrom = (turnRow?.n ?? 0) - 2
  const itsTurn = { turn: LONG_TURN, n: turnRow?.n, at: turnRow?.at }

  const ender = await watchesEnd('ender', PAGED_CHAT, 120)
  check(
    'a phone that holds nothing of a chat and asks for its end is sent from the beginning of a turn, the line that began it first, where one begins between the number it asked for and twice that back; under the numbers the whole log gives; and watching says where that is',
    head === 383 && longFrom === 181 && isA(longFrom, 'queued') && j(sentTo(ender).map(frame => frame.n)) === j(range(longFrom, head)) && asWhole(ender) && isDeepStrictEqual(ender.frames.at(-1), { kind: 'watching', chat: PAGED_CHAT, head, first: longFrom }) && isDeepStrictEqual(toldWatching(entire), { kind: 'watching', chat: PAGED_CHAT, head, first: 1 }),
    j({ head, longFrom, sent: [sentTo(ender)[0]?.n, sentTo(ender).at(-1)?.n, sentTo(ender).length], watching: ender.frames.at(-1), entire: toldWatching(entire) }),
  )

  const pages: PageFrame[] = []
  for (let before = longFrom; before > 1 && pages.length < 40; before = pages.at(-1)?.first ?? 1) {
    const page = await pageBack(ender, PAGED_CHAT, before, 20)
    if (page === undefined) break
    pages.push(page)
  }
  const emptyPage = await pageBack(ender, PAGED_CHAT, 1, 20)
  const inPages: number[][] = [[]]
  for (const frame of ender.frames.slice(ender.frames.findIndex(told => told.kind === 'watching') + 1)) {
    if (frame.kind === 'entry') inPages.at(-1)?.push(frame.n)
    if (frame.kind === 'page') inPages.push([])
  }
  check(
    'earlier is answered with the entries that end just before the number the phone names, then page; each page begins at the beginning of a turn and is no longer than twice what was asked; page after page they meet the first entry with none sent twice and none missing; and earlier at the first entry is an empty page',
    pages.length > 3 &&
      pages.every((page, at) => page.before === (at === 0 ? longFrom : pages[at - 1]?.first) && page.within === undefined && isA(page.first, 'queued') && page.before - page.first <= 40 && (page.before - page.first >= 20 || page.first === 1) && j(inPages[at]) === j(range(page.first, page.before - 1))) &&
      pages.at(-1)?.first === 1 &&
      isDeepStrictEqual(emptyPage, { kind: 'page', chat: PAGED_CHAT, first: 1, before: 1 }) &&
      j(inPages.at(-2)) === j([]) &&
      j(sentTo(ender).map(frame => frame.n).sort((a, b) => a - b)) === j(range(1, head)) &&
      asWhole(ender),
    j({ pages: pages.map(page => [page.first, page.before, page.within]), emptyPage, sizes: inPages.map(page => page.length), sent: sentTo(ender).length }),
  )

  const inside = await watchesEnd('inside', PAGED_CHAT, 21)
  const insideAt = toldWatching(inside)
  const insideFirst = insideAt?.first ?? 0
  const callsHeld = new Set(sentTo(inside).flatMap(frame => (frame.entry.is === 'row' && frame.entry.row.type === 'tool_call' ? [frame.entry.row.call_id] : [])))
  const orphans = sentTo(inside).flatMap(frame => (frame.entry.is === 'row' && frame.entry.row.type === 'tool_result' && !callsHeld.has(frame.entry.row.call_id) ? [frame.n] : []))
  const insidePages: PageFrame[] = []
  for (let before = insideFirst; before > longFrom && insidePages.length < 40; before = insidePages.at(-1)?.first ?? 1) {
    const page = await pageBack(inside, PAGED_CHAT, before, 21)
    if (page === undefined) break
    insidePages.push(page)
  }
  check(
    'a turn longer than twice what was asked is not sent whole: the window begins inside it, no further back than twice what was asked, at a row where no call is waiting for its result, and names the turn it is in, the number of its first row and when that was; each earlier page inside the turn names it too, and the page that reaches the turn\'s beginning names none',
    insideFirst <= head - 20 &&
      insideFirst >= head - 41 &&
      isA(head - 20, 'tool_result') &&
      insideFirst < head - 20 &&
      orphans.length === 0 &&
      isDeepStrictEqual(insideAt?.within, itsTurn) &&
      j(sentTo(inside).slice(0, head - insideFirst + 1).map(frame => frame.n)) === j(range(insideFirst, head)) &&
      insidePages.length > 3 &&
      insidePages.every(page => (page.first > (turnRow?.n ?? 0) ? isDeepStrictEqual(page.within, itsTurn) : page.first <= longFrom && page.within === undefined) && page.before - page.first <= 42) &&
      (insidePages.at(-1)?.first ?? head) <= longFrom &&
      asWhole(inside),
    j({ watching: insideAt, itsTurn, orphans, naive: wholeLog.get(head - 20)?.entry, pages: insidePages.map(page => [page.first, page.before, page.within?.n]) }),
  )

  const astray = await watchesEnd('astray', PAGED_CHAT, 20)
  const strayHeld = astray.frames.length
  const unwatched = phone('unwatched')
  paging.earlier(astray.phone, { kind: 'earlier', chat: CHAT, before: 5, least: 10 })
  paging.earlier(astray.phone, { kind: 'earlier', chat: PAGED_CHAT, before: head + 2, least: 10 })
  paging.earlier(unwatched.phone, { kind: 'earlier', chat: PAGED_CHAT, before: 5, least: 10 })
  check(
    'earlier for a chat the phone is not watching, or from a number the log never reached, is answered gone and nothing else',
    j(astray.frames.slice(strayHeld)) === j([{ kind: 'gone', chat: CHAT }, { kind: 'gone', chat: PAGED_CHAT }]) && j(unwatched.frames) === j([{ kind: 'gone', chat: PAGED_CHAT }]),
    j({ astray: astray.frames.slice(strayHeld), unwatched: unwatched.frames }),
  )

  const mixed = await watchesEnd('mixed', PAGED_CHAT, 21)
  const mixedHeld = mixed.frames.length
  mixed.unsent = 2 * 1024 * 1024
  paging.earlier(mixed.phone, { kind: 'earlier', chat: PAGED_CHAT, before: toldWatching(mixed)?.first ?? 0, least: 300 })
  appendFileSync(paged, encodeSeedTranscript(work(3, 50), PAGED))
  await until(() => paging.facts({ profile: 1, session: PAGED })?.head === head + 12)
  mixed.unsent = 0
  await until(() => pagesOf(mixed).length === 1 && sentTo(mixed).at(-1)?.n === head + 12)
  const afterWatching = mixed.frames.slice(mixedHeld).flatMap((frame): Array<number | string> => (frame.kind === 'entry' ? [frame.n] : frame.kind === 'page' ? ['page'] : []))
  const longPage = pagesOf(mixed)[0]
  check(
    'a page is not mixed with what the session logs meanwhile: with a page of three hundred entries asked for over a slow link and twelve new entries logged before one of them is sent, the phone is sent the page\'s entries in order, then page, and only then the new ones',
    longPage !== undefined && longPage.before - longPage.first === 300 && j(afterWatching) === j([...range(longPage.first, longPage.before - 1), 'page', ...range(head + 1, head + 12)]),
    j({ page: longPage, sent: afterWatching.length, begins: afterWatching.slice(0, 2), aroundThePage: afterWatching.slice(298, 303), ends: afterWatching.slice(-2) }),
  )
  for (const told of [entire, ender, inside, astray, mixed]) told.close()

  const REACH = '34343434-3434-4343-8343-343434343434'
  const REACH_CHAT = `1.${REACH}` as ChatId
  const REACH_TURN = uuid(68_000)
  const LOST = uuid(58_001)
  const WAITS = uuid(58_002)
  const reach = join(scratch, 'reach.jsonl')
  writeFileSync(reach, encodeSeedTranscript([...turnOf(100, [queue('enqueue', LOST, 'a line the session lost')]), ...turnOf(101), { type: 'turn-start', sessionId: REACH, turnId: REACH_TURN, timestamp: tick() }, ...work(3, 100)], REACH))
  listed.set(REACH, reach)
  const opener = phone('opener')
  paging.watch(opener.phone, { kind: 'watch', chat: REACH_CHAT, after: 0 })
  await until(() => toldWatching(opener) !== undefined)
  const asksOfReach = (asks: SessionAsksV1['asks'], settled: SessionAskSettlementV1[] = []): void => {
    const read: SessionAsksV1 = { schema: 1, sessionId: REACH, asks, ...(settled.length === 0 ? {} : { settled }) }
    publishSessionAsks(read, daemonDir)
    paging.asks({ profile: 1, session: REACH }, read)
  }
  const queueOfReach = (waiting: string[]): void =>
    publishSessionFacts({ schema: 1, sessionId: REACH, atMs: askedAt, model: { effective: 'stand-in', setting: null }, usage: {}, queue: waiting.map(line => ({ uuid: line, value: 'a line that waits', mode: 'prompt' })) } as unknown as SessionFactsV1, daemonDir)
  asksOfReach([{ requestId: 'ask-far', toolUseId: 'toolu_crew', toolName: 'Write', input: { file_path: '/tmp/held.txt' }, askedAt, agentId: 'agent-1', limitMs: 60_000 }])
  appendFileSync(reach, encodeSeedTranscript([queue('enqueue', WAITS, 'a line that waits'), ...work(60, 103)], REACH))
  await until(() => sentTo(opener).length === 268)
  const numberOf = (holds: (entry: EntryFrame['entry']) => boolean): number => sentTo(opener).find(frame => holds(frame.entry))?.n ?? 0
  const lostAt = numberOf(entry => entry.is === 'queued' && entry.prompt.id === LOST)
  const askAt = numberOf(entry => entry.is === 'ask')
  const waitsAt = numberOf(entry => entry.is === 'queued' && entry.prompt.id === WAITS)
  queueOfReach([WAITS])
  const toTheAsk = toldWatching(await watchesEnd('to-the-ask', REACH_CHAT, 10))
  asksOfReach([], [{ requestId: 'ask-far', how: 'answered', at: askedAt + 1000, by: 'operator', allow: true }])
  await until(() => sentTo(opener).length === 269)
  const toTheLine = toldWatching(await watchesEnd('to-the-line', REACH_CHAT, 10))
  queueOfReach([])
  const toNothing = toldWatching(await watchesEnd('to-nothing', REACH_CHAT, 10))
  check(
    'the window that ends at the head reaches back to what is still open, however far: to an ask that still stands, and, once that is settled, to a line the session still holds in its queue; with neither it is the size asked for, and a line the session no longer holds, left in the log with nothing after it, pulls no window back',
    lostAt === 4 && askAt === 27 && waitsAt === 28 && toTheAsk?.first === askAt && toTheAsk.head === 268 && toTheAsk.within?.turn === REACH_TURN && toTheLine?.first === waitsAt && toTheLine.head === 269 && toNothing?.first !== undefined && toNothing.first >= 269 - 19 && toNothing.first <= 269 - 9,
    j({ lostAt, askAt, waitsAt, toTheAsk, toTheLine, toNothing }),
  )
  paging.end()

  const KEPT = '77777777-7777-4777-8777-777777777777'
  mkdirSync(ownDaemonDir(), { recursive: true })
  writeFileSync(concourseWorkersPath(), j({ version: 1, workers: { 'concourse-w7': { schema: 1, runnerId: 'concourse-w7', sessionId: KEPT, workspaceId: scratch, isolation: 'shared', modelKey: 'stand-in', spawnedAt: askedAt, lastLiveAt: askedAt } } }))
  publishSessionAsks({ schema: 1, sessionId: KEPT, asks: [], settled: [{ requestId: 'ask-earlier', how: 'answered', at: askedAt, by: 'operator', allow: true }] })
  const leftSoFar = (): SessionAskSettlementV1[] => readSessionAsks(KEPT)?.settled ?? []
  const heldThenDenied = (by: string): { stood: number; outcome: string } => {
    holdWorkerAsk('concourse-w7', { kind: 'tool', tool_use_id: 'toolu_k', tool_name: 'Write', input: { file_path: '/tmp/held.txt' } }, undefined, undefined, () => 'attached')
    const stood = readSessionAsks(KEPT)?.asks ?? []
    return { stood: stood.length, outcome: answerPermissionAsk(stood[0]?.requestId ?? '', KEPT, false, by, undefined, { feedback: 'not now' }).outcome }
  }
  const firstHeld = heldThenDenied('phone:actor')
  const afterOne = leftSoFar().map(told => `${told.requestId === 'ask-earlier' ? 'the earlier daemon\'s' : 'this daemon\'s'} ${told.how} by ${told.by}: ${told.allow === true ? 'allow' : `deny, ${told.message}`}`)
  for (let more = 0; more < 16; more++) heldThenDenied('operator')
  const afterMany = leftSoFar()
  check(
    'the asks file keeps how an ask left when the daemon starts again: what an earlier daemon wrote stays beside what this one settles, and a session keeps its last sixteen',
    firstHeld.stood === 1 && firstHeld.outcome === 'applied' && j(afterOne) === j(['the earlier daemon\'s answered by operator: allow', 'this daemon\'s answered by phone:actor: deny, not now']) && afterMany.length === 16 && afterMany.every(told => told.requestId !== 'ask-earlier' && told.by === 'operator'),
    j({ firstHeld, afterOne, kept: afterMany.map(told => told.by) }),
  )

  const NAMED = 'abcdabcd-1111-4111-8111-abcdabcdabcd'
  const namedAsk = (call: string, id: string): ReturnType<typeof holdWorkerAsk> => holdWorkerAsk('concourse-w7', { kind: 'tool', tool_use_id: call, tool_name: 'Write', input: { file_path: '/tmp/held.txt' }, request_id: id }, undefined, undefined, () => 'attached')
  const firstNamed = namedAsk('toolu_named', NAMED)
  const underTheSameId = await namedAsk('toolu_second', NAMED).answer
  const notAnId = await namedAsk('toolu_third', 'ask-1').answer
  const standsNamed = (readSessionAsks(KEPT)?.asks ?? []).map(ask => ({ id: ask.requestId, call: ask.toolUseId, named: ask.named ?? false }))
  const answeredNamed = answerPermissionAsk(NAMED, KEPT, true, 'phone:actor').outcome
  const namedTold = await firstNamed.answer
  check(
    'an ask whose runner names its id is held under that id and marked named; a second ask under an id that stands is refused at once, as nobody\'s, and the one standing is untouched and answered as before; an id that is not an ask id is refused the same way',
    j(standsNamed) === j([{ id: NAMED, call: 'toolu_named', named: true }]) && underTheSameId.outcome === 'deny' && underTheSameId.by === 'nobody' && notAnId.outcome === 'deny' && notAnId.by === 'nobody' && answeredNamed === 'applied' && namedTold.outcome === 'allow' && namedTold.by === 'phone:actor',
    j({ standsNamed, underTheSameId, notAnId, answeredNamed, namedTold }),
  )

  let knownIn = 0
  while (clientPresenceVerdict(Date.now() + knownIn, () => true) === 'unknown') knownIn += 100
  const tableBorn = Date.now() + knownIn - 30_000
  const table = { now: tableBorn, unreadable: false }
  const atSecond = (second: number): void => {
    table.now = tableBorn + second * 1000
  }
  const verdict = (): ReturnType<typeof clientPresenceVerdict> => (table.unreadable ? 'unknown' : clientPresenceVerdict(table.now, () => true))
  const standing = (): string[] => (readSessionAsks(KEPT)?.asks ?? []).map(ask => ask.toolUseId)
  const asks = (call: string): ReturnType<typeof holdWorkerAsk> => holdWorkerAsk('concourse-w7', { kind: 'tool', tool_use_id: call, tool_name: 'Write', input: { file_path: '/tmp/held.txt' } }, undefined, undefined, verdict)
  const toldSoFar = (held: ReturnType<typeof holdWorkerAsk>): Promise<Awaited<ReturnType<typeof holdWorkerAsk>['answer']> | null> => Promise.race([held.answer, new Promise<null>(done => setImmediate(() => done(null)))])
  const seated = (phoneHold?: { pid: number; at: number }): void =>
    writeFileSync(concourseWorkersPath(), j({ version: 1, workers: { 'concourse-w7': { schema: 1, runnerId: 'concourse-w7', sessionId: KEPT, workspaceId: scratch, isolation: 'shared', modelKey: 'stand-in', spawnedAt: askedAt, lastLiveAt: askedAt, ...(phoneHold === undefined ? {} : { phoneHold }) } } }))

  atSecond(5)
  const alone = asks('toolu_alone')
  const aloneStood = { verdict: verdict(), standing: standing() }
  atSecond(29)
  clientPresenceLooksAgain(table.now)
  const aloneAt29 = { verdict: verdict(), standing: standing(), told: await toldSoFar(alone) }
  atSecond(31)
  clientPresenceLooksAgain(table.now)
  const aloneTold = await toldSoFar(alone)
  const atOnce = await asks('toolu_at_once').answer
  check(
    'an ask raised in a daemon\'s first seconds, before it knows whether a window is attached, stands; at the moment thirty seconds have passed with none, the daemon judges it once more and refuses it as unattended, in the words of an ask refused at once, and the asks file says it left',
    j(aloneStood) === j({ verdict: 'unknown', standing: ['toolu_alone'] }) && j(aloneAt29) === j({ verdict: 'unknown', standing: ['toolu_alone'], told: null }) && aloneTold?.outcome === 'deny' && j(aloneTold) === j(atOnce) && standing().length === 0 && leftSoFar().at(-1)?.how === 'withdrawn',
    j({ aloneStood, aloneAt29, aloneTold, atOnce, standing: standing(), left: leftSoFar().at(-1) }),
  )

  atSecond(5)
  asks('toolu_phone')
  seated({ pid: process.pid, at: table.now })
  atSecond(31)
  clientPresenceLooksAgain(table.now)
  const phoneStands = standing()
  seated()
  answerPermissionAsk(readSessionAsks(KEPT)?.asks[0]?.requestId ?? '', KEPT, false, 'phone:actor')
  atSecond(5)
  const undecided = asks('toolu_unread')
  atSecond(31)
  table.unreadable = true
  clientPresenceLooksAgain(table.now)
  const unreadAt31 = { standing: standing(), told: await toldSoFar(undecided) }
  table.unreadable = false
  atSecond(41)
  clientPresenceLooksAgain(table.now)
  const unreadAt41 = { standing: standing(), told: (await toldSoFar(undecided))?.outcome }
  check(
    'the same ask stands when the phone has taken the session by then; and when the daemon still cannot tell at thirty seconds, the judgement waits and is made at the next look that can',
    j(phoneStands) === j(['toolu_phone']) && j(unreadAt31) === j({ standing: ['toolu_unread'], told: null }) && j(unreadAt41) === j({ standing: [], told: 'deny' }),
    j({ phoneStands, unreadAt31, unreadAt41 }),
  )

  atSecond(5)
  const beforeWindow = asks('toolu_window')
  atSecond(10)
  noteClientPresence(process.pid, 'screen', table.now)
  const withWindow = { verdict: verdict(), standing: standing() }
  atSecond(45)
  table.unreadable = true
  const afterWindow = asks('toolu_after')
  table.unreadable = false
  clientPresenceLooksAgain(table.now)
  check(
    'a window that reports itself before the thirty seconds are out settles it the other way: the ask stands as an ask with a window attached, and a later judgement, made for another ask after that window has gone, does not refuse it',
    j(withWindow) === j({ verdict: 'attached', standing: ['toolu_window'] }) && verdict() === 'absent' && (await toldSoFar(afterWindow))?.outcome === 'deny' && (await toldSoFar(beforeWindow)) === null && j(standing()) === j(['toolu_window']),
    j({ withWindow, verdictAt45: verdict(), after: await toldSoFar(afterWindow), before: await toldSoFar(beforeWindow), standing: standing() }),
  )

  const confirms = (): ReturnType<typeof holdCloudSeatAsk> => holdCloudSeatAsk('concourse-w7', { card: { title: 'Start a cloud crewmate?', subtitle: 'one machine', lines: [], yesLabel: 'Start', cancelLabel: 'Cancel' } } as never, new AbortController().signal, undefined, verdict)
  const confirmedSoFar = (asked: ReturnType<typeof holdCloudSeatAsk>): Promise<Awaited<ReturnType<typeof holdCloudSeatAsk>> | null> => Promise.race([asked, new Promise<null>(done => setImmediate(() => done(null)))])
  const cardsStanding = (): number => (readSessionAsks(KEPT)?.cloudSeatAsks ?? []).length
  atSecond(50)
  const refusedAtOnce = await confirms()
  table.unreadable = true
  const confirming = confirms()
  const confirmingStood = { cards: cardsStanding(), told: await confirmedSoFar(confirming) }
  table.unreadable = false
  clientPresenceLooksAgain(table.now)
  const confirmingTold = await confirmedSoFar(confirming)
  check(
    'a cloud crewmate\'s confirmation raised while the daemon cannot tell stands the same way; judged with nobody attached it is refused as one refused at once, its card leaves the asks file, and the ask that a window settled still stands',
    refusedAtOnce.outcome === 'no-screen' && j(confirmingStood) === j({ cards: 1, told: null }) && j(confirmingTold) === j(refusedAtOnce) && cardsStanding() === 0 && j(standing()) === j(['toolu_window']),
    j({ refusedAtOnce, confirmingStood, confirmingTold, cards: cardsStanding(), standing: standing() }),
  )

  let looks = 0
  const unknownThenAbsent = (): 'unknown' | 'absent' => (looks++ === 0 ? 'unknown' : 'absent')
  const crossing = holdWorkerAsk('concourse-w7', { kind: 'tool', tool_use_id: 'toolu_crossing', tool_name: 'Write', input: { file_path: '/tmp/held.txt' }, agent_id: 'agent-1' }, undefined, 60_000, unknownThenAbsent)
  const crossingTold = await toldSoFar(crossing)
  const crossingLeft = leftSoFar().at(-1)
  const itsObligation = async (): Promise<string> => (await listObligations({ scope: 'switchboard' })).find(held => held.ref === `permission:${crossingLeft?.requestId}`)?.status ?? 'none'
  const settledBy = Date.now() + 5000
  while ((await itsObligation()) !== 'withdrawn' && Date.now() < settledBy) await Bun.sleep(20)
  check(
    'an ask whose judgement comes in the very act of holding it (unknown when it was weighed, known absent a moment later, the table already knowing) is refused like the rest and leaves nothing open behind it: no ask in the asks file, and its obligation on the switchboard exists and is withdrawn',
    looks === 2 && crossingTold?.outcome === 'deny' && j(crossingTold) === j(atOnce) && crossingLeft?.how === 'withdrawn' && !standing().includes('toolu_crossing') && (await itsObligation()) === 'withdrawn',
    j({ looks, crossingTold, crossingLeft, standing: standing(), obligation: await itsObligation() }),
  )
  const acquired = join(scratch, 'acquired-door')
  mkdirSync(join(acquired, 'chat'), { recursive: true })
  writeFileSync(join(acquired, 'chat', 'facts.json'), `${j({ since: BEFORE_EVERY_LINE, chats: {} })}\n`)
  const grows = join(scratch, 'acquired-grows.jsonl')
  writeFileSync(grows, readFileSync(crowded))
  const acquiredChats = new Map<string, string>([grows, ...Array.from({ length: 8 }, (_, at) => join(scratch, `crowd-${at}.jsonl`)), file].map((transcript, at) => [`0000000${at}-0000-4000-8000-000000000000`, transcript]))
  const acquiredPlaced = [...acquiredChats].map(([session, transcript]) => ({ name: { profile: 1, session }, place: { transcript, workspace: scratch } }))
  const acquiredDoor = {
    place: (chat: { session: string }) => {
      const transcript = acquiredChats.get(chat.session)
      return transcript === undefined ? null : { transcript, workspace: scratch }
    },
    chatChanged: () => {},
    profile: (id: number) => (id === 1 ? profile : null),
    folder: acquired,
  }
  const factsOf = (keeper: ReturnType<typeof createWatches>) => acquiredPlaced.map(({ name }) => keeper.facts(name))
  const firstKeeper = createWatches(acquiredDoor, lines)
  firstKeeper.listed(acquiredPlaced)
  await firstKeeper.ready()
  const firstFacts = factsOf(firstKeeper)
  firstKeeper.end()
  const keptAtRest = readFileSync(join(acquired, 'chat', 'facts.json'), 'utf8')
  const readBeforeTakeover = transcriptReaderCensus.bytesRead
  const nextKeeper = createWatches(acquiredDoor, lines)
  nextKeeper.listed(acquiredPlaced)
  await nextKeeper.ready()
  const readAtTakeover = transcriptReaderCensus.bytesRead - readBeforeTakeover
  const allBytes = acquiredPlaced.reduce((sum, { place }) => sum + statSync(place.transcript).size, 0)
  const lastLineRecords = Object.values((JSON.parse(keptAtRest) as { chats: Record<string, { read?: { last?: { said?: { bytes?: number } } | null } | null }> }).chats).reduce((sum, chat) => sum + (chat.read?.last?.said?.bytes ?? Number.NaN), 0)
  check(
    `a keeper that takes the door after another, with no transcript changed, reads the one record of each chat's last line and nothing more (${readAtTakeover} bytes, the length of those records, where the transcripts hold ${allBytes}) and shows each chat as the keeper before it did`,
    readAtTakeover === lastLineRecords && j(factsOf(nextKeeper)) === j(firstFacts) && firstFacts.slice(0, 9).every(facts => facts?.unread === 9000 && facts.last?.text.startsWith('A reply among many, the 8999th') === true) && j(firstFacts[9]) === j(facts),
    j({ readAtTakeover, lastLineRecords, allBytes, first: firstFacts[0], next: factsOf(nextKeeper)[0], aLineOfYours: factsOf(nextKeeper)[9] }),
  )
  check(
    'what is kept of each chat between keepers is numbers and places in its transcript, a line of yours and a reply of Mercury’s alike, and none of their words',
    !keptAtRest.includes('A reply among many') && !keptAtRest.includes(facts?.last?.text ?? 'no last line') && keptAtRest.includes('"first":') && keptAtRest.includes('"reply":'),
    keptAtRest.slice(0, 600),
  )
  appendFileSync(grows, encodeSeedTranscript([...crowdedRows, said(29_999, 'msg_after_takeover', 'One more reply after the takeover.', 'end_turn')], SESSION).slice(encodeSeedTranscript(crowdedRows, SESSION).length))
  nextKeeper.listed(acquiredPlaced)
  const grownName = acquiredPlaced[0]!.name
  const grown = await until(() => nextKeeper.facts(grownName)?.unread === 9001)
  check(
    'a transcript that grew after the keeper before read it is read again, and its chat counts the new reply and shows it as its last line, while the others stay as they were',
    grown && nextKeeper.facts(grownName)?.last?.text === 'One more reply after the takeover.' && j(factsOf(nextKeeper).slice(1)) === j(firstFacts.slice(1)),
    j({ grown: nextKeeper.facts(grownName), others: factsOf(nextKeeper)[1] }),
  )
  const quietName = acquiredPlaced[1]!.name
  const quietJournal = join(acquired, 'chat', 'asks', `1.${quietName.session}.jsonl`)
  nextKeeper.asks(quietName, reading([{ id: 'ask-after-takeover', call: 'toolu_of_a_check', virtual: true }]))
  const askKept = await until(() => existsSync(quietJournal) && readFileSync(quietJournal, 'utf8').includes('ask-after-takeover'))
  check(
    'an ask raised in a chat whose transcript the keeper has not read is kept in that chat’s log at its head, after the transcript is read',
    askKept && nextKeeper.facts(quietName)?.head === (firstFacts[1]?.head ?? 0) + 1 && nextKeeper.facts(quietName)?.unread === 9000,
    j({ askKept, now: nextKeeper.facts(quietName), was: firstFacts[1]?.head }),
  )
  nextKeeper.end()

  const VERSIONED = '0000000a-0000-4000-8000-000000000000'
  const versionedRows = [
    queue('enqueue', P1, 'a line before a new version of the log'),
    queue('dequeue', P1),
    { type: 'turn-start', sessionId: SESSION, turnId: T1, timestamp: tick() },
    { type: 'user', uuid: P1, timestamp: tick(), sessionId: SESSION, message: { role: 'user', content: 'a line before a new version of the log' } },
    said(31_000, 'msg_seen_before', 'The reply the phone saw.', 'end_turn'),
    { type: 'turn-end', sessionId: SESSION, turnId: T1, status: 'completed', timestamp: tick() },
    { ...createAssistantMessage({ content: NO_RESPONSE_REQUESTED }), timestamp: tick(), sessionId: SESSION },
    { ...createAssistantMessage({ content: NO_RESPONSE_REQUESTED }), timestamp: tick(), sessionId: SESSION },
  ]
  const versioned = join(scratch, 'versioned.jsonl')
  const versionedBytes = encodeSeedTranscript(versionedRows, SESSION)
  writeFileSync(versioned, versionedBytes)
  const versionedLines = versionedBytes.split('\n')
  const seenReplyLine = versionedLines.findIndex(line => line.includes('msg_seen_before'))
  const seenReply = { record: Buffer.byteLength(versionedLines.slice(0, seenReplyLine).map(line => `${line}\n`).join('')), bytes: Buffer.byteLength(`${versionedLines[seenReplyLine]}\n`), reply: 0 }
  const headNow = project(versioned, Infinity).length
  const versionedDoorFolder = join(scratch, 'versioned-door')
  mkdirSync(join(versionedDoorFolder, 'chat'), { recursive: true })
  const BEFORE = '0000000b-0000-4000-8000-000000000000'
  const UNNAMED = '00000011-0000-4000-8000-000000000000'
  const firstReplyMark = project(file, Infinity).findIndex(logged => logged.entry.is === 'row' && logged.entry.row.type === 'text') + 1
  const firstReplyPlace = (() => {
    const projection = createProjection(SESSION)
    for (const record of readTranscript(file, 0, Infinity).records) for (const entered of projection.take(record)) if (entered.entry.is === 'row' && entered.entry.row.type === 'text') return entered.said
    return undefined
  })()
  writeFileSync(
    join(versionedDoorFolder, 'chat', 'facts.json'),
    `${j({ since: BEFORE_EVERY_LINE, chats: { [`1.${VERSIONED}`]: { version: '2', mark: headNow + 4, seen: seenReply, head: headNow + 4, unread: 0 }, [`1.${BEFORE}`]: { version: '3', mark: firstReplyMark, seen: firstReplyPlace, head: first.length, unread: 1, read: null }, [`1.${UNNAMED}`]: { mark: firstReplyMark, head: first.length, unread: 1 } } })}\n`,
  )
  const versionedName = { profile: 1, session: VERSIONED }
  const beforeName = { profile: 1, session: BEFORE }
  const unnamedName = { profile: 1, session: UNNAMED }
  const versionedPlaced = [{ name: versionedName, place: { transcript: versioned, workspace: scratch } }, { name: beforeName, place: { transcript: file, workspace: scratch } }, { name: unnamedName, place: { transcript: file, workspace: scratch } }]
  const afterVersion = createWatches({ place: (chat: { session: string }) => versionedPlaced.find(placed => placed.name.session === chat.session)?.place ?? null, chatChanged: () => {}, profile: (id: number) => (id === 1 ? profile : null), folder: versionedDoorFolder }, lines)
  afterVersion.listed(versionedPlaced)
  await afterVersion.ready()
  const seenStaysSeen = afterVersion.facts(versionedName)?.unread
  const nextRows = [...versionedRows, { type: 'turn-start', sessionId: SESSION, turnId: T2, timestamp: tick() }, said(31_001, 'msg_next_real', 'The next real reply.', 'end_turn'), { type: 'turn-end', sessionId: SESSION, turnId: T2, status: 'completed', timestamp: tick() }]
  appendFileSync(versioned, encodeSeedTranscript(nextRows, SESSION).slice(versionedBytes.length))
  afterVersion.listed(versionedPlaced)
  const nextCounted = await until(() => afterVersion.facts(versionedName)?.unread === 1)
  check(
    'a mark kept by the version of the log before, past two replies this version no longer shows, is moved through the place of the last reply it had seen: that reply stays read and the next real reply is unread 1',
    seenStaysSeen === 0 && nextCounted && afterVersion.facts(versionedName)?.last?.text === 'The next real reply.',
    j({ seenStaysSeen, now: afterVersion.facts(versionedName), headNow }),
  )
  const keptAfter = (JSON.parse(readFileSync(join(versionedDoorFolder, 'chat', 'facts.json'), 'utf8')) as { chats: Record<string, { version?: string; mark?: number; seen?: unknown }> }).chats
  check(
    'a mark kept by the version before this one, with the place of the last reply its phone saw, is moved through that place: the one reply after it stays unread, and the file then names this version and the same place',
    firstReplyPlace !== undefined && afterVersion.facts(beforeName)?.unread === 1 && keptAfter[`1.${BEFORE}`]?.version === LOG_VERSION && isDeepStrictEqual(keptAfter[`1.${BEFORE}`]?.seen, firstReplyPlace),
    j({ now: afterVersion.facts(beforeName), kept: keptAfter[`1.${BEFORE}`], firstReplyPlace, firstReplyMark }),
  )
  check(
    'a mark kept before the file named a version names no place of a reply, and its numbering is not this version’s: its chat counts what it holds now as read, and the file then names this version',
    afterVersion.facts(unnamedName)?.unread === 0 && keptAfter[`1.${UNNAMED}`]?.version === LOG_VERSION && keptAfter[`1.${UNNAMED}`]?.mark === first.length,
    j({ now: afterVersion.facts(unnamedName), kept: keptAfter[`1.${UNNAMED}`], head: first.length }),
  )
  afterVersion.end()
  const SWITCHED = '0000000f-0000-4000-8000-000000000000'
  const modelOf = (): Array<string | undefined> => {
    const record = readSessionWorkers()['concourse-w8']
    return [record?.modelKey, record?.pendingModelKey]
  }
  updateConcourseWorkers(workers => {
    workers['concourse-w8'] = { schema: 1, runnerId: 'concourse-w8', sessionId: SWITCHED, workspaceId: scratch, isolation: 'shared', modelKey: 'the-model-asked-for', spawnedAt: askedAt, lastLiveAt: askedAt }
  })
  const ownersControl = makeConcourseControl({ roster: emptyRoster } as never, { concourseDispatchHandler: dispatch, requestShutdown: () => {} })
  const ownersOps = join(ownDaemonDir(), 'concourse-control-ops.json')
  const opsHeld = (): Record<string, Record<string, unknown>> => (JSON.parse(readFileSync(ownersOps, 'utf8')) as { ops: Record<string, Record<string, unknown>> }).ops
  const manyOpsLater = (): void => {
    const newest = Math.max(...Object.values(opsHeld()).map(op => Number(op.atMs)))
    const others = Object.fromEntries(Array.from({ length: 201 }, (_, at) => [`another-op-${at}`, { clientOpId: `another-op-${at}`, action: SESSION_VERBS.interrupt.daemon.action, sessionId: SWITCHED, outcome: 'noop', atMs: newest + 1 + at }]))
    writeFileSync(ownersOps, j({ version: 1, ops: { ...opsHeld(), ...others } }))
  }
  const theSwitch = { action: SESSION_VERBS.setModel.daemon.action, sessionId: SWITCHED, by: 'phone:actor', model: 'the-model-asked-for', clientOpId: asOnce('m-once') }
  const switchedOnce = await ownersControl(theSwitch)
  manyOpsLater()
  updateConcourseWorkers(workers => {
    workers['concourse-w8']!.modelKey = 'a-model-chosen-since'
  })
  const laterChoice = await ownersControl({ ...theSwitch, model: 'a-model-chosen-since', clientOpId: asOnce('m-later') })
  const opsThen = Object.keys(opsHeld()).length
  const switchedAgain = await ownersControl(theSwitch)
  check(
    'a model switch asked again under the same op, after more than two hundred other ops and after the session has moved to a later choice of model, is answered by the daemon that owns the session as it was the first time, from its record of that op, and the model stays the later choice',
    j(switchedOnce) === j({ outcome: 'noop', detail: 'already on the-model-asked-for' }) && laterChoice.outcome === 'noop' && opsThen === 202 && j(switchedAgain) === j(switchedOnce) && j(modelOf()) === j(['a-model-chosen-since', undefined]),
    j({ switchedOnce, laterChoice, opsThen, switchedAgain, now: modelOf() }),
  )

  holdWorkerAsk('concourse-w8', { kind: 'tool', tool_use_id: 'toolu_once', tool_name: 'Write', input: { file_path: '/tmp/held.txt' } }, undefined, undefined, () => 'attached')
  const askedOnce = readSessionAsks(SWITCHED)?.asks[0]?.requestId ?? ''
  const theAnswer = { action: SESSION_VERBS.answerAsk.daemon.action, sessionId: SWITCHED, by: 'phone:actor', requestId: askedOnce, allow: false, answer: { feedback: 'not now' }, clientOpId: asOnce('a-once') }
  const answeredOnce = await ownersControl(theAnswer)
  const settledOnce = readSessionAsks(SWITCHED)?.settled ?? []
  manyOpsLater()
  await ownersControl({ ...theSwitch, clientOpId: asOnce('m-after-the-answer') })
  const answerForgotten = opsHeld()[asOnce('a-once')] === undefined
  const answeredAgain = await ownersControl(theAnswer)
  check(
    'an answer sent again after the daemon’s record no longer holds its op changes nothing: the ask it answered stays settled as it was, by the same hand with the same answer, and nothing is applied a second time',
    askedOnce !== '' && answeredOnce.outcome === 'applied' && settledOnce.length === 1 && settledOnce[0]?.by === 'phone:actor' && settledOnce[0].allow === false && answerForgotten && answeredAgain.outcome !== 'applied' && j(readSessionAsks(SWITCHED)?.settled ?? []) === j(settledOnce) && (readSessionAsks(SWITCHED)?.asks ?? []).length === 0,
    j({ askedOnce, answeredOnce, settledOnce, answerForgotten, answeredAgain, now: readSessionAsks(SWITCHED) }),
  )

  updateConcourseWorkers(workers => {
    workers['concourse-w8']!.endedAt = askedAt + 1
  })
  manyOpsLater()
  await ownersControl({ action: SESSION_VERBS.interrupt.daemon.action, sessionId: SWITCHED, by: 'phone:actor', turnId: T1, clientOpId: asOnce('i-after-the-end') })
  check(
    'once a session has ended, the switches made in it are kept no longer than any other op',
    opsHeld()[asOnce('m-once')] === undefined && opsHeld()[asOnce('m-later')] === undefined && Object.keys(opsHeld()).length === 200,
    j({ held: Object.keys(opsHeld()).length, first: opsHeld()[asOnce('m-once')] ?? null }),
  )

  const WHEN_FIRST_ON = '2026-12-01T00:00:00.000Z'
  const WHOLE_CHAT = '1.0000000c-0000-4000-8000-000000000000' as ChatId
  const CUT_CHAT = '1.0000000d-0000-4000-8000-000000000000' as ChatId
  const asItStood = j({ since: WHEN_FIRST_ON, chats: { [WHOLE_CHAT]: { version: LOG_VERSION, mark: 7, seen: null, head: 9, unread: 1, read: null }, [CUT_CHAT]: { version: LOG_VERSION, mark: 3, seen: null, head: 4, unread: 0, read: null } } })
  const cutShort = asItStood.slice(0, asItStood.indexOf(CUT_CHAT) + 60)
  const saidOf = (text: string, folder: string) => {
    mkdirSync(join(folder, 'chat'), { recursive: true })
    writeFileSync(join(folder, 'chat', 'facts.json'), text)
    const lines: string[] = []
    const toTheLog = console.error
    console.error = (...words: unknown[]) => void lines.push(words.join(' '))
    try {
      const found = knownFacts(folder)
      const foundNext = knownFacts(folder)
      const aside = readdirSync(join(folder, 'chat')).filter(name => name.startsWith('facts.json.corrupt.'))
      return { found, foundNext, lines, aside, asideHolds: aside.map(name => readFileSync(join(folder, 'chat', name), 'utf8')) }
    } finally {
      console.error = toTheLog
    }
  }
  const cut = saidOf(cutShort, join(scratch, 'cut-short-door'))
  check(
    'a file of kept facts that is cut short is kept aside as it stood; the chat it still holds whole keeps its mark and its unread reply, the time the door was first on is kept, and the daemon says so once, also when the next keeper comes',
    cut.aside.length === 1 && cut.asideHolds[0] === cutShort && cut.found.since === WHEN_FIRST_ON && cut.found.of(WHOLE_CHAT)?.mark === 7 && cut.found.of(WHOLE_CHAT)?.unread === 1 && cut.found.of(CUT_CHAT) === undefined && cut.foundNext.since === WHEN_FIRST_ON && cut.foundNext.of(WHOLE_CHAT)?.mark === 7 && cut.lines.length === 1 && cut.lines[0]!.includes(cut.aside[0]!) && cut.lines[0]!.includes('1 chat(s) keep their read marks'),
    j({ aside: cut.aside, same: cut.asideHolds[0] === cutShort, since: cut.found.since, whole: cut.found.of(WHOLE_CHAT), cutChat: cut.found.of(CUT_CHAT), next: cut.foundNext.of(WHOLE_CHAT), lines: cut.lines }),
  )
  const noise = saidOf('what no door wrote', join(scratch, 'noise-door'))
  check(
    'a file of kept facts with nothing of the door’s in it is kept aside as it stood, and the daemon says once that the time the door was first on is lost and every chat counts what it holds now as read',
    noise.aside.length === 1 && noise.asideHolds[0] === 'what no door wrote' && !Number.isNaN(Date.parse(noise.found.since)) && noise.foundNext.since === noise.found.since && noise.lines.length === 1 && noise.lines[0]!.includes('counts what it holds now as read'),
    j({ aside: noise.aside, since: noise.found.since, next: noise.foundNext.since, lines: noise.lines }),
  )
  const NTFS_CHAT = '1.00000010-0000-4000-8000-000000000000' as ChatId
  const readOnNtfs = { size: 2048, ino: 2 ** 60 + 2 ** 12, mtime: 1765584000000.25, journal: 0, before: 0, first: null, last: null }
  const onNtfs = saidOf(j({ since: WHEN_FIRST_ON, chats: { [NTFS_CHAT]: { version: LOG_VERSION, mark: 2, seen: null, head: 2, unread: 0, read: readOnNtfs } } }), join(scratch, 'ntfs-door'))
  check(
    'what a keeper kept of how far a chat’s transcript was read is kept for the next keeper also when the transcript’s file id is beyond the whole numbers a double holds exactly, as Windows numbers most files: the next keeper need not read that transcript again',
    j(onNtfs.found.of(NTFS_CHAT)?.read) === j(readOnNtfs) && onNtfs.aside.length === 0,
    j({ read: onNtfs.found.of(NTFS_CHAT)?.read ?? null, aside: onNtfs.aside }),
  )
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-log: ALL LAWS HOLD' : `\nprove-phone-door-log: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
