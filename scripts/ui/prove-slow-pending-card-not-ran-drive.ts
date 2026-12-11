#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { firstPtyVisibility, grabScreens, requireDist, runArtifactArena, sendStamp } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('pending-card-not-ran-drive')
requireDist()

const CAPTURE_DIR = process.env.MERCURY_PENDING_CARD_CAPTURE_DIR ?? null
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true })

type Say = { check: (label: string, cond: boolean, detail?: string) => void; section: (title: string) => void }
let failures = 0
async function told(leg: (say: Say) => Promise<void>): Promise<string> {
  const lines: string[] = []
  await leg({
    check: (label, cond, detail = '') => {
      if (!cond) failures++
      lines.push(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 500)}` : ''}`)
    },
    section: title => lines.push('\n' + '─'.repeat(76) + '\n' + title),
  })
  return lines.join('\n')
}
const flat = (rows: string[]): string => rows.map(r => r.replace(/\s+$/, '')).join('\n')
function dump(label: string, rows: string[] | undefined): void {
  if (!CAPTURE_DIR || rows === undefined) return
  writeFileSync(join(CAPTURE_DIR, `${label}.txt`), flat(rows) + '\n')
}

const NEEDLE = 'Do you want to proceed'
const CTRL_F = '\\x06'
const ESC = '\\x1b'
const MARKER = 'card-a.txt'
const RAN = /Ran 1 bash command/
const RUNNING = /Running 1 bash command/
const WAITS = 'waiting for your answer'
const BLOCKED = /Blocked 1 bash command/
const DECLINED = 'The operator declined this tool call'
const HOLD_CAUSE = "a key meant for the chat must not answer a card as it arrives: every card drops the keys that answer it until a short time after its first paint: useKeysHeldPastFirstPaint in src/permissions/cards/cardArrival.ts"

const transcriptRow = (rows: string[]): string => rows.find(r => /bash command/i.test(r))?.trim() ?? '(no bash-command row on the frame)'
const callRows = (rows: string[], words: string[]): string => rows.filter(r => words.some(w => r.includes(w))).map(r => r.trim().slice(0, 140)).join(' | ') || '(no such row)'
const fileSays = (dir: string, name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim() : '(no file)')

const CAUSE = 'a call that has not begun must be drawn as waiting, with what it waits for, and its clock must count from its own start: WaitingCallLine in src/screen/messages/AssistantToolUseMessage.tsx, fed by the tool_start rows the runner writes and the daemon publishes as each call begins'
const BOTH = 'Running both calls.'
const CLOSING = 'Both calls have run.'
const COLS = 120
const ROWS = 50

type Call = { name: string; input: Record<string, unknown> }

const OLDER_CAUSE = 'a daemon from before tool_start rows writes its progress file with no `started`, and the screen must then read every call without a result as begun, as it did before: progressStarts in src/engine/connector/seatProjections.ts, read by LivePart in src/engine/connector/daemon/live.ts and by startedCallsOf in src/screen/concourse/workerTranscriptFold.ts'

