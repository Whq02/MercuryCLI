#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { NODE_SUPPORT } from '../../src/platform/node-runtime/nodePolicy.ts'
import { uninstallLayout, writeShimSet, type LayoutRoots } from '../../src/platform/update-channel/installLayout.ts'
import { skipProof } from '../lib/captureDriver.ts'

if (process.platform === 'win32') {
  skipProof('git-bash-command', 'the stand-in node.exe is a shell script; on Windows the Git Bash command is driven by a real update')
}

const LAYOUT = resolve(import.meta.dir, '..', '..', 'src', 'platform', 'update-channel', 'installLayout.ts')
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'git-bash-command-')))
const VERSION = '9.9.9'
const EARLIER_WORD = 'mercury-managed-shim'
const EARLIER_GIT_BASH = `#!/bin/sh\n# ${EARLIER_WORD} v3 — the stable Mercury command.\nexit 9\n`
const EARLIER_CMD = `@echo off\r\nrem ${EARLIER_WORD} v3 — the stable Mercury command.\r\nexit /b 9\r\n`
const THE_USERS = '#!/bin/sh\necho the user wrote this\n'

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${!ok && detail ? ` — ${detail}` : ''}`)
}
const section = (title: string): void => console.log('\n' + '─'.repeat(76) + '\n' + title)

function standInNode(path: string, version: string): void {
  mkdirSync(resolve(path, '..'), { recursive: true })
  writeFileSync(path, `#!/bin/sh\nif [ "$1" = "-e" ]; then printf %s ${version}; exit 0; fi\nprintf 'started by Node ${version}\\n'\nfor given in "$@"; do printf '[%s]\\n' "$given"; done\nexit "\${STAND_IN_EXIT:-0}"\n`)
  chmodSync(path, 0o755)
}

function windowsHome(name: string): { roots: LayoutRoots; payload: string; gitBash: string; cmd: string; powershell: string; native: string } {
  const versionsDir = join(SCRATCH, name, 'versions')
  const binDir = join(SCRATCH, name, 'bin')
  const payload = join(versionsDir, VERSION)
  mkdirSync(payload, { recursive: true })
  mkdirSync(binDir, { recursive: true })
  writeFileSync(join(payload, 'mercury.cmd'), '@echo off\r\n')
  writeFileSync(join(payload, 'mercury.mjs'), '')
  writeFileSync(join(versionsDir, 'current.txt'), `${VERSION}\n`)
  const cmd = join(binDir, 'mercury.cmd')
  const gitBash = join(binDir, 'mercury')
  const powershell = join(binDir, 'mercury.ps1')
  const native = join(binDir, 'mercury.exe')
  return { roots: { versionsDir, binDir, shimPath: cmd, shimSetPaths: [cmd, gitBash, powershell, native], isWindows: true }, payload, gitBash, cmd, powershell, native }
}

const quiet = { readScriptPolicies: () => [], onNotice: () => {} }
const leftovers = (dir: string): string[] => readdirSync(dir).filter(name => name.includes('.tmp.') || /\.replaced(?:-\d+-[0-9a-f]+)?$/.test(name))

function start(home: ReturnType<typeof windowsHome>, args: string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  return spawnSync('/bin/sh', [home.gitBash, ...args], {
    encoding: 'utf8',
    input: '',
    timeout: 30_000,
    env: { PATH: '/usr/bin:/bin', HOME: join(SCRATCH, 'person'), MERCURY_VERSIONS_DIR: home.roots.versionsDir, ...env },
  })
}

