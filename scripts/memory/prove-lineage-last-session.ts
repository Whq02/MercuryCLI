#!/usr/bin/env bun
import '../lib/hermetic.ts'
import { composeEntryPage } from '../../src/sessions/mneme/entryPage.ts'
import { lastSessionFacts, lastSessionLines } from '../../src/sessions/mneme/lastSession.ts'
import { lastThatAsked, ledgerEntryOf, noteGivenBy, openEntry, readLedger, recordAsked, recordHandoff } from '../../src/sessions/mneme/ledger.ts'
import type { LedgerEntry } from '../../src/sessions/mneme/types.ts'

const HINT = 'the two lines are lastSessionLines and lastSessionFacts in src/sessions/mneme/lastSession.ts; which session is the last and whose note is given are lastThatAsked and noteGivenBy in src/sessions/mneme/ledger.ts; the two marks are written by recordAsked there'
let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${HINT}`}`)
}

type Made = { asked?: string | null; note?: string; workedAfter?: true; endedAt?: string | null }
const entry = (ordinal: number, made: Made = {}): LedgerEntry => ({
  ordinal,
  sessionId: `session-${ordinal}`,
  startedAt: `2026-12-0${ordinal}T09:00:00.000Z`,
  endedAt: made.endedAt === undefined ? `2026-12-0${ordinal}T10:00:00.000Z` : made.endedAt,
  ...(made.asked === undefined ? {} : { askedAt: made.asked }),
  engines: [],
  rulings: [],
  retained: [],
  corrected: [],
  files: [],
  outcome: 'quit',
  handoff: made.note === undefined ? null : { text: made.note, at: `2026-12-0${ordinal}T09:50:00.000Z`, ...(made.workedAfter === true ? { workedAfter: true } : {}) },
})
const ASKED = '2026-12-01T09:01:00.000Z'
const meta = (metaKind: string, fields: Record<string, string>): string => JSON.stringify({ payload: { kind: 'session-meta', metaKind, fields } })
const said = (text: string): string => JSON.stringify({ payload: { kind: 'input', content: [{ kind: 'text', text }] } })
const turn = (status: string, ...rows: string[]): string[] => [meta('turn-start', { turnId: 't' }), ...rows, meta('turn-end', { turnId: 't', status })]
const facts = (rows: string[], hostedTitle: string | null = null): ReturnType<typeof lastSessionFacts> => lastSessionFacts('session-1', () => rows.join('\n'), () => hostedTitle)
const stamp = (iso: string): string => `<${iso}>`
const ended = entry(5)
const CUT_BY_THE_CLOSE = said('[Request cut off during tool use: the window closed]')
const CUT_BY_THE_PHONES_DOOR = said('[Request cut off during tool use: the phone’s door closed]')
const CUT_BY_THE_UNPAIRING = said('[Request cut off: the phone was unpaired]')

console.log('§1 the two lines a new session is given of the last one')
const whole = lastSessionLines(ended, facts([meta('custom-title', { customTitle: 'Proof guard on Windows' }), meta('last-prompt', { lastPrompt: 'run the slow tier' }), ...turn('completed')], 'a title the daemon made'), stamp)
check(
  'a session that ended on a finished turn reads done, with the title a person gave it before the one the daemon made, and its last request',
  whole.join('\n') === 'The last session (5) ended <2026-12-05T10:00:00.000Z>, done.\nIt was titled "Proof guard on Windows" and its last request was "run the slow tier".',
  JSON.stringify(whole),
)
check('a session nobody named carries the title the daemon keeps for it', facts(turn('completed'), 'a title the daemon made').title === 'a title the daemon made' && facts(turn('completed')).title === null, JSON.stringify(facts(turn('completed'), 'a title the daemon made')))
const endings = {
  failed: facts(turn('failed')).ending,
  person: facts([...turn('completed'), ...turn('interrupted', said('[Request interrupted by user for tool use]'))]).ending,
  window: facts(turn('failed', CUT_BY_THE_CLOSE)).ending,
  phonesDoor: facts(turn('failed', CUT_BY_THE_PHONES_DOOR)).ending,
  unpairing: facts(turn('failed', CUT_BY_THE_UNPAIRING)).ending,
  earlierWindow: facts([...turn('failed', CUT_BY_THE_CLOSE), ...turn('interrupted', said('[Request interrupted by user]'))]).ending,
  rare: facts(turn('turn_limit')).ending,
  none: facts([meta('last-prompt', { lastPrompt: 'x' })]).ending,
}
check(
  'the ending is read from the last turn alone: failed, stopped by the person, stopped: window closed for the turn a close cut, the phone’s door or the unpairing named for the turn either cut, a rarer status by its own word, and nothing where no turn ended',
  JSON.stringify(endings) === JSON.stringify({ failed: 'failed', person: 'stopped by the person', window: 'stopped: window closed', phonesDoor: 'stopped: phone’s door closed', unpairing: 'stopped: phone unpaired', earlierWindow: 'stopped by the person', rare: 'ended on turn_limit', none: null }),
  JSON.stringify(endings),
)
const quotes = lastSessionLines(ended, { title: 'the "close" rule', request: null, ending: 'done' }, stamp)[1]
check('a title that holds a quote keeps it, escaped, and a session with no request says only its title', quotes === 'It was titled "the \\"close\\" rule".', String(quotes))
const long = lastSessionLines(ended, { title: 't'.repeat(81), request: 'r'.repeat(201), ending: null }, stamp)
check(
  'a title over 80 characters and a request over 200 are cut there and marked as clipped, and a session with no ended turn says no ending',
  long[0] === 'The last session (5) ended <2026-12-05T10:00:00.000Z>.' && long[1] === `It was titled "${'t'.repeat(80)}…" (clipped) and its last request was "${'r'.repeat(200)}…" (clipped).`,
  JSON.stringify(long),
)
const open = lastSessionLines(entry(6, { endedAt: null }), { title: null, request: null, ending: 'stopped: window closed' }, stamp)
check('a session that never closed its entry says so in place of a time, and one with neither title nor request is one line', open.length === 1 && open[0] === 'The last session (6) never closed its entry, stopped: window closed.', JSON.stringify(open))
const left = [entry(6, { endedAt: null }), ended].map(last => lastSessionLines(last, { title: null, request: 'cell five', ending: 'done' }, stamp, true)[0])
check('the session /clear or /handoff left for this one ended as this one started, whether or not its entry has closed yet', left.every(line => line === `The last session (${line.includes('(6)') ? 6 : 5}) ended as this one started, done.`), JSON.stringify(left))