async function cardLeg({ check, section }: Say): Promise<void> {
  section('§1 a Bash card waits for the operator — the folded row never says "Ran" for a command that has not run')
  const run = await runArtifactArena({
    cols: 120,
    rows: 50,
    turns: () => [
      { kind: 'tool_use', preText: 'Touching the file.\n', name: 'Bash', input: { command: `touch ${MARKER}`, description: 'Create an empty marker file' } },
      { kind: 'text', text: 'Done.' },
    ],
    sends: [
      'after:Type a prompt:300:hello',
      'after:hello:400:\\r',
      `after:${NEEDLE}:1500:${CTRL_F}`,
      `after:${NEEDLE}:4500:${ESC}`,
      { awaitText: NEEDLE, settleMs: 0, text: '' },
      { awaitText: NEEDLE, settleMs: 0, afterPrevMs: 100, text: '\r' },
      ...['n', '\x1b', 'y'].map(text => ({ awaitText: NEEDLE, settleMs: 0, afterPrevMs: 20, text })),
      { awaitText: ['Blocked 1 bash command', DECLINED, 'Done.', 'ready'], awaitAbsent: NEEDLE, text: '' },
    ],
    anchor: { needle: NEEDLE, atMs: 8000 },
    seconds: 22,
    endOnWalk: true,
    keep: true,
  })
  try {
    const chord = run.sendLog.find(s => s.step === undefined && Buffer.from(s.b64, 'base64').toString('latin1') === '\x06')
    const esc = run.sendLog.find(s => s.step === undefined && Buffer.from(s.b64, 'base64').toString('latin1') === '\x1b')
    check('the card painted its question and both witnessed sends were delivered', chord !== undefined && esc !== undefined, run.driverOut.slice(-300))
    if (chord !== undefined && esc !== undefined) {
      const [open] = grabScreens(run, 120, 50, [sendStamp(run, chord) + 600])
      const openRows = open!.rows
      dump('card-open', openRows)
      const openText = flat(openRows)
      const painted = firstPtyVisibility(run.ptyReads, NEEDLE.replace(/\s+/g, ''), 0)
      const held = run.sendLog.filter(s => s.step !== undefined).slice(0, 5)
      const afterPaint = (index: number): string => (painted === undefined || held[index] === undefined ? '?' : String(Math.round(held[index]!.sent - painted.ts)))
      check(`Enter, n, Esc and y pressed ${afterPaint(1)}–${afterPaint(4)} ms after the paint answer nothing: the card still waits at the ctrl+f`, held.length === 5 && openText.includes(NEEDLE), `${HOLD_CAUSE}. Keys sent: ${held.length}; the card ${openText.includes(NEEDLE) ? 'waited' : 'was gone'}`)
      check('the card is on the frame while the call waits', openText.includes(NEEDLE) && openText.includes(`touch ${MARKER}`), 'the permission card for the Bash call did not paint; check the Bash permission prompt in src/components and the arena fixture. row: ' + transcriptRow(openRows))
      check('the row above the waiting card does NOT say "Ran 1 bash command"', !RAN.test(openText), 'a waiting call is counted as ran; fix bashRan and the past/running choice in src/screen/messages/CollapsedReadSearchContent.tsx. row: ' + transcriptRow(openRows))
      check('the call reads as waiting for the answer, never as running', openText.includes(WAITS) && !RUNNING.test(openText), 'a call whose card is open should read "waiting for your answer" under its row and never Running 1 bash command; see the waiting words in src/screen/messages/AssistantToolUseMessage.tsx. row: ' + transcriptRow(openRows))
      check('the card names the folder the command runs in', /\bin \S*flux-arena-cwd/.test(openText), openRows.filter(r => r.includes(' in ')).join(' | ').slice(0, 200))

      const [after] = grabScreens(run, 120, 50, [-1])
      const afterRows = after!.rows
      dump('after-decline', afterRows)
      const afterText = flat(afterRows)
      check('the card is gone after esc', !afterText.includes(NEEDLE), 'the permission card is still on the frame after esc; the esc send may not have reached the card, check the capture with MERCURY_PENDING_CARD_CAPTURE_DIR')
      check('the declined call is counted as blocked, never as ran', BLOCKED.test(afterText) && !RAN.test(afterText), 'a declined Bash call must fold as Blocked, never Ran; see bashDenied, bashRan and bashBlocked in src/screen/messages/CollapsedReadSearchContent.tsx. row: ' + transcriptRow(afterRows))
      check('the decline line rides under the row', afterText.includes(DECLINED), 'the decline text should render under the folded row; its wording lives in src/engine/message-shapes/rejectionText.ts. rows: ' + afterRows.filter(r => r.includes('└')).join(' | ').slice(0, 200))
      check('the turn settled (the fixture\'s closing text landed)', afterText.includes('Done.'), 'the turn did not settle after the decline, so the fixture closing text never landed; check the capture with MERCURY_PENDING_CARD_CAPTURE_DIR. row: ' + transcriptRow(afterRows))
    }
    check('the canary holds — the marker file was never created, so nothing ran', !existsSync(join(run.paths.cwd, MARKER)), 'the Bash command ran although the operator declined it; the permission gate let it through, check the Bash permission path in src')
  } finally {
    run.cleanup()
  }
}