try {
  section('§1 the Git Bash command starts the version\'s bundle on whichever Node the version folder carries')
  const runs = windowsHome('runs')
  writeShimSet(runs.roots, quiet)
  const text = readFileSync(runs.gitBash, 'utf8')
  const bundle = join(runs.payload, 'mercury.mjs')
  for (const carried of ['24.22.1', '26.14.0']) {
    standInNode(join(runs.payload, 'vendor', 'node', 'node.exe'), carried)
    const version = start(runs, ['--version'])
    check(
      `a version folder that carries Node ${carried}: mercury --version starts its bundle on that Node`,
      version.status === 0 && version.stdout === `started by Node ${carried}\n[--max-semi-space-size=32]\n[${bundle}]\n[--version]\n` && version.stderr === '',
      `exit ${version.status}: ${version.stdout}${version.stderr}`,
    )
  }
  const given = ['run', 'two words', '50%', 'this & that', 'a "quoted" word', 'line\nbreak']
  const passed = start(runs, given)
  check(
    'every argument reaches the bundle as it was typed (a space, a percent sign, an ampersand, a quote, a line break)',
    passed.status === 0 && passed.stdout === `started by Node 26.14.0\n[--max-semi-space-size=32]\n[${bundle}]\n${given.map(word => `[${word}]\n`).join('')}`,
    `exit ${passed.status}: ${passed.stdout}${passed.stderr}`,
  )
  const refused = start(runs, ['sessions', 'list'], { STAND_IN_EXIT: '7' })
  check('the bundle\'s exit code is the command\'s', refused.status === 7, `exit ${refused.status}: ${refused.stderr}`)
  const named = join(SCRATCH, 'named-node')
  standInNode(named, '31.0.0')
  const chosen = start(runs, ['--version'], { MERCURY_NODE: named })
  check('MERCURY_NODE names the Node to start, whatever its version', chosen.status === 0 && chosen.stdout.startsWith('started by Node 31.0.0\n'), `exit ${chosen.status}: ${chosen.stdout}${chosen.stderr}`)
  rmSync(join(runs.payload, 'vendor'), { recursive: true })
  mkdirSync(join(SCRATCH, 'no-programs'))
  const none = start(runs, ['--version'], { PATH: join(SCRATCH, 'no-programs') })
  check(
    'with no Node to start it says so and names no version of Node',
    none.status === 1 && none.stderr.includes('no usable Node runtime') && !/Node \d|\d+\.x\b|LTS|>=/.test(none.stderr),
    `exit ${none.status}: ${none.stderr}`,
  )
  check(
    'the file holds nothing about which Node a version needs',
    !text.includes(NODE_SUPPORT.range) && !text.includes(NODE_SUPPORT.label) && !text.includes(`${NODE_SUPPORT.major}.`) && !text.includes('process.versions'),
    text.split('\n').filter(line => line.includes(`${NODE_SUPPORT.major}.`) || line.includes('process.versions')).join(' | '),
  )

  section('§2 whose file it is')
  check(`the Git Bash command carries its own marker and not the word ${EARLIER_WORD}, by which an earlier release takes a command file for its own and replaces it`, text.includes('mercury-managed-command') && !text.includes(EARLIER_WORD))
  check(`mercury.cmd and mercury.ps1 carry ${EARLIER_WORD}`, readFileSync(runs.cmd, 'utf8').includes(EARLIER_WORD) && readFileSync(runs.powershell, 'utf8').includes(EARLIER_WORD))
  check('a version folder with no native launcher leaves mercury.exe unwritten and mercury.ps1 written', !existsSync(runs.native) && existsSync(runs.powershell))
  const owned = windowsHome('owned')
  writeFileSync(owned.gitBash, EARLIER_GIT_BASH)
  const taken = writeShimSet(owned.roots, quiet).members.find(member => member.path === owned.gitBash)
  check('a Git Bash command an earlier release wrote is replaced', taken?.state === 'written' && taken.replaced === 'managed-shim' && readFileSync(owned.gitBash, 'utf8') === text, JSON.stringify(taken))
  writeFileSync(owned.gitBash, THE_USERS)
  const left = writeShimSet(owned.roots, quiet).members.find(member => member.path === owned.gitBash)
  check('a file there that carries neither marker is left as found', left?.state === 'refused-foreign' && readFileSync(owned.gitBash, 'utf8') === THE_USERS, JSON.stringify(left))
  const removed = uninstallLayout(runs.roots, { runningFrom: join(SCRATCH, 'elsewhere') })
  check('an uninstall removes the Git Bash command with the other two', [runs.cmd, runs.gitBash, runs.powershell].every(path => removed.removedSetMembers.includes(path) && !existsSync(path)), JSON.stringify(removed.removedSetMembers))

  section('§3 a command file that a running shell holds open')
  const held = windowsHome('held')
  writeShimSet(held.roots, quiet)
  writeFileSync(held.gitBash, EARLIER_GIT_BASH)
  process.env.MERCURY_UPDATE_FAULT = 'shim-rename:4'
  const swapped = writeShimSet(held.roots, quiet).members.find(member => member.path === held.gitBash)
  delete process.env.MERCURY_UPDATE_FAULT
  check(
    'when every rename onto it is refused, the old file is moved aside, the new one takes its name, and nothing else is left in the folder',
    swapped?.state === 'written' && readFileSync(held.gitBash, 'utf8') === text && leftovers(held.roots.binDir).length === 0,
    `${JSON.stringify(swapped)} · left: ${leftovers(held.roots.binDir).join(', ')}`,
  )
  writeFileSync(`${held.gitBash}.replaced`, EARLIER_GIT_BASH)
  writeShimSet(held.roots, quiet)
  check('a moved-aside file that could not be removed then is removed by the next write', !existsSync(`${held.gitBash}.replaced`))
  const ended = `${held.gitBash}.replaced-${spawnSync(process.execPath, ['-e', '']).pid}-00ff00ff`
  writeFileSync(ended, EARLIER_GIT_BASH)
  writeShimSet(held.roots, quiet)
  check('an aside named for a process that has ended is removed by the next write', !existsSync(ended))

  section('§4 while an earlier release\'s updater runs its check of the version it has just switched to')
  const smoke = (home: ReturnType<typeof windowsHome>, roots: LayoutRoots): { status: number | null; stdout: string; stderr: string } =>
    spawnSync(process.execPath, ['-e', `const { settleActivationSmoke } = await import(${JSON.stringify(LAYOUT)}); settleActivationSmoke(${JSON.stringify(join(home.payload, 'mercury.mjs'))}, ${JSON.stringify(VERSION)}, ${JSON.stringify(roots)})`], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', MERCURY_VERSIONS_DIR: home.roots.versionsDir },
    })
  const seat = (home: ReturnType<typeof windowsHome>): void => {
    writeFileSync(home.cmd, EARLIER_CMD)
    writeFileSync(home.gitBash, EARLIER_GIT_BASH)
  }
  const lockedBy = (home: ReturnType<typeof windowsHome>, pid: number): void => {
    mkdirSync(join(home.roots.versionsDir, '.update.lock'), { recursive: true })
    writeFileSync(join(home.roots.versionsDir, '.update.lock', 'pid'), String(pid))
  }
  const updating = windowsHome('updating')
  seat(updating)
  lockedBy(updating, process.pid)
  const during = smoke(updating, updating.roots)
  check(
    'the version the updater has switched to writes the Git Bash command, leaves mercury.cmd to the updater, and prints nothing',
    during.status === 0 && during.stdout === '' && during.stderr === '' && readFileSync(updating.gitBash, 'utf8') === text && readFileSync(updating.cmd, 'utf8') === EARLIER_CMD && !existsSync(updating.powershell),
    `exit ${during.status}: ${during.stdout}${during.stderr}`,
  )
  const untouched = (name: string, arrange: (home: ReturnType<typeof windowsHome>) => void): boolean => {
    const home = windowsHome(name)
    seat(home)
    arrange(home)
    const ran = smoke(home, home.roots)
    return ran.status === 0 && ran.stdout === '' && ran.stderr === '' && readFileSync(home.gitBash, 'utf8') === EARLIER_GIT_BASH
  }
  check('with no update running, nothing is written', untouched('no-update', () => {}))
  check('when the update lock names a process that is not the one that started it, nothing is written', untouched('another-updater', home => lockedBy(home, 1)))
  check('when the pointer names another version, nothing is written', untouched('another-version', home => {
    lockedBy(home, process.pid)
    writeFileSync(join(home.roots.versionsDir, 'current.txt'), '9.9.8\n')
  }))
  const theirs = windowsHome('theirs')
  writeFileSync(theirs.gitBash, THE_USERS)
  lockedBy(theirs, process.pid)
  const kept = smoke(theirs, theirs.roots)
  check('a file there that carries neither marker is left as found', kept.status === 0 && kept.stdout === '' && kept.stderr === '' && readFileSync(theirs.gitBash, 'utf8') === THE_USERS, `exit ${kept.status}: ${kept.stdout}${kept.stderr}`)
  const posix = windowsHome('posix')
  lockedBy(posix, process.pid)
  writeFileSync(posix.gitBash, EARLIER_GIT_BASH)
  const elsewhere = smoke(posix, { versionsDir: posix.roots.versionsDir, binDir: posix.roots.binDir, shimPath: posix.gitBash, isWindows: false })
  check('on macOS and Linux the stable command is left to the updater', elsewhere.status === 0 && elsewhere.stdout === '' && elsewhere.stderr === '' && readFileSync(posix.gitBash, 'utf8') === EARLIER_GIT_BASH, `exit ${elsewhere.status}: ${elsewhere.stdout}${elsewhere.stderr}`)
} finally {
  removeScratch(SCRATCH)
}

console.log(failures === 0 ? '\nprove-git-bash-command: ALL HOLD' : `\nprove-git-bash-command: ${failures} FAIL`)
process.exit(failures === 0 ? 0 : 1)
