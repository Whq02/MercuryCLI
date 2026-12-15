#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { foreignPowershellEntry, settleShimSet, type LayoutRoots, type SettledShimSet } from '../../src/platform/update-channel/installLayout.ts'
import { readVersionAfterUpgrade } from '../../src/platform/update-channel/installerUpgrade.ts'
import { commandOnPath, commandOnPathWarning, ownCommand } from '../../src/platform/update-channel/installPath.ts'
import { commandFiles, refreshProfileCommands } from '../../src/platform/profiles/profiles.ts'
import { flagPair } from '../../src/platform/substrate/flagRegistry.ts'

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'native-stable-command-')))
const VERSION = '9.9.9'
const LATER = '9.9.10'
const LAUNCHER = Buffer.from('the stand-in for this version\'s launcher')
const NOT_OURS = Buffer.from('a program somebody else put here')
const THEIR_SCRIPT = "Write-Output 'a script somebody else put here'\r\n"
const GONE_PID = 999_999
const HINT = 'settleShimSet in src/platform/update-channel/installLayout.ts places mercury.exe only after a copy under another name has answered, removes mercury.ps1 only then, and remembers the outcome beside current.txt'

let failures = 0
const check = (label: string, ok: boolean, detail = '', hint = HINT): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail} · ${hint}` : ''}`)
}
const section = (title: string): void => console.log('\n' + '─'.repeat(76) + '\n' + title)

type Home = { roots: LayoutRoots; bin: string; versions: string; native: string; powershell: string; cmd: string; gitBash: string }

function version(home: { versions: string }, name: string, launcher: Buffer | null): void {
  const payload = join(home.versions, name)
  mkdirSync(payload, { recursive: true })
  writeFileSync(join(payload, 'mercury.cmd'), '@echo off\r\n')
  writeFileSync(join(payload, 'mercury.mjs'), '')
  if (launcher !== null) writeFileSync(join(payload, 'mercury.exe'), launcher)
  writeFileSync(join(home.versions, 'current.txt'), `${name}\n`)
}

function windowsHome(name: string, launcher: Buffer | null = LAUNCHER): Home {
  const versions = join(SCRATCH, name, 'versions')
  const bin = join(SCRATCH, name, 'Local', 'Mercury', 'bin')
  mkdirSync(bin, { recursive: true })
  const cmd = join(bin, 'mercury.cmd')
  const gitBash = join(bin, 'mercury')
  const powershell = join(bin, 'mercury.ps1')
  const native = join(bin, 'mercury.exe')
  const home = { roots: { versionsDir: versions, binDir: bin, shimPath: cmd, shimSetPaths: [cmd, gitBash, powershell, native], isWindows: true }, bin, versions, native, powershell, cmd, gitBash }
  version(home, VERSION, launcher)
  return home
}

type Told = { notices: string[][]; trials: Array<{ exe: string; folder: string[] }> }
const told = (): Told => ({ notices: [], trials: [] })
const restricted = (): Array<{ shell: string; effective: string }> => [{ shell: 'Windows PowerShell', effective: 'Restricted' }]

function settle(home: Home, lock: 'held' | 'take', answer: (version: string) => { code: number | null; stdout: string }, seen: Told, current = VERSION): Promise<SettledShimSet | null> {
  const opts = {
    readScriptPolicies: restricted,
    onNotice: (lines: string[]) => void seen.notices.push(lines),
    run: async (exe: string) => {
      seen.trials.push({ exe, folder: readdirSync(home.bin).sort() })
      return answer(current)
    },
  }
  return lock === 'held' ? settleShimSet(home.roots, { ...opts, lock }) : settleShimSet(home.roots, { ...opts, lock })
}

