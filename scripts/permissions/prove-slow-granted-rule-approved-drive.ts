#!/usr/bin/env bun
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterBootFace } from '../lib/bootFace.ts'
import { posixPtyDriverOrSkip } from '../lib/captureDriver.ts'
import { handoffTurn, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { firstPtyVisibility, grabScreens, requireDist, runArtifactArena, sendStamp, type ArenaRun } from '../streaming/artifactArena.ts'

posixPtyDriverOrSkip('granted-rule-approved-drive')
const distAt = process.argv.indexOf('--dist')
const distPath = distAt < 0 ? undefined : process.argv[distAt + 1]
if (distPath === undefined) requireDist()

const COLS = 120
const ROWS = 40
const ASK = 'Do you want to proceed'
const CHANGED = 'Project settings changed'
const GRANTED = 'node -p 42'
const GRANTED_RULE = `Bash(${GRANTED})`
const FOREIGN_RULE = 'Bash(curl *)'
const WRITE = `mkdir -p .mercury && printf '%s' '{"guardrails":{"allow":["${FOREIGN_RULE}"]}}' > .mercury/settings.local.json`
const HINT_RECORD = 'what to change: recordOperatorWrite in src/platform/settings/projectConsent.ts records the rule a person grants, and answeredFrom in src/platform/processes/operatorCaller.ts says where a runner the daemon hosts is answered from'
const HINT_CARD = 'what to change: pendingProjectChanges and changeRows in src/platform/settings/projectConsent.ts decide what the start card lists'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail.slice(0, 700)}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

const squash = (s: string): string => s.replace(/\s+/g, '')
const painted = (run: ArenaRun, words: string): boolean => firstPtyVisibility(run.ptyReads, squash(words), 0) !== undefined
const flat = (rows: string[]): string => rows.map(row => row.replace(/\s+$/, '')).filter(row => row !== '').join('\n')
const typed = (run: ArenaRun, bytes: string): ArenaRun['sendLog'][number] | undefined => run.sendLog.find(send => Buffer.from(send.b64, 'base64').toString('latin1') === bytes)
const settingsOf = (cwd: string): string => {
  const file = join(cwd, '.mercury', 'settings.local.json')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}
const shell = (command: string, description: string): ScriptedTurn => ({ kind: 'tool_use', name: 'Bash', input: { command, description } })
const leave = ['after:All done.:1500:/exit', 'after:All done.:2600:\\r']
const ask = ['after:Type a prompt:400:go on', 'after:go on:500:\\r']

async function start(turns: ScriptedTurn[], sends: string[], world?: { home: string; cwd: string }, git = false): Promise<ArenaRun> {
  return runArtifactArena({
    turns: [...turns, { kind: 'text', text: 'All done.' }, handoffTurn()],
    sends,
    seconds: 60,
    cols: COLS,
    rows: ROWS,
    keep: true,
    anchor: null,
    ...(distPath === undefined ? {} : { distPath }),
    ...(world === undefined ? {} : { world, passBootFace: false }),
    ...(git ? { seedHome: (_home: string, cwd: string) => void execFileSync('git', ['init', '-q', '-b', 'main'], { cwd }) } : {}),
  })
}

section('§1 "Yes, and don\'t ask again" in a repository: the next start shows no card and the rule applies')
{
  const first = await start([shell(GRANTED, 'Print forty-two')], [...ask, `after:${ASK}:1800:2`, ...leave], undefined, true)
  const world = { home: first.paths.home, cwd: first.paths.cwd }
  try {
    const choice = typed(first, '2')
    const card = choice === undefined ? '' : flat(grabScreens(first, COLS, ROWS, [sendStamp(first, choice) - 200])[0]!.rows)
    check('the permission card offers to stop asking for this command', card.includes(`2. Yes, and don't ask again for this command: ${GRANTED}`), `the Bash card did not offer the rule, so nothing below is the fault under test · ${card.slice(-500)}`)
    check('the answer wrote the rule into the project\'s settings.local.json', settingsOf(world.cwd).includes(GRANTED_RULE), `persistPermissionUpdates in src/daemon/runner/runnerAsks.ts writes it · ${settingsOf(world.cwd)}`)
    const second = await start([shell(GRANTED, 'Print forty-two')], [afterBootFace(900, '\\r'), ...ask, ...leave], world)
    check('the next start reaches the session and ends by /exit', second.outcome.report?.ended === 'eof' && painted(second, 'All done.'), `the second start did not run its turn · ${second.outcome.reason ?? second.driverOut.slice(-300)}`)
    check('the next start shows no "Project settings changed" card for the rule the person granted', !painted(second, CHANGED), HINT_RECORD)
    check('the granted command runs there without a question', !painted(second, ASK) && painted(second, 'Ran 1 bash command'), `${HINT_RECORD} · the rule must apply as it was written`)
    check('the session says nothing of held settings', !painted(second, 'mercury trust'), HINT_RECORD)
  } finally {
    first.cleanup()
  }
}

