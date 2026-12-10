#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { firstPtyVisibility, grabScreens, requireDist, runArtifactArena, sendStamp, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('settings-changed-card-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()

const COLS = 120
const ROWS = 40
const ASK = 'Do you want to proceed'
const CHANGED = 'Project settings changed'
const USE = 'Use these settings'
const KEEP = 'Keep the approved settings'
const HELD = 'the approved settings keep applying'
const COMMAND = 'node -p 42'
const HINT_CARD = 'what to change: the card is ProjectSettingsChangedDialog in src/screen/trust-dialog/ProjectSettingsChangedDialog.tsx, shown by src/boot/setupScreens.tsx'
const HINT_AFTER = 'what to change: the answer is taken in src/boot/setupScreens.tsx (approveProjectChanges) and the session reads it through consentedText and projectChangeNotices in src/platform/settings/projectConsent.ts'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

const squash = (s: string): string => s.replace(/\s+/g, '')
const painted = (run: ArenaRun, words: string): boolean => firstPtyVisibility(run.ptyReads, squash(words), 0) !== undefined
const typed = (run: ArenaRun, bytes: string): ArenaRun['sendLog'][number] | undefined => run.sendLog.find(send => Buffer.from(send.b64, 'base64').toString('latin1') === bytes)
const rowsBefore = (run: ArenaRun, bytes: string): string[] => {
  const send = typed(run, bytes)
  return send === undefined ? [] : grabScreens(run, COLS, ROWS, [sendStamp(run, send) - 200])[0]!.rows.map(row => row.replace(/\s+$/, ''))
}
const marked = (rows: string[], choice: string): boolean => rows.includes(`› ${choice}`)
const unmarked = (rows: string[], choice: string): boolean => rows.includes(`  ${choice}`)
const turn: ScriptedTurn[] = [{ kind: 'tool_use', name: 'Bash', input: { command: COMMAND, description: 'Print forty-two' } }, { kind: 'text', text: 'All done.' }, handoffTurn()]
const ask = ['after:Type a prompt:400:go on', 'after:go on:500:\\r']
const leave = ['after:All done.:1500:/exit', 'after:All done.:2600:\\r']

function start(turns: ScriptedTurn[], sends: string[], world?: { home: string; cwd: string }): Promise<ArenaRun> {
  return runArtifactArena({
    turns,
    sends,
    seconds: 45,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    ...(world === undefined ? {} : { world, passBootFace: false }),
  })
}

const sealed = await start([], ['after:Type a prompt:1200:/exit', 'after:Type a prompt:2200:\\r'])
const world = { home: sealed.paths.home, cwd: sealed.paths.cwd }
try {
  mkdirSync(join(world.cwd, '.mercury'), { recursive: true })
  writeFileSync(join(world.cwd, '.mercury', 'settings.local.json'), JSON.stringify({ guardrails: { allow: [`Bash(${COMMAND})`] } }))

  section('§1 the card opens with "Keep the approved settings" marked, and Enter takes it: the session says so and still asks')
  const kept = await start(turn, [`after:${CHANGED}:1500:\\r`, afterBootFace(900, '\\r'), ...ask, `after:${ASK}:1500:\\x1b`, ...leave], world)
  const open = rowsBefore(kept, '\r')
  check('the card is on the screen with both answers', open.some(row => row.startsWith(CHANGED)) && open.some(row => row.endsWith(USE)) && open.some(row => row.endsWith(KEEP)), `${HINT_CARD} · ${open.filter(row => row !== '').join(' | ')}`)
  check('it opens with "Keep the approved settings" marked and "Use these settings" not', marked(open, KEEP) && unmarked(open, USE), `${HINT_CARD} · ${open.filter(row => row.includes('settings')).join(' | ')}`)
  check('Enter alone closes the card and the session opens', painted(kept, 'New Session') && painted(kept, 'All done.'), `${HINT_CARD} · ${kept.outcome.reason ?? kept.driverOut.slice(-300)}`)
  check('the session says the approved settings keep applying', painted(kept, HELD), HINT_AFTER)
  check('the command the new rule would allow still asks', painted(kept, ASK) && painted(kept, 'Blocked 1 bash command'), HINT_AFTER)

  section('§2 the same change at the next start: Up marks "Use these settings", Enter applies them, the session says nothing and does not ask')
  const used = await start(turn, [`after:${CHANGED}:1500:\\x1b[A`, `after:${CHANGED}:2400:\\r`, afterBootFace(900, '\\r'), ...ask, ...leave], world)
  const chosen = rowsBefore(used, '\r')
  check('the card is back, because nothing was approved', chosen.some(row => row.startsWith(CHANGED)), `${HINT_AFTER} · ${used.driverOut.slice(-300)}`)
  check('one Up marks "Use these settings"', marked(chosen, USE) && unmarked(chosen, KEEP), `${HINT_CARD} · ${chosen.filter(row => row.includes('settings')).join(' | ')}`)
  check('the session opens and the command runs without a question', painted(used, 'All done.') && painted(used, 'Ran 1 bash command') && !painted(used, ASK), `${HINT_AFTER} · ${used.outcome.reason ?? ''}`)
  check('the session says nothing of held settings', !painted(used, HELD) && !painted(used, 'mercury trust'), HINT_AFTER)

  section('§3 the start after the approval shows no card')
  const next = await start(turn, [afterBootFace(900, '\\r'), ...ask, ...leave], world)
  check('no card, and the command runs without a question', !painted(next, CHANGED) && painted(next, 'Ran 1 bash command') && !painted(next, ASK), `${HINT_AFTER} · ${next.outcome.reason ?? ''}`)
} finally {
  sealed.cleanup()
}

console.log(`\nprove-settings-changed-card-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