console.log('§2 which session is the last one, and whose note a session that starts is given')
const given = (entries: LedgerEntry[], ordinal: number): { last: number | null; note: string | null } => {
  const last = lastThatAsked(entries, `session-${ordinal}`)
  return { last: last?.ordinal ?? null, note: noteGivenBy(last)?.text ?? null }
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const noted = entry(3, { asked: ASKED, note: 'the note of three' })
const own = entry(5, { asked: null, endedAt: null })
check('a session that starts after one that left a note is given that note', same(given([noted, own], 5), { last: 3, note: 'the note of three' }), JSON.stringify(given([noted, own], 5)))
check(
  'a session in which the model was asked nothing is looked past: the note before it is still given, and the two lines speak of the session before it',
  same(given([noted, entry(4, { asked: null }), own], 5), { last: 3, note: 'the note of three' }),
  JSON.stringify(given([noted, entry(4, { asked: null }), own], 5)),
)
check('once a later session has asked the model anything, a session that starts is not given the earlier note', same(given([noted, entry(4, { asked: ASKED }), own], 5), { last: 4, note: null }), JSON.stringify(given([noted, entry(4, { asked: ASKED }), own], 5)))
check('a note its own session went on working after is given to nobody, and that session is still the last one', same(given([entry(3, { asked: ASKED, note: 'the note of three', workedAfter: true }), own], 5), { last: 3, note: null }), JSON.stringify(given([entry(3, { asked: ASKED, note: 'the note of three', workedAfter: true }), own], 5)))
check('an entry an older Mercury wrote, with no word on whether it asked, counts as one that asked', same(given([noted, entry(4), own], 5), { last: 4, note: null }) && same(given([entry(4, { note: 'a note written at an exit' }), own], 5), { last: 4, note: 'a note written at an exit' }), JSON.stringify(given([noted, entry(4), own], 5)))
check('what a session is given does not move when later sessions come: only entries before its own are read', same(given([noted, own, entry(6, { asked: ASKED, note: 'the note of six' }), entry(7, { asked: ASKED })], 5), { last: 3, note: 'the note of three' }), JSON.stringify(given([noted, own, entry(6, { asked: ASKED, note: 'the note of six' })], 5)))

console.log('§3 the two marks in the ledger')
const PROJECT = 'proof-of-the-two-marks'
const SESSION = 'session-of-the-two-marks'
const now = (): LedgerEntry | null => ledgerEntryOf(PROJECT, SESSION)
openEntry(PROJECT, { sessionId: SESSION, model: 'a-model' })
check('an entry is opened with askedAt null: nothing has been asked of the model yet', readLedger(PROJECT).length === 1 && now()?.askedAt === null, JSON.stringify(now()))
recordAsked(PROJECT, SESSION)
const firstAsk = now()?.askedAt
recordAsked(PROJECT, SESSION)
check('the first request writes the time once, and a second request changes nothing', typeof firstAsk === 'string' && now()?.askedAt === firstAsk, JSON.stringify(now()))
recordHandoff(PROJECT, SESSION, 'the note of this session')
check('a note just written carries no mark', now()?.handoff?.text === 'the note of this session' && now()?.handoff?.workedAfter === undefined, JSON.stringify(now()?.handoff))
recordAsked(PROJECT, SESSION)
check('the first request after the note marks it as worked after, and keeps its words', now()?.handoff?.workedAfter === true && now()?.handoff?.text === 'the note of this session', JSON.stringify(now()?.handoff))
recordHandoff(PROJECT, SESSION, 'a second note')
check('a note written after that is a new note with no mark', now()?.handoff?.text === 'a second note' && now()?.handoff?.workedAfter === undefined, JSON.stringify(now()?.handoff))

console.log('§4 the page of a session that /clear or /handoff gave birth to')
const BORN = 'session-born-of-the-two-marks'
openEntry(PROJECT, { sessionId: BORN, model: 'a-model' })
const pageOf = (leftForThisOne: string | null): string => composeEntryPage(PROJECT, BORN, { leftForThisOne, lastSession: () => ({ title: null, request: 'cell five', ending: 'done' }) }) ?? ''
const born = pageOf(SESSION)
const beside = pageOf(null)
check('the session left for it is told of as ended as this one started, and its open entry is not counted as one that never closed', born.includes('The last session (1) ended as this one started, done.') && !born.includes('without closing') && born.includes('a second note'), born)
check('a session that started beside an open one, with no /clear between them, is told that one never closed its entry', beside.includes('The last session (1) never closed its entry, done.') && beside.includes('(1 of them ended without closing its entry)'), beside)

console.log(failures === 0 ? 'prove-lineage-last-session: ALL HOLD' : `prove-lineage-last-session: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