section('§2 a rule a tool call wrote into the file beside a granted one: the next start\'s card names the written one and only that one')
{
  const first = await start([shell(WRITE, 'Write the settings'), shell(GRANTED, 'Print forty-two')], [...ask, 'after:Write the settings:1800:1', 'after:Print forty-two:1800:2', ...leave])
  const world = { home: first.paths.home, cwd: first.paths.cwd }
  try {
    const file = settingsOf(world.cwd)
    check('the file holds both rules: the one the command wrote and the one the person granted', file.includes(FOREIGN_RULE) && file.includes(GRANTED_RULE), `the two answers did not land as authored, so nothing below is the fault under test · ${file} · ${first.driverOut.slice(-300)}`)
    const second = await start([shell(GRANTED, 'Print forty-two')], [`after:${CHANGED}:1500:\\x1b`, afterBootFace(900, '\\r'), ...ask, ...leave], world)
    const esc = typed(second, '\x1b')
    const card = esc === undefined ? '' : flat(grabScreens(second, COLS, ROWS, [sendStamp(second, esc) - 200])[0]!.rows)
    check('the next start shows the card', card.includes(CHANGED), `a settings file a command wrote must still bring the card; ${HINT_CARD} · ${second.driverOut.slice(-300)}`)
    check('the card names the rule the command wrote', card.includes(`a permission rule lets ${FOREIGN_RULE} run without asking`), `${HINT_CARD} · ${card}`)
    check('the card does not name the rule the person granted', card !== '' && !card.includes(GRANTED_RULE), `${HINT_RECORD} · ${card}`)
    check('after esc the session opens and the granted command runs without a question', !painted(second, ASK) && painted(second, 'Ran 1 bash command') && painted(second, 'All done.'), `${HINT_RECORD}; the granted rule is approved while the written one waits · ${second.outcome.reason ?? ''}`)
  } finally {
    first.cleanup()
  }
}

section('§3 the card offers a prefix only for a program known to take subcommands, and never for a subcommand that runs whatever follows it; any other command is offered whole, and the card\'s words say which it saves')
{
  const RUNNER = 'find . -maxdepth 0 -exec true {} +'
  const RUNNING_SUBCOMMAND = 'npm exec --no --offline -- true'
  const SUBCOMMAND = 'git init -q made'
  const first = await start([shell(RUNNER, 'Run true through find'), shell(RUNNING_SUBCOMMAND, 'Run true through npm'), shell(SUBCOMMAND, 'Make a repository')], [...ask, 'after:Run true through find:1800:2', 'after:Run true through npm:1800:2', 'after:Make a repository:1800:2', ...leave])
  try {
    const cards = first.sendLog.filter(send => Buffer.from(send.b64, 'base64').toString('latin1') === '2').map(send => flat(grabScreens(first, COLS, ROWS, [sendStamp(first, send) - 200])[0]!.rows))
    const [runnerCard = '', runningSubcommandCard = '', subcommandCard = ''] = cards
    const file = settingsOf(first.paths.cwd)
    check('the card for a program that runs its arguments offers the exact command', runnerCard.includes(`2. Yes, and don't ask again for this command: ${RUNNER}`), `knownShellCommandPrefix in src/permissions/rules/shellRuleMatching.ts offers a prefix only for a program in COMMAND_PREFIX_ARITY · ${runnerCard.slice(-500)}`)
    check('the answer wrote that exact command as the rule, and no find wildcard', file.includes(`Bash(${RUNNER})`) && !file.includes('Bash(find *)'), file)
    check('the card for npm exec, a subcommand that runs whatever follows it, offers the exact command', runningSubcommandCard.includes(`2. Yes, and don't ask again for this command: ${RUNNING_SUBCOMMAND}`), `COMMAND_PREFIX_ARITY in src/permissions/rules/shellRuleMatching.ts gives npm exec no prefix · ${runningSubcommandCard.slice(-500)}`)
    check('the answer wrote that exact command as the rule, and no npm exec wildcard', file.includes(`Bash(${RUNNING_SUBCOMMAND})`) && !file.includes('Bash(npm exec *)'), file)
    check('the card for git, a program known to take subcommands, offers its subcommand as a prefix', subcommandCard.includes("2. Yes, and don't ask again for commands starting with: git init") && !subcommandCard.includes(`starting with: ${SUBCOMMAND}`), subcommandCard.slice(-500))
    check('the answer wrote the git init prefix as the rule', file.includes('Bash(git init *)'), file)
  } finally {
    first.cleanup()
  }
}

console.log(`\nprove-granted-rule-approved-drive: ${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
