#!/usr/bin/env bun
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { HANDOFF_ASK_MARK, handoffTurn, isHandoffRequest, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { firstOutputTs, firstPtyVisibility, grabScreens, requireDist, runArtifactArena, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('exit-note-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()

const REPLY = 'Settled and quiet.'
const NOTE = 'The project is a throwaway for the exit proof; nothing is decided and nothing is still to do.'
const ENTRY = 'One question answered, kept short; nothing to get wrong this time.'
const WRITING = 'writing the handoff for the next session'
const COLS = 120
const ROWS = 40

const arg = (key: string): string | undefined => (process.argv.includes(key) ? process.argv[process.argv.indexOf(key) + 1] : undefined)
const frameDir = arg('--frames')
if (frameDir) mkdirSync(frameDir, { recursive: true })

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)
const HINT_EXIT = 'what to change: the /exit note path, leaveNoteBeforeExit in src/sessions/mneme/exitHandoff.ts and askForHandoff in src/sessions/mneme/handoffAsk.ts'
const HINT_NOTICE = 'what to change: HANDOFF_EXIT_NOTICE and its painting while the note is written, src/sessions/mneme/exitHandoff.ts'
const HINT_BEHIND = 'what to change: the window waits HANDOFF_WAIT_AT_THE_SCREEN_MS in src/commands/exit/ExitHandoff.tsx and then leaves the note to the daemon (leaveNoteToDaemon in src/daemon/control/ownedDaemon.ts); a session that is writing its note is drained, not parked, by parkConcourseSession in src/daemon/concourse-workers/park.ts'
const HINT_TAKEN_BACK = 'what to change: session/leave in src/daemon/runner/runnerArms.ts closes the ledger row (closeLineageSession) only when no turn is in flight; the next exit closes it'
const HINT_JOURNAL = 'what to change: the journal line of the close ask, src/sessions/mneme/handoffAsk.ts (askForHandoff) and the memory.journal setting'

type LedgerRow = { sessionId: string; endedAt: string | null; outcome: string | null; handoff: { text: string; at: string } | null }

const walk = (dir: string): string[] => {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}
const ledgerRows = (configDir: string): LedgerRow[] => {
  const files = walk(join(configDir, 'projects')).filter(p => p.endsWith(`${'lineage'}/ledger.jsonl`))
  const rows: LedgerRow[] = []
  for (const file of files) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line) as LedgerRow)
      } catch {
        continue
      }
    }
  }
  return rows
}
const lastRowOf = (rows: LedgerRow[]): LedgerRow | null => {
  const last = new Map<string, LedgerRow>()
  for (const row of rows) last.set(row.sessionId, row)
  const all = [...last.values()]
  return all.length === 0 ? null : all[all.length - 1]!
}
const journalFiles = (configDir: string): string[] => walk(join(configDir, 'projects')).filter(p => p.endsWith(`${'journal'}/journal.md`))

const squash = (s: string): string => s.replace(/\s+/g, '')
const painted = (run: ArenaRun, words: string): { ts: number; text: string } | undefined => firstPtyVisibility(run.ptyReads, squash(words), 0)

const steady = (row: string): string => row.replace(/flux-arena-cwd-[A-Za-z0-9]+/g, 'the-project').replace(/\b\d\d:\d\d:\d\d\b/g, 'hh:mm:ss').replace(/\s+$/, '')
const saveFrame = (name: string, rows: string[]): void => {
  if (frameDir) writeFileSync(join(frameDir, `${name}.txt`), rows.map(steady).join('\n') + '\n')
}

