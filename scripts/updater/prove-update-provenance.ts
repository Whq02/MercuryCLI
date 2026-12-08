#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, dirname } from 'node:path'
import { IS_WIN, makeFixtures as mintFixtures, makePayload, spawnFixtureReleaseServer } from './journeyFixtures.js'
import { copyDistCli } from '../lib/copyDistChunks.ts'

const ROOT = join(import.meta.dir, '..', '..')
const DIST = process.env.MERCURY_JOURNEY_DIST ?? join(ROOT, 'dist', 'mercury.mjs')
if (!existsSync(DIST)) {
  console.log(`  [FAIL] the built bundle is absent (${DIST}) — run bun run build.ts first`)
  process.exit(1)
}
const RUNNING = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version

let failures = 0
const PROVENANCE_FAIL_HINT = 'change the update verb in src/commands/verbs/update.ts, the consent and run helpers in src/platform/update-channel/installerUpgrade.ts, or the install-provenance and command-on-path rows in src/platform/health/sections/identity.ts, whichever this check names'
const check = (name: string, cond: boolean, detail = ''): void => {
  const shown = cond ? '' : detail ? `${detail} | hint: ${PROVENANCE_FAIL_HINT}` : PROVENANCE_FAIL_HINT
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${shown ? ` — ${shown}` : ''}`)
  if (!cond) failures++
}
const section = (t: string): void => console.log(`\n${'─'.repeat(76)}\n${t}`)

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'updater provenance ')))
const home = join(scratch, 'home')
const configHome = join(home, '.mercury')
const versionsDir = join(scratch, 'versions')
const fixturesRoot = join(scratch, 'fixtures')
const tools = join(scratch, 'tools')
const otherBin = join(scratch, 'other-bin')
const serverLog = join(scratch, 'channel-requests.log')
const ghLog = join(scratch, 'gh-invocations.log')
for (const p of [home, configHome, versionsDir, fixturesRoot, tools, otherBin]) mkdirSync(p, { recursive: true })

const binDir = IS_WIN ? join(home, 'AppData', 'Local', 'Mercury', 'bin') : join(home, '.local', 'bin')
const shim = join(binDir, IS_WIN ? 'mercury.cmd' : 'mercury')
const scratchBase = resolve(scratch)
for (const p of [home, configHome, versionsDir, binDir, shim]) {
  const rel = relative(scratchBase, resolve(p))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    console.log(`  [FAIL] SAFETY: layout root escapes scratch: ${p}`)
    process.exit(1)
  }
}
check('every layout and home root lies under scratch', true)
const which = (globalThis as { Bun?: { which?: (command: string) => string | null } }).Bun?.which
if (!IS_WIN) {
  for (const name of ['node', 'tar', 'git', 'sh', 'uname', 'env']) {
    const found = which?.(name) ?? null
    if (found) symlinkSync(found, join(tools, name))
  }
}
const systemDirs = IS_WIN ? (process.env.PATH ?? '').split(';').filter(Boolean) : ['/usr/bin', '/bin']
const pathOf = (...front: string[]): string => [...front, tools, ...systemDirs].join(IS_WIN ? ';' : ':')

const FAKE_GH = join(ROOT, 'scripts', 'updater', 'fake-gh.mjs')
const V_OLD = '9.9.0-beta.1'
const V_NEW = '9.9.0'
const fixtures = mintFixtures(fixturesRoot, 'releases', [{ version: V_OLD }, { version: V_NEW }])
const server = await spawnFixtureReleaseServer({ fixtures, log: serverLog })

const userPathFile = join(scratch, 'user-path.json')
const userPathEnv = (path: string): Record<string, string> => {
  if (!IS_WIN) return {}
  writeFileSync(userPathFile, JSON.stringify({ kind: 'ExpandString', value: path }))
  return { MERCURY_USER_PATH_FILE: userPathFile }
}
const env = (path: string, extra: Record<string, string> = {}): Record<string, string> => {
  const out: Record<string, string> = {
    ...(IS_WIN ? (process.env as Record<string, string>) : {}),
    PATH: path,
    ...userPathEnv(path),
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    APPDATA: join(home, 'AppData', 'Roaming'),
    XDG_CONFIG_HOME: join(home, '.config'),
    SHELL: '/bin/zsh',
    MERCURY_CONFIG_DIR: configHome,
    MERCURY_VERSIONS_DIR: versionsDir,
    MERCURY_UPDATE_API_BASE_URL: server.url,
    MERCURY_GH_CMD: JSON.stringify(['node', FAKE_GH]),
    GH_SHIM_FIXTURES: fixtures,
    GH_SHIM_LOG: ghLog,
    MERCURY_CREDENTIAL_STORE: 'file',
    MERCURY_LOCAL_PROBE_TARGETS: 'none',
    BROWSER: '/usr/bin/true',
    CI: '1',
    TERM: 'dumb',
    ...extra,
  }
  delete out.MERCURY_HOME
  delete out.HOMEDRIVE
  delete out.HOMEPATH
  return out
}

const run = (bundle: string, args: string[], environment: Record<string, string>): { code: number; stdout: string; stderr: string; all: string } => {
  const r = spawnSync('node', [bundle, ...args], { encoding: 'utf8', timeout: 180_000, env: environment })
  const stdout = r.stdout ?? ''
  const stderr = r.stderr ?? ''
  return { code: r.status ?? -1, stdout, stderr, all: stdout + stderr }
}
const parse = (text: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
}
const requests = (): number => (existsSync(serverLog) ? readFileSync(serverLog, 'utf8').split('\n').filter(Boolean).length : 0)
const listing = (): string => (existsSync(versionsDir) ? readdirSync(versionsDir).sort().join(',') : '')
const pointer = (): string | null => (existsSync(join(versionsDir, 'current.txt')) ? readFileSync(join(versionsDir, 'current.txt'), 'utf8').trim() : null)
const seedInstalled = (version: string, opts: { realBundle?: boolean } = {}): string => {
  rmSync(versionsDir, { recursive: true, force: true })
  mkdirSync(versionsDir, { recursive: true })
  makePayload(join(versionsDir, version), version, opts.realBundle ? { bundlePath: DIST } : {})
  writeFileSync(join(versionsDir, 'current.txt'), `${version}\n`)
  return join(versionsDir, version, 'mercury.mjs')
}

const BREW_COMMAND = 'brew upgrade Whq02/mercury/mercury'
const NPM_COMMAND = 'npm update -g mercury-tech-cli'
const consentQuestion = (name: string, command: string): string => `This Mercury was installed by ${name}. Run \`${command}\` now? [y/N] `
const declined = (command: string): string => `update not run — answer y to run \`${command}\`, or run \`mercury update --yes\``

section('§1 A HOMEBREW KEG — the update verb asks before it runs brew, declines on no answer, and never reads the channel for it')
const keg = join(scratch, 'homebrew', 'Cellar', 'mercury', '1.0.0-beta.4')
const libexec = join(keg, 'libexec')
makePayload(libexec, '1.0.0-beta.4', { bundlePath: DIST })
const kegBundle = join(libexec, 'mercury.mjs')
seedInstalled(V_NEW)
{
  const before = listing()
  const pointerBefore = pointer()
  const r = run(kegBundle, ['update'], env(pathOf()))
  check('the bare update with no answer on stdin exits 1', r.code === 1, r.all.slice(0, 300))
  check(
    'it asks the consent question naming Homebrew and the brew command, and with no answer says the update was not run and the install unchanged',
    r.stderr.includes(consentQuestion('Homebrew', BREW_COMMAND)) &&
      r.stderr.includes(declined(BREW_COMMAND)) &&
      r.stderr.includes('the active installation was not changed'),
    r.stderr.slice(0, 400),
  )
  check('no request reached the release server and gh was never called', requests() === 0 && !existsSync(ghLog), `requests=${requests()}`)
  check('the versions layout and the stable command path are untouched', listing() === before && pointer() === pointerBefore && !existsSync(shim))
  const a = run(kegBundle, ['update', '--allow-unsigned'], env(pathOf()))
  check('--allow-unsigned changes nothing about it', a.code === 1 && a.stderr.includes(consentQuestion('Homebrew', BREW_COMMAND)) && requests() === 0, a.stderr.slice(0, 200))
  const j = run(kegBundle, ['update', '--json'], env(pathOf()))
  const record = parse(j.stdout)
  const jp = record?.provenance as { kind?: string; updateCommand?: string } | undefined
  check(
    '--json without --yes: refused at stage consent naming --yes, carrying the provenance record',
    j.code === 1 && record?.state === 'refused' && record?.stage === 'consent' && String(record?.remedy).includes('mercury update --yes') && jp?.kind === 'homebrew' && jp?.updateCommand === BREW_COMMAND,
    j.stdout.slice(0, 300),
  )
  const rb = run(kegBundle, ['update', '--rollback'], env(pathOf()))
  check(
    '--rollback declines with the same fact and the pointer stays',
    rb.code === 1 &&
      rb.stderr.includes('rollback refused: this Mercury was installed by Homebrew; `mercury update --rollback` manages installs made by `mercury install` or the install script') &&
      rb.stderr.includes(`  Homebrew manages this install's versions; \`mercury update\` runs \`${BREW_COMMAND}\``) &&
      pointer() === pointerBefore,
    rb.stderr.slice(0, 300),
  )
  const c = run(kegBundle, ['update', '--check'], env(pathOf()))
  check(
    '--check still reads the channel and compares the running version, not the pointer of the layout beside it',
    c.code === 0 && c.stdout.includes(`update available: v${V_NEW} (installed: ${RUNNING})`) && requests() > 0,
    c.all.slice(0, 300),
  )
  check(
    '--check ends on the road: `mercury update` runs the brew command',
    c.stdout.trim().endsWith(`this Mercury was installed by Homebrew; \`mercury update\` runs \`${BREW_COMMAND}\``) && !c.stdout.includes('run `mercury update` to install it'),
    c.stdout.slice(-200),
  )
  const s = run(kegBundle, ['update', '--status'], env(pathOf()))
  check(
    '--status names the provenance beside the running and the installed version',
    s.code === 0 &&
      s.stdout.includes(`this Mercury:      installed by Homebrew at ${libexec} — \`mercury update\` runs \`${BREW_COMMAND}\``) &&
      s.stdout.includes(`running version:   ${RUNNING}`) &&
      s.stdout.includes(`installed version: ${V_NEW}`),
    s.stdout.slice(0, 700),
  )
  const sj = run(kegBundle, ['update', '--status', '--json'], env(pathOf()))
  const sp = parse(sj.stdout)?.provenance as { kind?: string; updateCommand?: string } | undefined
  check('--status --json carries the provenance record', sj.code === 0 && sp?.kind === 'homebrew' && sp?.updateCommand === BREW_COMMAND, sj.stdout.slice(0, 200))
}

section('§2 THE NPM PACKAGE — the same question, naming npm')
const pkg = join(scratch, 'npm', 'lib', 'node_modules', 'mercury-tech-cli')
mkdirSync(pkg, { recursive: true })
copyDistCli(dirname(DIST), pkg)
{
  const requestsBefore = requests()
  const r = run(join(pkg, 'mercury.mjs'), ['update'], env(pathOf()))
  check(
    'the bare update with no answer exits 1 after asking about npm and its command',
    r.code === 1 && r.stderr.includes(consentQuestion('npm', NPM_COMMAND)) && r.stderr.includes(declined(NPM_COMMAND)),
    r.stderr.slice(0, 300),
  )
  check('no request reached the release server', requests() === requestsBefore)
  const c = run(join(pkg, 'mercury.mjs'), ['update', '--check'], env(pathOf()))
  check('--check ends on the road: `mercury update` runs the npm command', c.code === 0 && c.stdout.trim().endsWith(`this Mercury was installed by npm; \`mercury update\` runs \`${NPM_COMMAND}\``), c.stdout.slice(-200))
}

section('§2b THE INSTALLER ROADS END LIKE EVERY OTHER — after the installer ran, the daemon line and the open-windows line close the road, and --json carries both')
const stubBin = join(scratch, 'installer-bin')
mkdirSync(stubBin, { recursive: true })
const V_INSTALLER = '9.9.0-beta.7'
const writeStub = (name: string, body: string): void => {
  const file = join(stubBin, IS_WIN ? `${name}.cmd` : name)
  writeFileSync(file, IS_WIN ? `@echo off\r\n${body.replace(/\n/g, '\r\n')}` : `#!/bin/sh\n${body}`)
  if (!IS_WIN) chmodSync(file, 0o755)
}
const stubMercury = (version: string): void => writeStub('mercury', IS_WIN ? `echo ${version}\r\n` : `echo "${version}"\n`)
writeStub('brew', IS_WIN ? 'exit /b 0\r\n' : 'exit 0\n')
writeStub('npm', IS_WIN ? 'exit /b 0\r\n' : 'exit 0\n')
const installerDaemonLast = (to: string): string => `background daemon: none running in this home — the next session here starts one on v${to}`
const openWindowsLine = 'any Mercury window still open keeps working on the version it started with until it is closed and opened again'
const endsLikeEveryRoad = (label: string, bundle: string, installerName: string, command: string): void => {
  rmSync(versionsDir, { recursive: true, force: true })
  mkdirSync(versionsDir, { recursive: true })
  stubMercury(V_INSTALLER)
  const r = run(bundle, ['update', '--yes'], env(pathOf(stubBin)))
  const lines = r.stdout.trim().split('\n').map(l => l.trim())
  check(
    `${label}: the installer ran and the road ends with the daemon line and then the open-windows line`,
    r.code === 0 && lines[0] === `updated: ${RUNNING} → ${V_INSTALLER} (${installerName}: \`${command}\`)` && lines[lines.length - 2] === installerDaemonLast(V_INSTALLER) && lines[lines.length - 1] === openWindowsLine,
    r.all.slice(0, 700),
  )
  const j = run(bundle, ['update', '--yes', '--json'], env(pathOf(stubBin)))
  const record = parse(j.stdout)
  const daemon = record?.daemon as { state?: string; line?: string } | undefined
  check(
    `${label}: --json carries the daemon record and the open-windows sentence beside installer-ran`,
    j.code === 0 && record?.state === 'installer-ran' && record?.to === V_INSTALLER && daemon?.state === 'absent' && daemon?.line === installerDaemonLast(V_INSTALLER) && record?.openWindows === openWindowsLine,
    j.stdout.slice(0, 700),
  )
  stubMercury(RUNNING)
  const same = run(bundle, ['update', '--yes'], env(pathOf(stubBin)))
  const sameLines = same.stdout.trim().split('\n').map(l => l.trim())
  check(
    `${label}: when the package has not moved, the daemon line still closes the road and no window is told to reopen`,
    same.code === 0 && sameLines[0] === `Mercury is still ${RUNNING} after \`${command}\` — ${installerName}'s package has not moved past it yet` && sameLines[sameLines.length - 1] === installerDaemonLast(RUNNING) && !same.stdout.includes('until it is closed and opened again'),
    same.all.slice(0, 700),
  )
  const sameJson = run(bundle, ['update', '--yes', '--json'], env(pathOf(stubBin)))
  const sameRecord = parse(sameJson.stdout)
  check(`${label}: --json for the unmoved package carries the daemon record and no openWindows`, sameJson.code === 0 && (sameRecord?.daemon as { line?: string } | undefined)?.line === installerDaemonLast(RUNNING) && !('openWindows' in (sameRecord ?? {})), sameJson.stdout.slice(0, 500))
}
endsLikeEveryRoad('Homebrew', kegBundle, 'Homebrew', BREW_COMMAND)
endsLikeEveryRoad('npm', join(pkg, 'mercury.mjs'), 'npm', NPM_COMMAND)

section('§3 A VERSIONS-ROOT INSTALL — still updates; the `mercury` the shell runs is named when it is not the stable command')
const foreignMercury = join(otherBin, IS_WIN ? 'mercury.cmd' : 'mercury')
writeFileSync(foreignMercury, IS_WIN ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n')
if (!IS_WIN) chmodSync(foreignMercury, 0o755)
const exportLine = 'export PATH="$HOME/.local/bin:$PATH"'
const aheadFix = IS_WIN
  ? `put ${binDir} ahead of it in your user PATH (Settings › System › Advanced system settings › Environment Variables › User variables › Path)`
  : `put ${binDir} ahead of it on PATH — in this terminal: ${exportLine}`
const onFix = `put ${binDir} on PATH — in this terminal: ${exportLine}`
const seedForUpdate = (): string => {
  const bundle = seedInstalled(V_OLD, { realBundle: true })
  rmSync(binDir, { recursive: true, force: true })
  return bundle
}
{
  const bundle = seedForUpdate()
  const r = run(bundle, ['update', '--allow-unsigned'], env(pathOf(binDir)))
  check('(a) the stable command first on PATH: the update lands', r.code === 0 && r.stdout.includes(`updated: ${V_OLD} → ${V_NEW}`) && pointer() === V_NEW && existsSync(shim), r.all.slice(0, 500))
  check('(a) and nothing is said about the `mercury` the shell runs', !r.stdout.includes('your shell runs') && !r.stdout.includes('is on your PATH'), r.stdout)
}
const daemonLast = `background daemon: none running in this home — the next session here starts one on v${V_NEW}`
{
  const bundle = seedForUpdate()
  const r = run(bundle, ['update', '--allow-unsigned'], env(pathOf(otherBin, binDir)))
  const lines = r.stdout.trim().split('\n').map(l => l.trim())
  const last = lines.slice(-4, -2)
  check(
    '(b) another `mercury` ahead of it: the update lands, the two lines above the daemon line name both paths and the fix, the daemon line says what the background daemon did, and the last line says that open windows keep working on the old build until reopened',
    r.code === 0 && pointer() === V_NEW && last[0] === `the \`mercury\` your shell runs is ${foreignMercury}; the updated one is ${shim}` && last[1] === aheadFix && lines[lines.length - 2] === daemonLast && lines[lines.length - 1] === openWindowsLine,
    r.all.slice(0, 900),
  )
}
if (IS_WIN) {
  console.log('  · (c) skipped on this platform: a PATH carrying no `mercury` at all cannot be built from a scratch tools folder here')
} else {
  const bundle = seedForUpdate()
  const r = run(bundle, ['update', '--allow-unsigned'], env(pathOf()))
  const lines = r.stdout.trim().split('\n').map(l => l.trim())
  const last = lines.slice(-4, -2)
  check(
    '(c) no `mercury` on PATH at all: the update lands, the two lines above the daemon line say so with the fix, the daemon line says what the background daemon did, and the last line says that open windows keep working on the old build until reopened',
    r.code === 0 && pointer() === V_NEW && last[0] === `no \`mercury\` is on your PATH; the updated one is ${shim}` && last[1] === onFix && lines[lines.length - 2] === daemonLast && lines[lines.length - 1] === openWindowsLine,
    r.all.slice(0, 900),
  )
}
{
  const bundle = seedForUpdate()
  const r = run(bundle, ['update', '--allow-unsigned', '--json'], env(pathOf(otherBin, binDir)))
  const record = parse(r.stdout)
  const found = record?.commandOnPath as { state?: string; resolved?: string } | undefined
  check('(d) --json carries the shell\'s command beside the update record', r.code === 0 && record?.state === 'updated' && found?.state === 'other' && found?.resolved === foreignMercury, r.stdout.slice(0, 300))
}

{
  const bundle = seedForUpdate()
  const r = run(bundle, ['update', '--allow-unsigned'], env(pathOf(binDir, otherBin)))
  check('(e) the stable command absent before the update and another `mercury` later on PATH: after the update writes the stable command first, nothing is said about the `mercury` the shell runs (the lookup is fresh, never the cached hit from before the update)', r.code === 0 && pointer() === V_NEW && existsSync(shim) && !r.stdout.includes('your shell runs') && !r.stdout.includes('is on your PATH'), r.all.slice(0, 600))
}
{
  const bundle = seedInstalled(V_NEW, { realBundle: true })
  const shadowed = [`the \`mercury\` your shell runs is ${foreignMercury}; the stable command is ${shim}`, aheadFix]
  const r = run(bundle, ['update', '--allow-unsigned'], env(pathOf(otherBin, binDir)))
  const lines = r.stdout.trim().split('\n').map(l => l.trim())
  check(
    '(f) already current with another `mercury` ahead of the stable command: the update says it is current, and under that line names both paths and the fix, as it does after an update',
    r.code === 0 && pointer() === V_NEW && existsSync(shim) && lines[0]!.startsWith(`Mercury is current: ${V_NEW} `) && lines[1] === shadowed[0] && lines[2] === shadowed[1],
    r.all.slice(0, 900),
  )
  const first = run(bundle, ['update', '--allow-unsigned'], env(pathOf(binDir, otherBin)))
  check('(f) current and the stable command first on PATH: nothing is said about the `mercury` the shell runs', first.code === 0 && first.stdout.includes(`Mercury is current: ${V_NEW} `) && !first.stdout.includes('your shell runs'), first.all.slice(0, 500))
  const checked = run(bundle, ['update', '--check'], env(pathOf(otherBin, binDir)))
  const checkedLines = checked.stdout.trim().split('\n').map(l => l.trim())
  check('(g) --check on a current install with another `mercury` ahead: the same two lines under the answer', checked.code === 0 && checkedLines[0]!.startsWith(`Mercury is current: ${V_NEW} `) && checkedLines[1] === shadowed[0] && checkedLines[2] === shadowed[1], checked.all.slice(0, 700))
  const record = parse(run(bundle, ['update', '--check', '--json'], env(pathOf(otherBin, binDir))).stdout)
  const found = record?.commandOnPath as { state?: string; resolved?: string } | undefined
  check("(g) --check --json carries the shell's command beside the answer", record?.state === 'current' && found?.state === 'other' && found?.resolved === foreignMercury, JSON.stringify(record).slice(0, 300))
  const older = seedInstalled(V_OLD, { realBundle: true })
  const behind = run(older, ['update', '--check'], env(pathOf(otherBin, binDir)))
  check('(g) --check that finds an update, with another `mercury` ahead: the two lines stand above the line that says what to run', behind.code === 0 && behind.stdout.includes(`update available: v${V_NEW} (installed: ${V_OLD})`) && behind.stdout.includes(`\n  ${shadowed[0]}\n  ${shadowed[1]}\nrun \`mercury update\` to install it`), behind.all.slice(0, 900))
  const calm = run(older, ['update', '--check'], env(pathOf(binDir, otherBin)))
  check('(g) --check with the stable command first on PATH says nothing about the `mercury` the shell runs', calm.code === 0 && calm.stdout.includes('update available:') && !calm.stdout.includes('your shell runs'), calm.all.slice(0, 500))
}

section('§4 THE HEALTH — the provenance row names the updating tool; the command-on-path row says whether the shell runs the stable command')
const healthRow = (bundle: string, id: string, environment: Record<string, string>): { status?: string; evidence?: string; fix?: string } | null => {
  const r = spawnSync('node', [bundle, 'health', '--only', id, '--json'], { encoding: 'utf8', timeout: 180_000, env: environment })
  const cert = parse(r.stdout ?? '') as { sections?: Array<{ checks: Array<{ id: string; status: string; evidence: string; fix?: string }> }> } | null
  return cert?.sections?.flatMap(s => s.checks).find(c => c.id === id) ?? null
}
{
  const row = healthRow(kegBundle, 'install-provenance', env(pathOf()))
  check(
    "a Homebrew install's provenance row says homebrew and names `mercury update` as the road that runs the brew command",
    row?.status === 'ok' && (row?.evidence ?? '').startsWith('homebrew ') && (row?.evidence ?? '').includes('update with `mercury update`') && (row?.evidence ?? '').includes(`it runs \`${BREW_COMMAND}\` after asking`),
    JSON.stringify(row),
  )
  const onPath = healthRow(kegBundle, 'command-on-path', env(pathOf(otherBin)))
  check(
    "its command-on-path row is an observation naming the shell's `mercury` and where this Mercury runs from",
    onPath?.status === 'info' && onPath?.evidence === `the \`mercury\` your shell runs is ${foreignMercury}; this Mercury runs from ${libexec}`,
    JSON.stringify(onPath),
  )
}
{
  const bundle = join(versionsDir, V_OLD, 'mercury.mjs')
  const ok = healthRow(bundle, 'command-on-path', env(pathOf(binDir)))
  check('a versions-root install whose shell runs the stable command: ok', ok?.status === 'ok' && ok?.evidence === `the \`mercury\` your shell runs is the stable command ${shim}`, JSON.stringify(ok))
  const warn = healthRow(bundle, 'command-on-path', env(pathOf(otherBin, binDir)))
  check(
    'another `mercury` ahead of the stable command: warn, both paths, the fix',
    warn?.status === 'warn' && warn?.evidence === `the \`mercury\` your shell runs is ${foreignMercury}; the stable command is ${shim}` && warn?.fix === aheadFix,
    JSON.stringify(warn),
  )
  if (!IS_WIN) {
    const absent = healthRow(bundle, 'command-on-path', env(pathOf()))
    check('no `mercury` on PATH: warn with the fix', absent?.status === 'warn' && absent?.evidence === `no \`mercury\` is on your PATH; the stable command is ${shim}` && absent?.fix === onFix, JSON.stringify(absent))
  }
}
{
  const built = /^homebrew (\S+)/.exec(healthRow(kegBundle, 'install-provenance', env(pathOf()))?.evidence ?? '')?.[1] ?? ''
  seedInstalled(V_NEW)
  const beside = healthRow(kegBundle, 'command-on-path', env(pathOf(binDir)))
  check(
    'a Homebrew install whose shell runs the stable command of a managed install as new as it or newer: an observation, as before',
    beside?.status === 'info' && beside?.evidence === `the \`mercury\` your shell runs is ${shim} — the stable command of the managed install (${V_NEW}); this Mercury runs from ${libexec}`,
    JSON.stringify(beside),
  )
  seedInstalled('0.0.1')
  const stale = healthRow(kegBundle, 'command-on-path', env(pathOf(binDir)))
  check(
    'the same install behind the stable command of an older managed install, the stale shim ahead on PATH: warn, naming the command the shell runs, both versions, where this Mercury runs from, and the two ways out',
    built !== '' && stale?.status === 'warn' && stale?.evidence === `the \`mercury\` your shell runs is ${shim} — the stable command of the managed install (0.0.1), older than this Mercury (${built}), which runs from ${libexec}` && stale?.fix === 'run `mercury update` to bring that install up to date, or `mercury install --uninstall` to remove it',
    JSON.stringify(stale),
  )
  const aside = healthRow(kegBundle, 'command-on-path', env(pathOf(otherBin, binDir)))
  check('with another `mercury` ahead of that stale shim the row stays the observation it was: the stale one is not what the shell runs', aside?.status === 'info' && aside?.evidence === `the \`mercury\` your shell runs is ${foreignMercury}; this Mercury runs from ${libexec}`, JSON.stringify(aside))
}

await server.close()
rmSync(scratch, { recursive: true, force: true })
console.log(failures === 0 ? '\nprove-update-provenance: all green' : `\nprove-update-provenance: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