async function olderDaemonLeg({ check, section }: Say): Promise<void> {
  section('§ A daemon from before this change writes its progress file with no `started`: a call without a result reads as begun, with its clock and its progress line, in the live view and in the concourse mirror')
  const dir = mkdtempSync(join(tmpdir(), 'older-daemon-'))
  const previous = process.env.MERCURY_DAEMON_DIR
  process.env.MERCURY_DAEMON_DIR = dir
  try {
    const { LivePart } = await import('../../src/engine/connector/daemon/live.ts')
    const { readSessionProgress } = await import('../../src/engine/connector/seatProjections.ts')
    const { getEphemeralProgressFrame } = await import('../../src/screen/app-state/ephemeralProgressStore.ts')
    const { createAssistantMessage } = await import('../../src/engine/message-shapes/factories.ts')
    const mirror = await import('../../src/screen/concourse/workerTranscriptFold.ts')
    const session = 'older-daemon-session'
    const call = 'toolu_older_daemon_call'
    const issued = Date.parse('2026-12-11T12:00:00Z')
    const line = 'a progress line the older daemon wrote'
    mkdirSync(join(dir, 'session-progress'), { recursive: true })
    const write = (started?: Record<string, number>): void => {
      const tools = { [call]: { toolUseID: call, dataType: 'bash_progress', seq: 1, latestLine: line, elapsedTimeSeconds: 3 } }
      writeFileSync(join(dir, 'session-progress', `${session}.json`), JSON.stringify({ schema: 1, sessionId: session, atMs: Date.now(), tools, ...(started === undefined ? {} : { started }) }))
    }
    const viewOf = (): InstanceType<typeof LivePart> => new LivePart({
      sessionId: () => session,
      attached: () => false,
      factsBusy: () => true,
      work: () => [],
      factsTurnStartedAt: () => undefined,
      factsTurnOpenedAt: () => undefined,
      streamIdleTimeoutMs: () => undefined,
      model: () => 'claude-fable-5-1',
      deliveredSendAtMs: () => null,
      redressQueuedSends: () => {},
      transcriptLive: () => ({ inFlight: true, phase: 'tool', agentsWaiting: 0, unresolvedToolUseIDs: new Set([call]), turnStartedAtMs: issued }),
      issuedAtMs: () => new Map([[call, issued]]),
      tailHeld: () => false,
      clearTail: () => {},
      tailInterrupted: () => {},
      tailInterruptUndone: () => {},
      foldStillRuns: () => false,
      setLiveFold: () => {},
      dropRunningFoldAtIdle: () => {},
      stepTurnCompletion: () => false,
      syncFeedCadence: () => {},
      probeCarrier: () => {},
    })
    const ask = createAssistantMessage({ content: [{ type: 'tool_use', id: call, name: 'Bash', input: { command: 'sleep 30' } }] })
    const mirrorStarts = (): ReadonlySet<string> | null => (typeof mirror.startedCallsOf === 'function' ? mirror.startedCallsOf(session) : new Set(Object.keys(readSessionProgress(session)?.started ?? {})))

    write()
    const older = viewOf()
    older.readProgress()
    older.recomputeLive()
    const seen = older.live()
    check('older daemon: the call without a result reads as running, as before', seen.inProgressToolUseIDs.has(call), `${OLDER_CAUSE}. The live view counted ${JSON.stringify([...seen.inProgressToolUseIDs])} as running`)
    check('older daemon: its clock counts from the message that asked for it, as before', seen.toolStartedAtMs.get(call) === issued, `${OLDER_CAUSE}. The live view's start for it: ${seen.toolStartedAtMs.get(call) ?? 'none'}`)
    check("older daemon: the call's progress line is read, as before", JSON.stringify(getEphemeralProgressFrame(call) ?? null).includes(line), `${OLDER_CAUSE}. The progress frame: ${JSON.stringify(getEphemeralProgressFrame(call) ?? null).slice(0, 200)}`)
    check('older daemon: the concourse mirror counts the call as begun, as before', mirror.deriveTranscriptRows([ask], [], mirrorStarts()).inProgress.has(call), `${OLDER_CAUSE}. The mirror read ${JSON.stringify(mirrorStarts())} as the calls that began`)

    write({})
    const newer = viewOf()
    newer.readProgress()
    newer.recomputeLive()
    check(
      'a daemon of this build that has begun nothing: the same call reads as not begun, in the live view and in the mirror',
      !newer.live().inProgressToolUseIDs.has(call) && !mirror.deriveTranscriptRows([ask], [], mirrorStarts()).inProgress.has(call),
      `the live view counted ${JSON.stringify([...newer.live().inProgressToolUseIDs])}; the mirror read ${JSON.stringify(mirrorStarts())}`,
    )
  } finally {
    if (previous === undefined) delete process.env.MERCURY_DAEMON_DIR
    else process.env.MERCURY_DAEMON_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
}

function arena(calls: Call[], samples: Array<{ ms: number }>, seconds: number): ReturnType<typeof runArtifactArena> {
  return runArtifactArena({
    cols: COLS,
    rows: ROWS,
    seedCwd: { 'README.md': '# scratch\n' },
    seedHome: configDir => {
      writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ guardrails: { allow: ['Bash'] } }))
    },
    turns: [
      { kind: 'tool_use', preText: 'Loading the sleep tool.\n', name: 'ToolSearch', input: { query: 'select:Sleep' } },
      { kind: 'stream', blocks: [{ type: 'text', deltas: [`${BOTH}\n`] }], gapMs: 5, tools: calls },
      { kind: 'text', text: CLOSING },
    ],
    sends: [
      { awaitText: 'Type a prompt', text: 'go' },
      { awaitText: '❯ go', text: '\r' },
      ...samples.map(sample => ({ awaitText: BOTH, afterPrevMs: sample.ms, settleMs: 0, text: '' })),
      { awaitText: [CLOSING, 'ready'], settleMs: 1500, text: '' },
    ],
    anchor: null,
    seconds,
    endOnWalk: true,
    keep: true,
  })
}