async function leg(tag: string, opts: { journal: boolean; turn: boolean }): Promise<void> {
  const turns: ScriptedTurn[] = [
    { kind: 'text', text: REPLY, whenBody: 'say something settled' },
    ...(opts.journal
      ? [
          { kind: 'tool_use', name: 'Journal', input: { entry: ENTRY }, whenBody: HANDOFF_ASK_MARK } as ScriptedTurn,
          { kind: 'text', text: NOTE, whenBody: 'journal entry staged' } as ScriptedTurn,
        ]
      : [handoffTurn(NOTE)]),
  ]
  const sends = opts.turn
    ? ['after:Type a prompt:1200:say something settled', 'after:Type a prompt:2200:\\r', `after:${REPLY}:1500:/exit`, `after:${REPLY}:2600:\\r`]
    : ['after:Type a prompt:1200:/exit', 'after:Type a prompt:2200:\\r']
  let configDir = ''
  const run = await runArtifactArena({
    turns,
    sends,
    seconds: 75,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    seedHome: dir => {
      configDir = dir
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ memory: { journal: opts.journal } }, null, 2) + '\n')
    },
  })
  try {
    const report = run.outcome.report
    const asks = run.fixture.messageRequests().filter(isHandoffRequest)
    const answers = run.fixture.messageRequests().filter(r => JSON.stringify(r.body).includes('say something settled'))
    const rows = ledgerRows(configDir)
    const last = lastRowOf(rows)
    const lastRead = run.ptyReads[run.ptyReads.length - 1]
    const writing = painted(run, WRITING)
    check(`${tag}: the cockpit handed the terminal back (/exit ended the pty before the deadline)`, report !== null && report.ended === 'eof', `${HINT_EXIT}; the pty did not end at eof, so /exit hung or crashed · ${run.outcome.reason ?? JSON.stringify(report)}`)
    if (!opts.turn) {
      check(`${tag}: no turn ran, so no note was asked for (the .32 law)`, asks.length === 0 && answers.length === 0, `${HINT_EXIT}; exitNoteDue must be false when no turn ran · ${asks.length} asks · ${answers.length} answers`)
      check(`${tag}: nothing was written for the next session`, last === null || last.handoff === null, `${HINT_EXIT}; no handoff may be stored when no turn ran · ${JSON.stringify(last)}`)
      return
    }
    check(`${tag}: the one turn ran and was answered`, answers.length >= 1 && painted(run, REPLY) !== undefined, `the scripted turn was not answered or not painted, so the later checks mean nothing; read the pty frames · ${answers.length} answer requests`)
    check(`${tag}: the screen said it was writing the handoff while the cockpit waited`, writing !== undefined, `${HINT_NOTICE} · no pty read carried "${WRITING}"`)
    if (writing !== undefined) {
      const at = Math.max(0, writing.ts - firstOutputTs(run))
      const [frame] = grabScreens(run, COLS, ROWS, [at])
      const text = frame ? frame.rows.join('\n') : ''
      check(`${tag}: the frame carries the handoff line whole, with its skip hint`, text.includes(`${WRITING}… (ctrl-c skips)`), `${HINT_NOTICE} · ${text.split('\n').filter(l => l.trim()).slice(-8).join(' | ')}`)
      if (frame) saveFrame(`exit-note-writing-${opts.journal ? 'journal-' : ''}${COLS}x${ROWS}`, frame.rows)
    }
    check(`${tag}: the close ask reached the model once, after the answer`, asks.length === (opts.journal ? 2 : 1) && run.fixture.messageRequests().indexOf(asks[0]!) > run.fixture.messageRequests().indexOf(answers[0]!), `${HINT_EXIT} · ${asks.length} handoff requests of ${run.fixture.messageRequests().length}`)
    check(`${tag}: the ledger row is closed with its end and its outcome`, last !== null && last.endedAt !== null && last.outcome !== null, `the exit must close the ledger row before the terminal returns, see ${HINT_EXIT} · ${JSON.stringify(last)}`)
    check(`${tag}: the note is in the ledger exactly as the model wrote it`, last?.handoff?.text === NOTE, `${HINT_EXIT}; the stored note must be the model reply unchanged · ${JSON.stringify(last?.handoff ?? null)}`)
    check(`${tag}: the close was written by the exit itself, not by the signal that ends the runner (the road a Windows taskkill never walks)`, last?.outcome === 'quit', `the /exit road must write outcome quit itself, see ${HINT_EXIT} · outcome ${JSON.stringify(last?.outcome)}`)
    check(`${tag}: the note landed before the terminal came back`, last?.handoff !== null && last?.handoff !== undefined && lastRead !== undefined && Date.parse(last.handoff.at) <= lastRead.ts, `${HINT_EXIT}; store the note before the exit lets the terminal go · note at ${last?.handoff?.at} · last output ${lastRead ? new Date(lastRead.ts).toISOString() : '-'}`)
    const journals = journalFiles(configDir)
    if (opts.journal) {
      const body = journals[0] ? readFileSync(journals[0], 'utf8') : ''
      check(`${tag}: the journal entry the model staged in the close ask is in the home`, journals.length === 1 && body.includes(ENTRY), `${HINT_JOURNAL} · ${journals.length === 0 ? 'no journal.md under the home' : body.slice(0, 300)}`)
      check(`${tag}: the note went to the ledger and the entry to the journal, each alone`, !body.includes(NOTE) && rows.every(row => row.handoff?.text !== ENTRY), `${HINT_JOURNAL}; the note belongs only in the ledger and the entry only in the journal`)
    } else {
      check(`${tag}: the journal is off, so no journal file exists`, journals.length === 0, `${HINT_JOURNAL}; nothing may write a journal when memory.journal is false · ${journals.join(', ')}`)
    }
  } finally {
    run.cleanup()
  }
}