const starts = (current: string): { code: number; stdout: string } => ({ code: 0, stdout: `Mercury ${current}\n` })
const cannotStart = (): { code: null; stdout: string } => ({ code: null, stdout: '' })
const folder = (home: Home): string[] => readdirSync(home.bin).sort()
const record = (home: Home): { decision?: { version: string; kept: boolean } } => {
  const file = join(home.versions, 'native-command.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
}

try {
  section('§1 Windows starts the launcher: it is tried under another name, then stands as mercury.exe, and mercury.ps1 goes')
  {
    const home = windowsHome('starts')
    const seen = told()
    const settled = await settle(home, 'held', starts, seen)
    const trial = seen.trials[0]
    check('one trial ran', seen.trials.length === 1, `${seen.trials.length} trials`)
    check('the trial copy is not named mercury.exe, and no mercury.exe stood while it ran', trial !== undefined && !/[\\/]mercury\.exe$/.test(trial.exe) && !trial.folder.includes('mercury.exe'), `${trial?.exe} among ${trial?.folder.join(', ')}`)
    check('the three scripts stood before the trial', trial !== undefined && ['mercury', 'mercury.cmd', 'mercury.ps1'].every(name => trial.folder.includes(name)), `${trial?.folder.join(', ')}`)
    check('afterwards the folder holds mercury, mercury.cmd and mercury.exe, and nothing else', folder(home).join(',') === 'mercury,mercury.cmd,mercury.exe', folder(home).join(', '))
    check('mercury.exe is the version\'s launcher, byte for byte', existsSync(home.native) && readFileSync(home.native).equals(LAUNCHER))
    check('the outcome is remembered as kept for this version', record(home).decision?.kept === true && record(home).decision?.version === VERSION, JSON.stringify(record(home)))
    check('the settle reports the program as kept and says nothing of a script policy', settled?.native.state === 'kept' && seen.notices.length === 0, `${settled?.native.state} · ${JSON.stringify(seen.notices)}`)
    const again = await settle(home, 'take', starts, seen)
    check('a later start finds the shape right: no second trial, nothing written', again === null && seen.trials.length === 1, `${seen.trials.length} trials`)
  }

  section('§2 Windows does not start it: the three scripts and the notice stay as they are without the program, decided once')
  {
    const plain = windowsHome('no-launcher', null)
    await settle(plain, 'held', cannotStart, told())
    const home = windowsHome('refused')
    const seen = told()
    const settled = await settle(home, 'held', cannotStart, seen)
    check('the folder holds the three scripts and no program or leftover', folder(home).join(',') === 'mercury,mercury.cmd,mercury.ps1', folder(home).join(', '))
    check('each script is byte for byte what a version without a launcher gets', ['mercury', 'mercury.cmd', 'mercury.ps1'].every(name => readFileSync(join(home.bin, name)).equals(readFileSync(join(plain.bin, name)))))
    if (process.platform === 'win32') {
      const startedAs = join(SCRATCH, 'started-as')
      const person = join(SCRATCH, 'person')
      const installed = join(person, '.mercury', 'versions', VERSION)
      mkdirSync(startedAs)
      mkdirSync(installed, { recursive: true })
      writeFileSync(join(person, '.mercury', 'versions', 'current.txt'), `${VERSION}\n`)
      writeFileSync(join(installed, 'mercury.cmd'), '@echo off\r\necho started from %~dp0\r\n')
      const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`
      const invoke = () => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$env:USERPROFILE = ${quoted(person)}; 'from the pipe' | & ${quoted(home.powershell)} 'two words'; exit $LASTEXITCODE`], {
        encoding: 'utf8',
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MERCURY_.*|PSModulePath)$/i.test(name))), USERPROFILE: startedAs },
      })
      const ran = invoke()
      check('mercury.ps1 finds the install under %USERPROFILE%, where mercury.cmd and mercury.exe look, also in a PowerShell whose $HOME still names the folder it was started with', ran.status === 0 && ran.stdout.includes(installed), `exit ${ran.status}: ${ran.stdout}${ran.stderr}`)
      for (const [script, label] of [['mercury.ps1', 'previous'], ['mercury-launch.ps1', 'current']] as const) {
        writeFileSync(join(installed, script), `Write-Output ('${label}:' + $args[0] + ':' + ($input -join ',')); exit 17\r\n`)
        const answer = invoke()
        check(`the stable PowerShell fallback uses the ${label} version script and preserves arguments, pipe and exit status`, answer.status === 17 && answer.stdout.trim() === `${label}:two words:from the pipe`, `exit ${answer.status}: ${answer.stdout}${answer.stderr}`)
      }
    } else {
      noteProofSkip('native-stable-command', 'only Windows has powershell.exe: the row that runs mercury.ps1 in a PowerShell whose USERPROFILE was changed after it started is not driven')
    }
    check('the person is told once that PowerShell blocks mercury.ps1 and that mercury.cmd keeps working', seen.notices.length === 1 && seen.notices[0]!.join(' ').includes('PowerShell blocks mercury.ps1') && seen.notices[0]!.join(' ').includes('mercury.cmd keeps working'), JSON.stringify(seen.notices))
    check('no line tells the person to change a script policy', !JSON.stringify(seen.notices).includes('Set-ExecutionPolicy'), JSON.stringify(seen.notices))
    check('the outcome is remembered as not kept', settled?.native.state === 'refused' && record(home).decision?.kept === false, `${settled?.native.state} · ${JSON.stringify(record(home))}`)
    const again = await settle(home, 'take', starts, seen)
    check('a later start does not try it again', again === null && seen.trials.length === 1, `${seen.trials.length} trials`)
    version(home, LATER, LAUNCHER)
    await settle(home, 'take', starts, seen, LATER)
    check('a later version with the same launcher is tried once anew, and kept when it starts', seen.trials.length === 2 && folder(home).join(',') === 'mercury,mercury.cmd,mercury.exe' && record(home).decision?.version === LATER, `${seen.trials.length} trials · ${folder(home).join(', ')}`)
  }

  section('§3 a mercury.exe that is not Mercury\'s is never run, never removed, and named once')
  {
    const home = windowsHome('foreign')
    writeFileSync(home.native, NOT_OURS)
    const seen = told()
    await settle(home, 'held', starts, seen)
    await settle(home, 'take', starts, seen)
    check('it is still there, untouched', readFileSync(home.native).equals(NOT_OURS))
    check('no trial ran', seen.trials.length === 0, `${seen.trials.length} trials`)
    check('mercury.ps1 stays, since the word mercury is not ours in that folder', existsSync(home.powershell))
    const named = seen.notices.filter(lines => lines.join(' ').includes('is not Mercury\'s'))
    check('it is named to the person once across two settles', named.length === 1, JSON.stringify(seen.notices))
  }

  section('§4 leftovers of a process that is gone are swept at a start, even when the shape holds')
  {
    const home = windowsHome('leftovers')
    const seen = told()
    await settle(home, 'held', starts, seen)
    const trial = join(home.bin, `mercury.exe.trial-${GONE_PID}-0a0b0c0d.exe`)
    const aside = join(home.bin, `mercury.exe.replaced-${GONE_PID}-0a0b0c0d`)
    writeFileSync(trial, LAUNCHER)
    writeFileSync(aside, LAUNCHER)
    const again = await settle(home, 'take', starts, seen)
    check('both are gone and nothing else changed', again === null && folder(home).join(',') === 'mercury,mercury.cmd,mercury.exe' && seen.trials.length === 1, folder(home).join(', '))
  }

  section('§5 an update whose launcher has other bytes: the new one is tried, then replaces the one that stood')
  {
    const home = windowsHome('update')
    const seen = told()
    await settle(home, 'held', starts, seen)
    const other = Buffer.from('the launcher of a later version, other bytes')
    version(home, LATER, other)
    await settle(home, 'held', starts, seen, LATER)
    check('the later launcher was tried and now stands, with mercury.ps1 still gone', seen.trials.length === 2 && readFileSync(home.native).equals(other) && !existsSync(home.powershell), `${seen.trials.length} trials · ${folder(home).join(', ')}`)
    check('no trial copy or set-aside file is left', folder(home).join(',') === 'mercury,mercury.cmd,mercury.exe', folder(home).join(', '))
  }

  const profileHome = (home: Home): string => join(SCRATCH, `${basename(dirname(home.versions))}-home`)
  const refreshIn = (home: Home): void => {
    const config = process.env.MERCURY_CONFIG_DIR
    process.env.MERCURY_CONFIG_DIR = profileHome(home)
    try {
      refreshProfileCommands(home.roots)
    } finally {
      if (config === undefined) delete process.env.MERCURY_CONFIG_DIR
      else process.env.MERCURY_CONFIG_DIR = config
    }
  }
  const profileTwo = (home: Home, before: { runs: string; otherwise?: string }): string => {
    const first = profileHome(home)
    mkdirSync(first, { recursive: true })
    writeFileSync(join(first, 'profiles.json'), `${JSON.stringify({ profiles: [{ id: 2 }] })}\n`)
    const files = commandFiles({ bin: home.bin, command: home.cmd, program: flagPair('MERCURY_VERSIONS_DIR', home.versions), isWindows: true, userHome: homedir(), powershell: before }, 2, `${first}2`)
    for (const file of files) writeFileSync(file.path, file.text)
    refreshIn(home)
    return readFileSync(join(home.bin, 'mercury2.ps1'), 'utf8')
  }
  const entryOf = (text: string): string => /\$mercuryCommand = Join-Path \$PSScriptRoot '([^']+)'/.exec(text)?.[1] ?? '(none)'
  const fallbackOf = (text: string): string => /Test-Path[^\r\n]*\$mercuryCommand = Join-Path \$PSScriptRoot '([^']+)'/.exec(text)?.[1] ?? '(none)'
  const callProfileTwo = (home: Home): ReturnType<typeof spawnSync> => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(home.bin, 'mercury2.ps1'), '--version'], {
    encoding: 'utf8',
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(MERCURY_.*|PSModulePath)$/i.test(name))),
  })
  const saidBy = (ran: ReturnType<typeof spawnSync>): string => `exit ${ran.status}: ${`${ran.stdout}${ran.stderr}`.trim().replace(/\s+/g, ' ').slice(0, 300)}`
  const profileHint = 'commandFiles in src/platform/profiles/profiles.ts must write the command the install chose (keptNativeCommand and powershellEntryIsMercurys in src/platform/update-channel/installLayout.ts), not the first file that stands'
  const wordHint = 'commandOnPath in src/platform/update-channel/installPath.ts must leave out of the stable command\'s files every file the install found not to be Mercury\'s (notMercurys in installLayout.ts), and commandOnPathWarning must name it as such'

  section('§6 one step further: where the mercury.exe beside the scripts is not Mercury\'s, profile 2 and the report of what the word runs still mean Mercury')
  {
    const kept = windowsHome('word-kept')
    await settle(kept, 'held', starts, told())
    const other = windowsHome('word-other')
    writeFileSync(other.native, NOT_OURS)
    await settle(other, 'held', starts, told())
    writeFileSync(join(other.versions, VERSION, 'mercury.cmd'), `@echo off\r\necho Mercury ${VERSION}\r\n`)
    const keptText = profileTwo(kept, { runs: 'mercury.ps1' })
    check('where the install kept Mercury\'s mercury.exe, profile 2\'s PowerShell command runs it', entryOf(keptText) === 'mercury.exe', entryOf(keptText), profileHint)
    check('and if that mercury.exe goes, it falls back to mercury.cmd, not to the mercury.ps1 the install retired', fallbackOf(keptText) === 'mercury.cmd', fallbackOf(keptText), profileHint)
    const otherText = profileTwo(other, { runs: 'mercury.exe', otherwise: 'mercury.ps1' })
    check('where the mercury.exe there is not Mercury\'s, a start rewrites profile 2\'s PowerShell command to run mercury.ps1, the script the install kept for the word', entryOf(otherText) === 'mercury.ps1' && !otherText.includes("'mercury.exe'"), entryOf(otherText), profileHint)
    if (process.platform === 'win32') {
      const ran = callProfileTwo(other)
      check('there, a profile 2 call starts Mercury and not the other program', String(ran.stdout).includes(`Mercury ${VERSION}`), saidBy(ran), profileHint)
    } else {
      noteProofSkip('native-stable-command', 'only Windows has powershell.exe: the row that calls profile 2 where the mercury.exe is not Mercury\'s is not driven')
    }
    const cmdOther = commandOnPath(other.roots, () => other.native)
    const told6 = commandOnPathWarning(other.roots, cmdOther)
    check('where cmd runs that mercury.exe for the word, Mercury does not report it as the stable command, and says plainly that it is not Mercury\'s', cmdOther.state === 'other' && told6 !== null && told6[0].includes('not Mercury\'s') && told6[0].includes(other.cmd), `${cmdOther.state} · ${JSON.stringify(told6)}`, wordHint)
    const psOther = commandOnPath(other.roots, () => other.powershell)
    check('where PowerShell runs mercury.ps1 for the word there, it is the stable command', psOther.state === 'stable', psOther.state, wordHint)
    const cmdKept = commandOnPath(kept.roots, () => kept.native)
    check('where the install kept Mercury\'s mercury.exe, cmd\'s word is the stable command', cmdKept.state === 'stable', cmdKept.state, wordHint)
  }

  section('§7 one answer to "is this file Mercury\'s?", read in every place: a version with no launcher of its own, a mercury.ps1 that is not Mercury\'s, and the version read after npm\'s upgrade')
  {
    const scriptOnly = windowsHome('word-script-only', null)
    writeFileSync(scriptOnly.native, NOT_OURS)
    await settle(scriptOnly, 'held', starts, told())
    const cmdScriptOnly = commandOnPath(scriptOnly.roots, () => scriptOnly.native)
    const toldScriptOnly = commandOnPathWarning(scriptOnly.roots, cmdScriptOnly)
    check('where the version has no mercury.exe of its own and another program stands as mercury.exe, cmd\'s word is not reported as the stable command, and is named as not Mercury\'s', cmdScriptOnly.state === 'other' && toldScriptOnly !== null && toldScriptOnly[0].includes('not Mercury\'s'), `${cmdScriptOnly.state} · ${JSON.stringify(toldScriptOnly)}`, wordHint)
    check('the install leaves that mercury.exe as found', readFileSync(scriptOnly.native).equals(NOT_OURS))

    const neither = windowsHome('word-neither')
    writeFileSync(neither.native, NOT_OURS)
    writeFileSync(neither.powershell, THEIR_SCRIPT)
    await settle(neither, 'held', starts, told())
    writeFileSync(join(neither.versions, VERSION, 'mercury.cmd'), `@echo off\r\necho Mercury ${VERSION}\r\n`)
    check('where neither mercury.exe nor mercury.ps1 there is Mercury\'s, the install leaves both as found', readFileSync(neither.native).equals(NOT_OURS) && readFileSync(neither.powershell, 'utf8') === THEIR_SCRIPT)
    const neitherText = profileTwo(neither, { runs: 'mercury.ps1' })
    check('there, a start rewrites profile 2\'s PowerShell command to run mercury.cmd, and the file says why', entryOf(neitherText) === 'mercury.cmd' && neitherText.includes('no mercury.ps1 of Mercury\'s'), entryOf(neitherText), profileHint)
    if (process.platform === 'win32') {
      const ran = callProfileTwo(neither)
      check('there, a profile 2 call starts Mercury and not the other script', String(ran.stdout).includes(`Mercury ${VERSION}`), saidBy(ran), profileHint)
    } else {
      noteProofSkip('native-stable-command', 'only Windows has powershell.exe: the row that calls profile 2 where neither mercury.exe nor mercury.ps1 is Mercury\'s is not driven')
    }
    const psNeither = commandOnPath(neither.roots, () => neither.powershell)
    check('where PowerShell would run that mercury.ps1 for the word, it is not reported as the stable command', psNeither.state === 'other', psNeither.state, wordHint)
    const named = foreignPowershellEntry(neither.roots)
    check('health from PowerShell names that mercury.ps1 as not Mercury\'s', named !== null && named.includes(neither.powershell) && named.includes('not Mercury\'s'), String(named), 'foreignPowershellEntry in src/platform/update-channel/installLayout.ts must name a mercury.ps1 without Mercury\'s mark, whatever became of mercury.exe')

    if (process.platform === 'win32') {
      const upgraded = windowsHome('word-upgraded')
      writeFileSync(upgraded.native, NOT_OURS)
      await settle(upgraded, 'held', starts, told())
      const npmPackage = join(SCRATCH, 'npm-prefix', 'node_modules', 'mercury-tech-cli')
      mkdirSync(join(npmPackage, 'dist'), { recursive: true })
      writeFileSync(join(npmPackage, 'package.json'), `${JSON.stringify({ name: 'mercury-tech-cli', version: LATER })}\n`)
      const path = process.env.PATH
      process.env.PATH = `${upgraded.bin};${path ?? ''}`
      try {
        const after = readVersionAfterUpgrade(upgraded.roots, { kind: 'npm', invokedPath: join(npmPackage, 'dist', 'mercury.mjs') })
        check('after npm\'s upgrade, where cmd\'s word is another program, the version is npm\'s own record and that program is not run', after.state === 'read' && after.version === LATER && after.record === join(npmPackage, 'package.json'), JSON.stringify(after), 'readVersionAfterUpgrade in src/platform/update-channel/installerUpgrade.ts must not run a word the install found not to be Mercury\'s, and must read the version from the package\'s own package.json (npmPackageJsonOf in installProvenance.ts)')
      } finally {
        process.env.PATH = path
      }
    } else {
      noteProofSkip('native-stable-command', 'the word mercury finds mercury.exe on PATH only on Windows: the row of the version read after npm\'s upgrade is not driven')
    }
  }
  section('§8 decided once: behind a kept mercury.exe a profile falls back to mercury.cmd, even on the update that refreshes the profiles before it retires mercury.ps1; and where a file in bin is not Mercury\'s and the word mercury reaches this bin, the command Mercury shows is mercury.cmd')
  {
    const updated = windowsHome('update-keeps', null)
    await settle(updated, 'held', starts, told())
    const before = profileTwo(updated, { runs: 'mercury.ps1' })
    check('on a version with no launcher of its own, profile 2\'s PowerShell command runs Mercury\'s mercury.ps1', entryOf(before) === 'mercury.ps1', entryOf(before), profileHint)
    version(updated, LATER, LAUNCHER)
    writeFileSync(join(updated.versions, LATER, 'mercury.cmd'), `@echo off\r\necho Mercury ${LATER}\r\n`)
    await settleShimSet(updated.roots, { lock: 'held', readScriptPolicies: restricted, onNotice: () => {}, run: async () => starts(LATER), beforeRetire: () => refreshIn(updated) })
    const after = readFileSync(join(updated.bin, 'mercury2.ps1'), 'utf8')
    check('a managed update to a version that keeps mercury.exe refreshes profile 2 before it retires mercury.ps1: the command runs mercury.exe, and mercury.ps1 is gone', entryOf(after) === 'mercury.exe' && !existsSync(updated.powershell), `${entryOf(after)} · ${folder(updated).join(', ')}`, profileHint)
    check('and its fallback is mercury.cmd, not the mercury.ps1 retired right after', fallbackOf(after) === 'mercury.cmd', fallbackOf(after), 'powershellRoad in src/platform/profiles/profiles.ts must give mercury.cmd as the fallback behind a kept mercury.exe, whether or not a mercury.ps1 of Mercury\'s stands at that moment')
    if (process.platform === 'win32') {
      rmSync(updated.native)
      const ran = callProfileTwo(updated)
      check('with no start after the update, and mercury.exe then removed, a profile 2 call starts Mercury through mercury.cmd', String(ran.stdout).includes(`Mercury ${LATER}`), saidBy(ran), profileHint)
    } else {
      noteProofSkip('native-stable-command', 'only Windows has powershell.exe: the row that calls profile 2 after the update, with mercury.exe removed, is not driven')
    }

    const shownHint = 'ownCommand in src/platform/update-channel/installPath.ts must show mercury.cmd for a managed Windows install where a file in bin is not Mercury\'s (notMercurys in installLayout.ts) and the word mercury reaches this bin (the stable command, or the member that is not Mercury\'s); in every other case, the command ownCommandWord gives, the whole command included'
    const ours = windowsHome('shown-ours')
    await settle(ours, 'held', starts, told())
    const oursWord = ownCommand(ours.roots, 'managed', () => ours.native)
    check('where every file in bin is Mercury\'s, the command Mercury shows is the word mercury', oursWord === 'mercury', oursWord, shownHint)
    const script = windowsHome('shown-script-other')
    writeFileSync(script.powershell, THEIR_SCRIPT)
    await settle(script, 'held', starts, told())
    check('where only the mercury.ps1 beside a kept mercury.exe is not Mercury\'s, the install keeps mercury.exe and leaves that script as found', readFileSync(script.native).equals(LAUNCHER) && readFileSync(script.powershell, 'utf8') === THEIR_SCRIPT, folder(script).join(', '))
    const scriptWord = ownCommand(script.roots, 'managed', () => script.native)
    check('there, the command Mercury shows is mercury.cmd, though cmd\'s word finds Mercury\'s mercury.exe', scriptWord === 'mercury.cmd', scriptWord, shownHint)
    const whole = [process.execPath, process.argv[1] ?? ''].map(part => part.replace(/^\\\\\?\\/, '')).map(part => (/[\s"']/.test(part) ? JSON.stringify(part) : part)).join(' ')
    const offPath = ownCommand(script.roots, 'managed', () => null)
    check('there, with this install started by its absolute path and its bin off PATH, the command shown is the whole command, not mercury.cmd', offPath === whole, offPath, shownHint)
    const elsewhere = join(SCRATCH, 'another-install', 'mercury.cmd')
    mkdirSync(dirname(elsewhere), { recursive: true })
    writeFileSync(elsewhere, '@echo off\r\n')
    const behind = ownCommand(script.roots, 'managed', () => elsewhere)
    check('and where another install\'s mercury.cmd comes first on PATH, the command shown is the whole command too', behind === whole, behind, shownHint)
    const exe = windowsHome('shown-exe-other')
    writeFileSync(exe.native, NOT_OURS)
    await settle(exe, 'held', starts, told())
    const exeWord = ownCommand(exe.roots, 'managed', () => exe.native)
    check('where cmd\'s word finds the mercury.exe in bin that is not Mercury\'s, the command shown is mercury.cmd', exeWord === 'mercury.cmd', exeWord, shownHint)
  }
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-native-stable-command: ALL HOLD' : `\nprove-native-stable-command: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
