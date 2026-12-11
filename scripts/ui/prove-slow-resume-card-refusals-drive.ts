#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterBootFace } from '../lib/bootFace.ts'
import { untilAsync } from '../lib/untilAsync.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { firstPtyVisibility, grabScreens, requireDist, runArtifactArena, sendStamp, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('resume-card-refusals-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()

const COLS = 120
const ROWS = 40
const CLEAN = 'resumed clean'
const FAILED = /resumed — (\d+) tool calls? failed/
const INTERRUPTED = 'the interrupt ended Bash'
const HINT = 'what to change: collectAwayWork in src/screen/cockpit/awaySummary.ts counts the failed tool calls the card names; a call the person refused or interrupted is told by isDenialResultText in src/engine/message-shapes/rejectionText.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

const squash = (s: string): string => s.replace(/\s+/g, '')
const painted = (run: ArenaRun, words: string): boolean => firstPtyVisibility(run.ptyReads, squash(words), 0) !== undefined
const lastScreen = (run: ArenaRun): string => grabScreens(run, COLS, ROWS, [-1])[0]!.rows.map(row => row.replace(/\s+$/, '')).filter(row => row !== '').join('\n')
const cardOf = (screen: string): string => screen.split('\n').filter(row => row.includes('resumed') || row.includes('prior run')).map(row => row.replace(/[│╭╮╰╯─]/g, '').trim()).join(' | ')
const shell = (command: string, description: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description } })
const resume = [afterBootFace(900, '\\x1b[B'), 'after:❯ Continue Last Session:600:\\r']
const LIVE_PROMPT = 'stay in this window'
const LIVE_WORDS = 'This window stays here.'
const LIVE_HELD_PROMPT = 'one more thing'
const LIVE_DONE = 'That was the last thing.'
const HELD_HINT = 'what to change: Continue must go to the newest session no other window holds; the boot card reads them through sessionsHeldByWindows in src/daemon/concourse-workers/queries.ts, in readStoreDirFacts in src/screen/boot-face/bootCardFacts.ts'
const transcriptSays = (home: string, words: string): boolean => {
  const root = join(home, '.mercury', 'projects')
  return existsSync(root) && readdirSync(root).some(dir => readdirSync(join(root, dir)).some(file => file.endsWith('.jsonl') && readFileSync(join(root, dir, file), 'utf8').includes(words)))
}

function start(turns: ScriptedTurn[], sends: string[], seconds: number, world?: { home: string; cwd: string }, afterWindow?: () => Promise<void>): Promise<ArenaRun> {
  return runArtifactArena({
    turns,
    sends,
    seconds,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    ...(world === undefined ? {} : { world, passBootFace: false }),
    ...(afterWindow === undefined ? {} : { afterWindow }),
  })
}

section('§1 a session in which the person answered "No" once, left a card by esc once and cut a running command once')
const first = await start(
  [shell('node -p 41', 'first step'), shell('node -p 42', 'second step'), shell('sleep 30', 'third step'), handoffTurn()],
  [
    'after:Type a prompt:400:go on',
    'after:go on:500:\\r',
    'after:first step:1800:3',
    'after:second step:1800:\\x1b',
    'after:~blocked 2 bash commands:2500:\\x1b',
    `after:${INTERRUPTED}:1500:/exit`,
    `after:${INTERRUPTED}:2600:\\r`,
  ],
  60,
)
const world = { home: first.paths.home, cwd: first.paths.cwd }
try {
  check('the three calls ended as authored: two refused, one interrupted, and the window left by /exit', painted(first, 'blocked 2 bash commands') && painted(first, INTERRUPTED) && first.outcome.report?.ended === 'eof', `the session did not go as authored, so nothing below is the fault under test · ${first.outcome.reason ?? first.driverOut.slice(-300)}`)

  section('§2 Continue Last Session: the card does not call the person\'s own answers failed tool calls')
  const resumed = await start(
    [shell('node -e "process.exit(3)"', 'failing step'), { kind: 'text', text: 'All done.' }, handoffTurn()],
    [...resume, 'after:resumed:2500:go again', 'after:go again:500:\\r', 'after:failing step:1800:1', 'after:All done.:1500:/exit', 'after:All done.:2600:\\r'],
    60,
    world,
  )
  const typed = resumed.sendLog.find(send => Buffer.from(send.b64, 'base64').toString('latin1') === 'go again')
  const shown = typed === undefined ? '' : grabScreens(resumed, COLS, ROWS, [sendStamp(resumed, typed) - 200])[0]!.rows.join('\n')
  check('the resume card is on the screen', /resumed/.test(shown), `the session did not resume, so nothing below is the fault under test · ${resumed.outcome.reason ?? resumed.driverOut.slice(-300)}`)
  check('it reads "resumed clean"', shown.includes(CLEAN) && !FAILED.test(shown), `${HINT} · ${cardOf(shown)}`)
  check('a command that ran and failed in the resumed session is on the transcript', painted(resumed, 'All done.') && resumed.outcome.report?.ended === 'eof', `the failing call was not run as authored · ${resumed.outcome.reason ?? ''}`)

  section('§3 with another window live in a newer session here, Continue Last Session takes the session no window holds, and the next resume counts the one call that ran and failed')
  let releaseLive = (): void => {}
  const liveHeld = new Promise<void>(resolve => {
    releaseLive = resolve
  })
  const live = start(
    [{ kind: 'text', text: LIVE_WORDS }, { kind: 'paced', deltas: [LIVE_DONE], gapMs: 1, gate: liveHeld, whenBody: LIVE_HELD_PROMPT }, handoffTurn()],
    [afterBootFace(900, '\\r'), `after:Type a prompt:400:${LIVE_PROMPT}`, `after:${LIVE_PROMPT}:500:\\r`, `after:${LIVE_WORDS}:500:${LIVE_HELD_PROMPT}`, `after:${LIVE_HELD_PROMPT}:500:\\r`, `after:${LIVE_DONE}:1500:/exit`, `after:${LIVE_DONE}:2600:\\r`],
    60,
    world,
  )
  const liveAnswered = await untilAsync(() => transcriptSays(world.home, LIVE_WORDS), 30_000, 200)
  const again = await start([], resume, 15, world, async () => {
    releaseLive()
    await live
  })
  const card = cardOf(lastScreen(again))
  check('with another window live in a newer session here, Continue opened the session no window holds', liveAnswered && !lastScreen(again).includes(LIVE_WORDS) && /resumed/.test(card), `${HELD_HINT} · the live window ${liveAnswered ? 'answered' : 'never answered'}; the continued screen ${lastScreen(again).includes(LIVE_WORDS) ? 'shows the live window\'s session' : 'does not show it'} · ${card}`)
  check('the card reads "resumed — 1 tool call failed"', FAILED.exec(card)?.[1] === '1', `${HINT} · ${card}`)
} finally {
  first.cleanup()
}

console.log(`\nprove-resume-card-refusals-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