async function waitsLeg({ check, section }: Say): Promise<void> {
  section(`§ ${COLS}x${ROWS}: Sleep 10s and a Bash call in one message; the Bash call waits behind the Sleep and must read as waiting, not running`)
  const run = await arena(
    [{ name: 'Sleep', input: { seconds: 10 } }, { name: 'Bash', input: { command: 'echo two-done > two.txt', description: 'Write two.txt' } }],
    [{ ms: 5000 }],
    40,
  )
  try {
    check('waits: the drive delivered every send (the calls ran, the turn settled)', run.sendLog.length === 4, `${run.sendLog.length} sends · ${run.driverOut.slice(-300)}`)
    const waiting = run.sendLog[2]?.screen
    dump('waits-5s', waiting)
    if (waiting !== undefined) {
      check('waits: five seconds in, the Bash row reads "waiting for Sleep to finish"', flat(waiting).includes('waiting for Sleep to finish'), `${CAUSE}. rows: ${callRows(waiting, ['echo two-done', 'waiting', 'Running'])}`)
      check(
        'waits: five seconds in, nothing draws the Bash call as running, and nothing offers to background it',
        !flat(waiting).includes('Running 1 bash command') && !flat(waiting).includes('Running echo two-done') && !flat(waiting).includes('background the command'),
        `${CAUSE}. rows: ${callRows(waiting, ['Running', 'background'])}`,
      )
    }
    const [final] = grabScreens(run, COLS, ROWS, [-1])
    dump('waits-final', final!.rows)
    check('waits: the turn ended, and the Bash call ran after the Sleep (two.txt says two-done)', flat(final!.rows).includes(CLOSING) && fileSays(run.paths.cwd, 'two.txt') === 'two-done', `two.txt: ${fileSays(run.paths.cwd, 'two.txt')}`)
  } finally {
    run.cleanup()
  }
}

async function clockLeg({ check, section }: Say): Promise<void> {
  section(`§ ${COLS}x${ROWS}: a twelve-second Bash call and Sleep 16s in one message; the Sleep waits, then its clock counts from its own start`)
  const run = await arena(
    [{ name: 'Bash', input: { command: 'sleep 12 && echo one-done > one.txt', description: 'Wait twelve seconds' } }, { name: 'Sleep', input: { seconds: 16 } }],
    [{ ms: 5000 }, { ms: 11000 }, { ms: 10000 }],
    50,
  )
  try {
    check('clock: the drive delivered every send (the calls ran, the turn settled)', run.sendLog.length === 6, `${run.sendLog.length} sends · ${run.driverOut.slice(-300)}`)
    const early = run.sendLog[2]
    const late = run.sendLog[4]
    dump('clock-5s', early?.screen)
    dump('clock-26s', late?.screen)
    if (early?.screen !== undefined) {
      check(
        'clock: five seconds in, the Sleep row reads "waiting for Bash to finish" and shows no clock',
        flat(early.screen).includes('waiting for Bash to finish') && !/Sleep 16s · \d+s/.test(flat(early.screen)),
        `${CAUSE}. rows: ${callRows(early.screen, ['Sleep', 'waiting'])}`,
      )
    }
    if (early !== undefined && late?.screen !== undefined) {
      const sinceCalls = 5 + (late.atMs - early.atMs) / 1000
      const shown = /Sleep 16s · (\d+)s/.exec(flat(late.screen))
      const clock = shown === null ? null : Number(shown[1])
      check(
        `clock: ${Math.round(sinceCalls)}s after the calls, the Sleep row's clock counts from its own start, about 12s later (it reads ${clock === null ? 'no clock' : `${clock}s`})`,
        clock !== null && clock <= sinceCalls - 8,
        `${CAUSE}. A clock counting from the message would read about ${Math.round(sinceCalls)}s. rows: ${callRows(late.screen, ['Sleep'])}`,
      )
    }
    const [final] = grabScreens(run, COLS, ROWS, [-1])
    dump('clock-final', final!.rows)
    check('clock: the turn ended, and the Bash call ran (one.txt says one-done)', flat(final!.rows).includes(CLOSING) && fileSays(run.paths.cwd, 'one.txt') === 'one-done', `one.txt: ${fileSays(run.paths.cwd, 'one.txt')}`)
  } finally {
    run.cleanup()
  }
}

console.log((await Promise.all([told(cardLeg), told(olderDaemonLeg), told(waitsLeg), told(clockLeg)])).join('\n'))

console.log(`\n${failures === 0 ? '✅ pending-card-not-ran PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
