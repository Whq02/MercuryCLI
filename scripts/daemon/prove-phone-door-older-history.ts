#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Connection, ServedProfile } from '../../src/daemon/phone-door/seam.ts'
import type { ChatId } from '../../src/daemon/phone-door/wire/directory.ts'
import type { MachineFrame } from '../../src/daemon/phone-door/wire/frames.ts'
import type { DeviceId } from '../../src/daemon/phone-door/wire/pairing.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { encodeSeedTranscript } from '../lib/seedTranscript.ts'

const HINT = 'a line from a phone is sent on only when the door knows its session does not hold it (src/daemon/phone-door/chat/acts.ts say): the session’s transcript read whole and not holding it, or, where the older history is not on this computer, the transcript read from the first byte that is here to its last (chat/log.ts readThrough) and the door’s own journal of the lines it sent on (chat/lines.ts notSentBefore) vouching for it: either the journal holds the line as first sent, on the door’s own proof, no earlier than where what is here begins, or it holds no such line and is as old as its door, begun when the door’s record was first made (linesBornWith) and still that file in that place; anything else is left unanswered and nothing is sent'

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'phone-door-older-history-')))
for (const name of Object.keys(process.env)) if (name.startsWith('MERCURY_')) delete process.env[name]
process.env.HOME = scratch
process.env.MERCURY_CONFIG_DIR = scratch

const { createActs } = await import('../../src/daemon/phone-door/chat/acts.ts')
const { linesBornWith, linesOf } = await import('../../src/daemon/phone-door/chat/lines.ts')
const { readDoorRecord, underFamilyDoorLock, writeDoorRecord } = await import('../../src/daemon/phone-door/record.ts')
const { createWatches } = await import('../../src/daemon/phone-door/chat/watch.ts')
const { historyPartDir, sealedFile } = await import('../../src/sessions/transcripts/historyParts.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail.slice(0, 1500)} — ${HINT}`}`)
}
const j = (value: unknown): string => JSON.stringify(value)

const PARTED = '72c97c92-f2e1-44c8-be22-6160efd22b89'
const PLAIN = '0000000e-0000-4000-8000-000000000000'
const CHAT = `1.${PARTED}` as ChatId
const PLAIN_CHAT = `1.${PLAIN}` as ChatId
const AT = '2026-12-12T06:00:00.000Z'
const id = (n: number): string => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
const [LONG_AGO, STILL_HERE, NEW, NEVER_ARRIVED, NOT_RUNNING_THEN, UNPLACED, BEFORE_WHAT_IS_HERE, HELD_BY_ITS_DAEMON, UNDER_A_BAD_JOURNAL, TO_THE_PLAIN_CHAT, WHILE_IT_CAME_BACK, TO_A_DOOR_BEFORE, TO_A_COPY, AFTER_THE_JOURNAL_WENT, TO_MAKE_IT_AGAIN] = Array.from({ length: 15 }, (_, at) => id(at + 1)) as [string, string, string, string, string, string, string, string, string, string, string, string, string, string, string]
const SAID_BEFORE = { to: 'say', result: { accepted: false, reason: 'duplicate' } }
const ACCEPTED = { to: 'say', result: { accepted: true } }

const queue = (session: string, operation: string, line: string, content?: string): Record<string, unknown> => ({ type: 'queue-operation', operation, timestamp: AT, sessionId: session, commandUuid: line, mode: 'prompt', sentAt: AT, ...(content === undefined ? {} : { content }) })
const taken = (session: string, line: string, words: string): string => encodeSeedTranscript([queue(session, 'enqueue', line, words), queue(session, 'dequeue', line)], session)

