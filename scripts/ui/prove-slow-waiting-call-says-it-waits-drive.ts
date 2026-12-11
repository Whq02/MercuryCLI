#!/usr/bin/env bun
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { grabScreens, requireDist, runArtifactArena } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('waiting-call-says-it-waits-drive')
requireDist()

const CAPTURE_DIR = process.env.MERCURY_WAITING_CALL_CAPTURE_DIR ?? null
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
const callRows = (rows: string[], words: string[]): string => rows.filter(r => words.some(w => r.includes(w))).map(r => r.trim().slice(0, 140)).join(' | ') || '(no such row)'
function dump(label: string, rows: string[] | undefined): void {
  if (!CAPTURE_DIR || rows === undefined) return
  writeFileSync(join(CAPTURE_DIR, `${label}.txt`), flat(rows) + '\n')
}
const fileSays = (dir: string, name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').trim() : '(no file)')

const CAUSE = 'a call that has not begun must be drawn as waiting, with what it waits for, and its clock must count from its own start: WaitingCallLine in src/screen/messages/AssistantToolUseMessage.tsx, fed by the tool_start rows the runner writes and the daemon publishes as each call begins'
const BOTH = 'Running both calls.'
const CLOSING = 'Both calls have run.'
const COLS = 120
const ROWS = 50

type Call = { name: string; input: Record<string, unknown> }

const OLDER_CAUSE = 'a daemon from before tool_start rows writes its progress file with no `started`, and the screen must then read every call without a result as begun, as it did before: progressStarts in src/engine/connector/seatProjections.ts, read by LivePart in src/engine/connector/daemon/live.ts and by startedCallsOf in src/screen/concourse/workerTranscriptFold.ts'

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

console.log(await told(olderDaemonLeg))
console.log((await Promise.all([told(waitsLeg), told(clockLeg)])).join('\n'))

console.log(`\n${failures === 0 ? '✅ waiting-call-says-it-waits PROVEN' : `❌ ${failures} FAILURE(S)`}`)
process.exit(failures === 0 ? 0 : 1)