async function slowNote(): Promise<void> {
  const NOTE_AFTER_MS = 8_000
  let configDir = ''
  let atExit: LedgerRow | null = null
  let daemonPid = 0
  let daemonGoneAfterMs = -1
  const run = await runArtifactArena({
    turns: [
      { kind: 'text', text: REPLY, whenBody: 'say something settled' },
      { kind: 'paced', deltas: [NOTE], gapMs: 10, startDelayMs: NOTE_AFTER_MS, whenBody: HANDOFF_ASK_MARK },
    ],
    sends: ['after:Type a prompt:1200:say something settled', 'after:Type a prompt:2200:\\r', `after:${REPLY}:1500:/exit`, `after:${REPLY}:2600:\\r`],
    seconds: 75,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    seedHome: dir => {
      configDir = dir
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ memory: { journal: false } }, null, 2) + '\n')
    },
    afterWindow: async dir => {
      atExit = lastRowOf(ledgerRows(dir))
      const gone = Date.now()
      try {
        daemonPid = (JSON.parse(readFileSync(join(dir, '..', 'daemon', 'daemon.json'), 'utf8')) as { pid: number }).pid
      } catch {
        daemonPid = 0
      }
      const running = (): boolean => {
        try {
          process.kill(daemonPid, 0)
          return true
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'EPERM'
        }
      }
      const closed = (): boolean => {
        const row = lastRowOf(ledgerRows(dir))
        return row !== null && row.endedAt !== null
      }
      for (const until = gone + 40_000; Date.now() < until && daemonPid > 0 && (!closed() || running()); ) await Bun.sleep(250)
      if (daemonPid > 0 && !running()) daemonGoneAfterMs = Date.now() - gone
    },
  })
  try {
    const left = atExit as LedgerRow | null
    const last = lastRowOf(ledgerRows(configDir))
    const asks = run.fixture.messageRequests().filter(isHandoffRequest)
    const enter = run.sendLog.at(-1)
    const lastRead = run.ptyReads[run.ptyReads.length - 1]
    const heldMs = enter !== undefined && lastRead !== undefined ? lastRead.ts - enter.sent : -1
    check('slow-note: the window handed the terminal back (/exit ended the pty before the deadline)', run.outcome.report !== null && run.outcome.report.ended === 'eof', `${HINT_EXIT} · ${run.outcome.reason ?? JSON.stringify(run.outcome.report)}`)
    check(`slow-note: the terminal was back long before the model had written the note (${NOTE_AFTER_MS} ms)`, heldMs >= 0 && heldMs < NOTE_AFTER_MS - 3000, `${HINT_BEHIND} · the window stayed ${heldMs} ms after /exit`)
    check('slow-note: the farewell says the note is still being written', painted(run, 'Session saved, and its note for the next session is being written.') !== undefined, `${HINT_BEHIND} · ${run.ptyReads.slice(-3).map(read => read.text).join('').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-300)}`)
    check('slow-note: when the window left, the note was not in the ledger yet', left !== null && left.handoff === null && left.endedAt === null, `the note was already stored, so this leg did not leave ahead of it · ${JSON.stringify(left)}`)
    check('slow-note: the close ask reached the model once', asks.length === 1, `${HINT_EXIT} · ${asks.length} handoff requests`)
    check('slow-note: the note is in the ledger afterwards exactly as the model wrote it', last?.handoff?.text === NOTE, `${HINT_BEHIND} · ${JSON.stringify(last?.handoff ?? null)}`)
    check('slow-note: the ledger row is closed by the exit itself', last !== null && last.endedAt !== null && last.outcome === 'quit', `${HINT_BEHIND} · ${JSON.stringify(last)}`)
    check('slow-note: the daemon that was still running when the window left stopped by itself once the note was stored', daemonGoneAfterMs >= 0, `${HINT_BEHIND} · ${daemonPid > 0 ? `its process ${daemonPid} was still running 40 s after the window left` : 'no daemon was recorded as running when the window left'}`)
  } finally {
    run.cleanup()
  }
}