try {
  const daemonDir = join(scratch, 'daemon')
  mkdirSync(daemonDir, { recursive: true })
  const ledger = join(daemonDir, 'concourse-dispatches.json')

  const older = taken(PARTED, LONG_AGO, 'a line said long ago')
  const olderBytes = Buffer.byteLength(older)
  const header = JSON.parse(encodeSeedTranscript([{ type: 'mercury-transcript-header', fileVersion: 1, format: 'mercury-records' }], PARTED)) as Record<string, unknown>
  const parted = join(scratch, `${PARTED}.jsonl`)
  writeFileSync(parted, `${JSON.stringify({ annotations: { historyPart: 1, before: olderBytes, carry: 0, boundary: 'the-fold' }, ...header })}\n${taken(PARTED, STILL_HERE, 'a line said since')}`)
  const plain = join(scratch, `${PLAIN}.jsonl`)
  writeFileSync(plain, taken(PLAIN, id(90), 'a line in a chat that is whole'))
  const listed = new Map([[PARTED, parted], [PLAIN, plain]])

  const sent: Array<Record<string, unknown>> = []
  const replies: Array<Record<string, unknown>> = []
  const profile: ServedProfile = {
    id: 1,
    name: 'Proof',
    home: scratch,
    daemonDir,
    own: true,
    rpc: ((request: Record<string, unknown>) => (sent.push(request), Promise.resolve(replies.shift() ?? { ok: false, code: 'ENOCONN', error: 'no reply was scripted', frameWritten: false }))) as unknown as ServedProfile['rpc'],
  }
  const place = (chat: { session: string }): { transcript: string; workspace: string } | null => {
    const transcript = listed.get(chat.session)
    return transcript === undefined ? null : { transcript, workspace: scratch }
  }
  const frames: MachineFrame[] = []
  const phone: Connection = { device: 'phone-a' as DeviceId, life: 'phone-a', tell: frame => void frames.push(frame), backlog: () => 0, refuse: () => {}, onClose: () => {} }
  const toldOf = (op: string): unknown[] => frames.flatMap(frame => (frame.kind === 'receipt' && frame.op === op ? [frame.receipt] : []))
  const sentOf = (line: string): number => sent.filter(request => request.clientMessageId === line).length
  const keepers: Array<ReturnType<typeof createWatches>> = []
  const doorMade = async (name: string, born: boolean): Promise<string> => {
    const folder = join(scratch, name)
    await underFamilyDoorLock(folder, held => writeDoorRecord(held, { agreedAt: AT, on: false }))
    if (born) linesBornWith(folder, readDoorRecord(folder)!.id)
    return folder
  }
  const keeper = (folder: string) => {
    const lines = linesOf(folder)
    const watches = createWatches({ place, chatChanged: () => {}, profile: at => (at === 1 ? profile : null), folder }, lines, 150)
    keepers.push(watches)
    return createActs({ place, profile: at => (at === 1 ? profile : null), workspaceOf: () => null, chatChanged: () => {}, phoneLine: () => ({ taken: () => {}, dropped: () => {} }), phoneStart: () => () => {} }, lines, watches, 150)
  }
  const say = async (acts: ReturnType<typeof keeper>, op: string, line: string, chat = CHAT): Promise<void> => {
    await acts.say(phone, { kind: 'say', op, chat, prompt: { type: 'prompt', id: line, content: 'words said on the phone', sent_at: AT } })
    replies.splice(0)
  }
  const took = (line: string): Record<string, unknown> => ({ ok: true, op: 'sessionDispatch', clientMessageId: line, state: 'working', stateRevision: 2 })
  const journalIn = (folder: string): string => join(folder, 'chat', 'lines.jsonl')
  const journal = (folder: string): string => (existsSync(journalIn(folder)) ? readFileSync(journalIn(folder), 'utf8') : '')
  const journalOf = (folder: string, line: string): Array<Record<string, unknown>> => journal(folder).split('\n').flatMap(row => (row.includes(line) ? [JSON.parse(row) as Record<string, unknown>] : []))
  const daemonSaid: string[] = []
  const daemonSays = console.error
  console.error = (...words: unknown[]) => void daemonSaid.push(words.join(' '))

  console.log('§1 a chat whose older history is not on this computer, behind a door whose journal began with it')
  const door = await doorMade('door', true)
  const first = keeper(door)
  replies.push(took(NEW))
  await say(first, 'a-1', NEW)
  check('a line never sent before is sent on once and the phone is told it was taken', j(toldOf('a-1')) === j([ACCEPTED]) && sentOf(NEW) === 1 && daemonSaid.length === 0, j({ told: toldOf('a-1'), sent: sentOf(NEW), daemonSaid }))
  check('the door’s journal holds the line with its chat and how far that chat’s transcript had been read, which is past what is not here', j(journalOf(door, NEW).map(row => [row.chat, typeof row.readTo === 'number' && row.readTo >= olderBytes])) === j([[CHAT, true]]), j(journalOf(door, NEW)))
  appendFileSync(parted, taken(PARTED, NEW, 'words said on the phone'))
  await say(keeper(door), 'a-2', NEW)
  await say(first, 'a-3', STILL_HERE)
  check('sent again under the next keeper it is the duplicate the transcript shows, and so is a line said since the history went: nothing is sent', j([toldOf('a-2'), toldOf('a-3')]) === j([[SAID_BEFORE], [SAID_BEFORE]]) && sentOf(NEW) === 1 && sentOf(STILL_HERE) === 0, j({ told: [toldOf('a-2'), toldOf('a-3')], sent }))

  replies.push({ ok: false, code: 'ETIMEDOUT', error: 'the daemon did not answer', frameWritten: true })
  await say(first, 'b-1', NEVER_ARRIVED)
  replies.push(took(NEVER_ARRIVED))
  await say(keeper(door), 'b-2', NEVER_ARRIVED)
  check(
    'a line whose first sending was never answered, that the transcript read since does not hold, is sent on again by the next keeper and taken: the door first sent it, on its own proof, after what is here begins',
    j([toldOf('b-1'), toldOf('b-2')]) === j([[], [ACCEPTED]]) && sentOf(NEVER_ARRIVED) === 2,
    j({ told: [toldOf('b-1'), toldOf('b-2')], sent: sentOf(NEVER_ARRIVED) }),
  )
  await say(first, 'c-1', NOT_RUNNING_THEN)
  replies.push(took(NOT_RUNNING_THEN))
  await say(first, 'c-2', NOT_RUNNING_THEN)
  check(
    'a line told as not delivered while its daemon was not running is delivered when it is sent again',
    j([toldOf('c-1'), toldOf('c-2')]) === j([[{ to: 'not_delivered', words: 'Mercury is not running for Proof on the computer, so the line was not delivered.' }], [ACCEPTED]]) && sentOf(NOT_RUNNING_THEN) === 2,
    j({ told: [toldOf('c-1'), toldOf('c-2')], sent: sentOf(NOT_RUNNING_THEN) }),
  )

  console.log('§2 what that door cannot know stays unanswered')
  appendFileSync(journalIn(door), `${j({ id: UNPLACED, device: 'phone-a' })}\n${j({ id: BEFORE_WHAT_IS_HERE, device: 'phone-a', chat: CHAT, readTo: olderBytes - 1 })}\n`)
  const unsure = keeper(door)
  const sentBeforeUnsure = sent.length
  await say(unsure, 'd-1', UNPLACED)
  await say(unsure, 'd-2', BEFORE_WHAT_IS_HERE)
  await say(unsure, 'd-3', UNPLACED)
  check(
    'a line the journal holds without the place it was first sent from, and one first sent before what is here begins, are neither sent on nor answered; the daemon says why once in its log, without the line’s words',
    j([toldOf('d-1'), toldOf('d-2'), toldOf('d-3')]) === j([[], [], []]) && sent.length === sentBeforeUnsure && daemonSaid.length === 1 && daemonSaid[0]!.includes(PARTED) && daemonSaid[0]!.includes('older history is not on this computer') && !daemonSaid[0]!.includes('words said on the phone'),
    j({ told: [toldOf('d-1'), toldOf('d-2'), toldOf('d-3')], sent: sent.slice(sentBeforeUnsure), daemonSaid }),
  )
  const journalAsItStood = journal(door)
  appendFileSync(journalIn(door), 'not a line of the journal\n')
  const underABadJournal = keeper(door)
  await say(underABadJournal, 'e-1', UNDER_A_BAD_JOURNAL)
  await say(underABadJournal, 'e-2', NEVER_ARRIVED)
  replies.push(took(TO_THE_PLAIN_CHAT))
  await say(underABadJournal, 'e-3', TO_THE_PLAIN_CHAT, PLAIN_CHAT)
  check(
    'under a journal that holds a line that does not read, neither a new line for that chat nor one the journal holds with its place is sent on, while a chat whose transcript reads whole takes its line as before',
    j([toldOf('e-1'), toldOf('e-2'), toldOf('e-3')]) === j([[], [], [ACCEPTED]]) && sentOf(UNDER_A_BAD_JOURNAL) === 0 && sentOf(NEVER_ARRIVED) === 2 && sentOf(TO_THE_PLAIN_CHAT) === 1,
    j({ told: [toldOf('e-1'), toldOf('e-2'), toldOf('e-3')], sent: [sentOf(UNDER_A_BAD_JOURNAL), sentOf(NEVER_ARRIVED), sentOf(TO_THE_PLAIN_CHAT)] }),
  )
  rmSync(journalIn(door))
  linesBornWith(door, readDoorRecord(door)!.id)
  appendFileSync(journalIn(door), journalAsItStood.split('\n').slice(1).join('\n'))

  console.log('§3 a door whose journal cannot vouch for a line it does not hold')
  const before = await doorMade('door-made-before', false)
  const sentBeforeTheDoors = sent.length
  await say(keeper(before), 'g-1', TO_A_DOOR_BEFORE)
  const copied = join(scratch, 'door-copied')
  cpSync(door, copied, { recursive: true })
  await say(keeper(copied), 'g-2', TO_A_COPY)
  check(
    'a door made before its journal, and a copy of a door’s folder in another place, leave a line they do not hold unanswered and send nothing: neither journal is as old as its door',
    j([toldOf('g-1'), toldOf('g-2')]) === j([[], []]) && sent.length === sentBeforeTheDoors,
    j({ told: [toldOf('g-1'), toldOf('g-2')], sent: sent.slice(sentBeforeTheDoors) }),
  )
  const remade = await doorMade('door-whose-journal-went', true)
  rmSync(journalIn(remade))
  replies.push(took(TO_MAKE_IT_AGAIN))
  await say(keeper(remade), 'g-3', TO_MAKE_IT_AGAIN, PLAIN_CHAT)
  const sentBeforeItWasRemade = sent.length
  await say(keeper(remade), 'g-4', AFTER_THE_JOURNAL_WENT)
  check(
    'a journal removed by hand and begun again by the next line no longer vouches for a line it does not hold',
    j([toldOf('g-3'), toldOf('g-4')]) === j([[ACCEPTED], []]) && sent.length === sentBeforeItWasRemade && journal(remade).includes(TO_MAKE_IT_AGAIN),
    j({ told: [toldOf('g-3'), toldOf('g-4')], sent: sent.slice(sentBeforeItWasRemade), journal: journal(remade) }),
  )
  writeFileSync(ledger, j({ version: 1, dispatches: { [HELD_BY_ITS_DAEMON]: { schema: 1, clientMessageId: HELD_BY_ITS_DAEMON, promptDigest: 'd', state: 'working', stateRevision: 2, acceptedAt: 1, sessionId: PARTED } } }))
  replies.push({ ...took(HELD_BY_ITS_DAEMON), replay: 'replayed' })
  await say(keeper(before), 'h-1', HELD_BY_ITS_DAEMON)
  rmSync(ledger)
  await say(keeper(before), 'h-2', HELD_BY_ITS_DAEMON)
  check(
    'a line its daemon’s record holds is sent to that daemon and answered by it, and the journal keeps no place for a sending the door did not prove: once that record no longer holds the line it is left unanswered, not sent on',
    j([toldOf('h-1'), toldOf('h-2')]) === j([[SAID_BEFORE], []]) && sentOf(HELD_BY_ITS_DAEMON) === 1 && j(journalOf(before, HELD_BY_ITS_DAEMON).map(row => Object.keys(row).sort())) === j([['device', 'id']]),
    j({ told: [toldOf('h-1'), toldOf('h-2')], sent: sentOf(HELD_BY_ITS_DAEMON), journal: journalOf(before, HELD_BY_ITS_DAEMON) }),
  )

  console.log('§4 the older history comes back while a keeper lives')
  const lived = keeper(door)
  await say(lived, 'f-0', STILL_HERE)
  mkdirSync(historyPartDir(parted), { recursive: true })
  writeFileSync(sealedFile(parted, olderBytes), older)
  writeFileSync(`${sealedFile(parted, olderBytes)}.index`, `${j([0, 0, olderBytes])}\n`)
  const sentBeforeItCameBack = sent.length
  await say(lived, 'f-1', LONG_AGO)
  await say(lived, 'f-2', WHILE_IT_CAME_BACK)
  const whileItLived = { told: [toldOf('f-1'), toldOf('f-2')], sent: sent.length - sentBeforeItCameBack }
  const afterIt = keeper(door)
  await say(afterIt, 'f-3', LONG_AGO)
  replies.push(took(WHILE_IT_CAME_BACK))
  await say(afterIt, 'f-4', WHILE_IT_CAME_BACK)
  check(
    'the keeper that read only what was here does not take the transcript as read whole once the older history is back: a line that history holds is not sent on, nor a new one; the next keeper reads it all, answers the old line as the duplicate it is and delivers the new one once',
    j(whileItLived) === j({ told: [[], []], sent: 0 }) && j([toldOf('f-3'), toldOf('f-4')]) === j([[SAID_BEFORE], [ACCEPTED]]) && sentOf(LONG_AGO) === 0 && sentOf(WHILE_IT_CAME_BACK) === 1,
    j({ whileItLived, underTheNext: [toldOf('f-3'), toldOf('f-4')], sent: [sentOf(LONG_AGO), sentOf(WHILE_IT_CAME_BACK)] }),
  )
  console.error = daemonSays
  for (const watches of keepers) watches.end()
} finally {
  removeScratch(scratch)
}

console.log(failures === 0 ? '\nprove-phone-door-older-history: ALL LAWS HOLD' : `\nprove-phone-door-older-history: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