async function takenBack(): Promise<void> {
  const NOTE_AFTER_MS = 16_000
  const AGAIN = 'Second answer here.'
  let configDir = ''
  let project = ''
  let atExit: LedgerRow | null = null
  let second: ArenaRun | null = null
  const first = await runArtifactArena({
    turns: [
      { kind: 'text', text: REPLY, whenBody: 'say something settled' },
      { kind: 'paced', deltas: [NOTE], gapMs: 10, startDelayMs: NOTE_AFTER_MS, whenBody: HANDOFF_ASK_MARK },
      { kind: 'paced', deltas: [AGAIN], gapMs: 10, startDelayMs: 12_000, whenBody: 'again please' },
    ],
    sends: ['after:Type a prompt:1200:say something settled', 'after:Type a prompt:2200:\\r', `after:${REPLY}:1500:/exit`, `after:${REPLY}:2600:\\r`],
    seconds: 75,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    seedHome: (dir, cwd) => {
      configDir = dir
      project = cwd
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ memory: { journal: false } }, null, 2) + '\n')
    },
    afterWindow: async dir => {
      atExit = lastRowOf(ledgerRows(dir))
      second = await runArtifactArena({
        turns: [],
        sends: [afterBootFace(900, '\\x1b[B'), 'after:❯ Continue Last Session:600:\\r', 'after:Type a prompt:1200:again please', 'after:again please:500:\\r', `after:${AGAIN}:1500:/exit`, `after:${AGAIN}:2600:\\r`],
        seconds: 75,
        cols: COLS,
        rows: ROWS,
        keep: true,
        anchor: null,
        world: { home: dirname(dir), cwd: project },
        passBootFace: false,
        ...(distPath === undefined ? {} : { distPath }),
      })
    },
  })
  try {
    const left = atExit as LedgerRow | null
    const two = second as ArenaRun | null
    const rows = ledgerRows(configDir)
    const last = lastRowOf(rows)
    const enters = two?.sendLog.filter(send => Buffer.from(send.b64, 'base64').toString('latin1') === '\r') ?? []
    const sent = enters[1]
    const exited = enters[2]
    const answered = two === null ? undefined : painted(two, AGAIN)
    const noteAt = last?.handoff === null || last?.handoff === undefined ? NaN : Date.parse(last.handoff.at)
    check('taken-back: when the first window left, the note was not in the ledger yet', left !== null && left.handoff === null && left.endedAt === null, `the note was already stored, so this leg did not leave ahead of it · ${JSON.stringify(left)}`)
    check('taken-back: a second window continued the session and its turn began while the note was still being written', two !== null && painted(two, REPLY) !== undefined && sent !== undefined && sent.sent < noteAt, `the turn did not begin ahead of the note, so this leg shows nothing · prompt sent ${sent === undefined ? '-' : new Date(sent.sent).toISOString()} · note at ${last?.handoff?.at ?? '-'} · ${two?.outcome.reason ?? ''}`)
    check('taken-back: the note was stored while that turn was running, exactly as the model wrote it, and the turn was answered', last?.handoff?.text === NOTE && answered !== undefined && noteAt < answered.ts, `${HINT_BEHIND} · note ${JSON.stringify(last?.handoff ?? null)} · answer painted ${answered === undefined ? 'never' : new Date(answered.ts).toISOString()}`)
    check('taken-back: the ledger row is closed by the second exit, after the turn the session was taken back for', last !== null && last.endedAt !== null && last.outcome === 'quit' && answered !== undefined && exited !== undefined && Date.parse(last.endedAt) >= answered.ts && Date.parse(last.endedAt) >= exited.sent, `${HINT_TAKEN_BACK} · the row ended ${last?.endedAt ?? 'never'} (${last?.outcome ?? 'no outcome'}) · the turn's answer was painted ${answered === undefined ? 'never' : new Date(answered.ts).toISOString()} · the second /exit was entered ${exited === undefined ? 'never' : new Date(exited.sent).toISOString()}`)
    check('taken-back: it is one session throughout, and the second window handed the terminal back', new Set(rows.map(row => row.sessionId)).size === 1 && two !== null && two.outcome.report !== null && two.outcome.report.ended === 'eof', `${HINT_TAKEN_BACK} · sessions ${[...new Set(rows.map(row => row.sessionId))].join(', ')} · ${two?.outcome.reason ?? JSON.stringify(two?.outcome.report ?? null)}`)
  } finally {
    ;(second as ArenaRun | null)?.cleanup()
    first.cleanup()
  }
}

section('§1 one turn, journal off: /exit shows the handoff line, asks once, stores the note, closes the ledger, then hands the terminal back')
await leg('note', { journal: false, turn: true })

section('§2 one turn, memory.journal on: the close ask carries the journal line; the entry is written at the close')
await leg('journal', { journal: true, turn: true })

section('§3 no turn: /exit asks nothing and leaves as before')
await leg('no-turn', { journal: false, turn: false })

section('§4 a note the model takes eight seconds to write: the window leaves after two, the note is stored behind it and the daemon stops by itself')
await slowNote()

section('§5 a second window continues the session while the note is being written: the ledger row is closed by the second exit, after the turn it ran')
await takenBack()

console.log(`\nprove-exit-note-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
