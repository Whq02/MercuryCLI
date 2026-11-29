#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIXTURE_API_KEY } from '../lib/firstRunSeed.ts'
import { handoffTurn, startFixtureApi, type ScriptedTurn } from '../lib/fixtureApi.ts'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'

const SCENES = ['saved', 'restart', 'doors', 'declined', 'halfway', 'reader', 'strange', 'none'] as const
const MODES = ['default', 'implement', 'apollo'] as const
const ROW = 'MERCURY_SKIP_PERMISSIONS'
const [mode, userHome = '', ...rest] = process.argv.slice(2)

if (mode === undefined) {
  if (process.platform === 'win32') {
    console.log('prove-profile-saved-mode: [SKIP] the scenes stage the POSIX source deploy')
    process.exit(0)
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'profile-saved-mode-')))
  let worst = 0
  try {
    for (const scene of SCENES) {
      const home = join(scratch, scene)
      mkdirSync(home)
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, MERCURY_CREDENTIAL_STORE: 'file' }
      for (const name of ['MERCURY_HOME', 'MERCURY_DAEMON_DIR', 'MERCURY_BOOT_ENV_APPLIED', ROW]) delete env[name]
      const child = spawnSync(process.execPath, [import.meta.path, scene, home], { stdio: 'inherit', env })
      if (child.status !== 0) worst = 1
    }
  } finally {
    removeScratch(scratch)
  }
  process.exit(worst)
}

if (userHome === '' || homedir() !== userHome) {
  console.error(`prove-profile-saved-mode: SAFETY: the scratch HOME ${userHome} was not in place before this process started (the home is ${homedir()}); nothing was run`)
  process.exit(1)
}
const first = join(userHome, '.mercury')
const second = `${first}2`
const third = `${first}3`

if (mode === '--as') {
  const [home = '', op = '', value = '', door = 'terminal', own = ''] = rest
  process.env.MERCURY_CONFIG_DIR = home
  if (door === 'demo') process.env.MERCURY_DEMO = '1'
  if (door === 'test') process.env.NODE_ENV = 'test'
  if (own === 'env') process.env[ROW] = '1'
  Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  const { STARTUP_MENU, applyBootMenuEnv, applyLiveBootMenuEnv, readBootEnvChoicesStrict, writeBootEnvChoice } = await import('../../src/platform/substrate/startupMenu.ts')
  const { hasSkipSovereignConsentPrompt, updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
  const { savedPermissionModeCandidate } = await import('../../src/permissions/rules/permissionSetup.ts')
  const { modeBypassesPermissions } = await import('../../src/permissions/rules/permissionMode.ts')
  const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
  const { resolvePermissions } = await import('../../src/boot/main/sessionChoices.ts')
  enableConfigs()
  const picked = MODES.find(name => name === value)
  if (op === 'row') writeBootEnvChoice(ROW, value === '' ? null : value)
  if (op === 'mode' && picked !== undefined) updateSettingsForSource('userSettings', { guardrails: { mode: picked } })
  if (op === 'consent') updateSettingsForSource('userSettings', { guardrails: { sovereignConsentSeen: true } })
  const saved = readBootEnvChoicesStrict()
  applyBootMenuEnv()
  const other = STARTUP_MENU.find(row => row.env !== ROW && row.kind === 'toggle')
  if (own === 'live' && other !== undefined) {
    writeBootEnvChoice(other.env, other.options[0] ?? null)
    applyLiveBootMenuEnv()
  }
  setIsInteractive(door !== 'pipe')
  const start = (await resolvePermissions(own === 'flag' ? { sovereign: true } : own === 'mode' ? { mode: 'sovereign' } : {})).permissionMode
  console.log(JSON.stringify({ row: saved.ok ? saved.env[ROW] ?? null : 'unread', mode: savedPermissionModeCandidate() ?? null, start, asks: door === 'terminal' && modeBypassesPermissions(start) && !hasSkipSovereignConsentPrompt() }))
  process.exit(0)
}

if (mode === '--computer') {
  const [home = ''] = rest
  process.env.MERCURY_CONFIG_DIR = home
  Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  const { applyBootMenuEnv } = await import('../../src/platform/substrate/startupMenu.ts')
  const { computerAccessWords } = await import('../../src/integrations/desktop/computerAccess.ts')
  enableConfigs()
  applyBootMenuEnv()
  console.log(computerAccessWords())
  process.exit(0)
}

if (mode === '--cycle') {
  const [home = ''] = rest
  process.env.MERCURY_CONFIG_DIR = home
  Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  const { applyBootMenuEnv } = await import('../../src/platform/substrate/startupMenu.ts')
  const { cyclePermissionMode } = await import('../../src/permissions/rules/getNextPermissionMode.ts')
  const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
  const { resolvePermissions } = await import('../../src/boot/main/sessionChoices.ts')
  enableConfigs()
  applyBootMenuEnv()
  setIsInteractive(true)
  let context = (await resolvePermissions({})).toolPermissionContext
  const walked: string[] = [context.mode]
  for (let press = 0; press < 6; press++) {
    const step = cyclePermissionMode(context)
    context = { ...step.context, mode: step.nextMode }
    walked.push(step.nextMode)
  }
  console.log(JSON.stringify(walked))
  process.exit(0)
}

if (mode === '--answer') {
  const [home = '', key = '', armed = ''] = rest
  process.env.MERCURY_CONFIG_DIR = home
  if (armed === 'env') process.env[ROW] = '1'
  Object.assign(globalThis, { MACRO: { VERSION: '1.0.0' } })
  const React = await import('react')
  const { KEY, mountOffscreen, waitFor } = await import('../lib/settingsPopupHarness.ts')
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  const { applyBootMenuEnv } = await import('../../src/platform/substrate/startupMenu.ts')
  const { AppStateProvider } = await import('../../src/screen/app-state/AppState.tsx')
  const { ThemeProvider } = await import('../../src/screen/theme/ThemeProvider.tsx')
  const { KeybindingSetup } = await import('../../src/screen/keys/KeybindingProviderSetup.tsx')
  const { SovereignModeDialog } = await import('../../src/boot/first-run/SovereignModeDialog.tsx')
  enableConfigs()
  applyBootMenuEnv()
  const h = React.createElement
  const view = await mountOffscreen(h(AppStateProvider, null, h(ThemeProvider, null, h(KeybindingSetup, null, h(SovereignModeDialog, { onAccept: () => process.exit(0) })))), 100, 24)
  if (!(await waitFor(() => view.screen().includes('1. No, exit'), 10_000))) process.exit(70)
  if (key === 'yes') {
    view.push(KEY.down)
    if (!(await waitFor(() => /❯ 2\. Yes, I accept/.test(view.screen()), 10_000))) process.exit(72)
  }
  view.push(key === 'esc' ? KEY.esc : KEY.enter)
  await new Promise(done => setTimeout(done, 30_000))
  process.exit(71)
}

process.env.MERCURY_CONFIG_DIR = first
const staged = stageInstall('source', userHome)
process.argv[1] = staged.bundle
const { createProfile, removeProfile } = await import('../../src/platform/profiles/profiles.ts')
const { flagEnv } = await import('../../src/platform/substrate/flagRegistry.ts')
const { bootEnvPath, readBootEnvChoicesStrict, writeBootEnvChoice } = await import('../../src/platform/substrate/startupMenu.ts')

let failures = 0
const FIX_CREATE = "fix createProfile in src/platform/profiles/profiles.ts: a home it makes takes Profile 1's saved Sovereign row (boot-env.json, by writeBootEnvChoice) and its guardrails.mode (settings.json), and nothing else of either file; a home that stood before is left as it is"
const FIX_ARMS = "fix resolvePermissions in src/boot/main/sessionChoices.ts and the two readers that say it (src/integrations/desktop/computerAccess.ts, src/platform/health/sections/crew/crewmates.ts): a saved Sovereign row arms every start but mercury run, whether or not the launch warning was answered in that home, as on the released 1.1.1; nothing reads the consent record to arm"
const FIX_RESTART = "a mode saved in a profile's own home is read at that profile's next start: the Sovereign row by applyBootMenuEnv (src/platform/substrate/startupMenu.ts) from its boot-env.json, the default mode by savedPermissionModeCandidate (src/permissions/rules/permissionSetup.ts) from its settings.json, and resolvePermissions (src/boot/main/sessionChoices.ts) starts from both; cyclePermissionMode (src/permissions/rules/getNextPermissionMode.ts) moves the running session and writes neither file"
const FIX_DECLINE = "fix the No branch of src/boot/first-run/SovereignModeDialog.tsx: No, exit ends the process with code 1 and writes nothing, as on the released 1.1.1; the saved row stands and the warning is shown again at the next start in a terminal"
const check = (label: string, ok: boolean, detail = '', fix = FIX_CREATE): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — ${fix}`}`)
}
const show = (value: unknown): string => JSON.stringify(value)
type Seen = { row: string | null; mode: string | null; start: string; asks: boolean }
type Door = 'terminal' | 'pipe' | 'demo' | 'test'
const as = (home: string, op = '', value = '', door: Door = 'terminal', own = ''): Seen => {
  const ran = spawnSync(process.execPath, [import.meta.path, '--as', userHome, home, op, value, door, own], { encoding: 'utf8', env: process.env, timeout: 120_000 })
  if (ran.status !== 0) throw new Error(`the profile at ${home} could not be read: ${ran.stderr.slice(-400)}`)
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '{}') as Seen
}
const quiet = (home: string): Seen[] => [as(home, '', '', 'pipe'), as(home, '', '', 'demo'), as(home, '', '', 'test')]
const cycle = (home: string): string[] => {
  const ran = spawnSync(process.execPath, [import.meta.path, '--cycle', userHome, home], { encoding: 'utf8', env: process.env, timeout: 120_000 })
  if (ran.status !== 0) throw new Error(`the mode cycle of the profile at ${home} could not be walked: ${ran.stderr.slice(-400)}`)
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '[]') as string[]
}
const computer = (home: string): string => spawnSync(process.execPath, [import.meta.path, '--computer', userHome, home], { encoding: 'utf8', env: process.env, timeout: 120_000 }).stdout.trim().split('\n').at(-1) ?? ''
const FULL = 'access full (by sovereign mode)'
const posture = (word: string): string => {
  const ran = spawnSync(join(staged.bin, word), ['health', '--json'], { encoding: 'utf8', env: staged.env, cwd: userHome, timeout: 120_000 })
  const sections = ran.status === 0 ? (JSON.parse(ran.stdout) as { sections: Array<{ checks: Array<{ id: string; evidence?: string }> }> }).sections : []
  return sections.flatMap(section => section.checks).find(row => row.id === 'permission-posture')?.evidence ?? `exit ${ran.status}: ${ran.stderr.slice(-200)}`
}
const answer = (home: string, key: 'no' | 'esc' | 'yes', armed = ''): number | null =>
  spawnSync(process.execPath, [import.meta.path, '--answer', userHome, home, key, armed], { encoding: 'utf8', env: process.env, timeout: 120_000 }).status
const savedRows = (home: string): Record<string, string> => {
  const read = readBootEnvChoicesStrict(bootEnvPath(home))
  return read.ok ? read.env : { unread: read.reason }
}
const madeFiles = (home: string): string => show(readdirSync(home).sort())
const facts = (home: string): string => show(['boot-env.json', 'settings.json'].map(name => (existsSync(join(home, name)) ? readFileSync(join(home, name), 'utf8') : null)))
const ARMED = "sovereign mode is armed by the Boot Menu's Sovereign mode row"
const OFF = 'sovereign mode off'

if (mode === 'none') {
  console.log('── Profile 1 has saved no mode: a new profile starts Default ──')
  const before = as(first)
  const made = createProfile()
  check('create answers profile 2', made.ok && made.profile.home === second, show(made))
  check('nothing is copied into its home', madeFiles(second) === show(['profile.json']), madeFiles(second))
  const seen = as(second)
  check('started as that profile, the boot applies no saved row and the session starts Default, as Profile 1 does', show(seen) === show({ row: null, mode: null, start: 'default', asks: false }) && show(before) === show(seen), show([before, seen]))
  const read = posture('mercury2')
  check('mercury2 health reads sovereign mode off', read.startsWith(OFF), read)
  const code = answer(second, 'no', 'env')
  check('a start armed by the environment alone, answered No, exits with code 1 and writes no saved row and no settings', code === 1 && !existsSync(bootEnvPath(second)) && !existsSync(join(second, 'settings.json')), show([code, madeFiles(second)]), FIX_DECLINE)
}

if (mode === 'declined') {
  console.log('── No, exit at the launch warning changes nothing: the row stands, as on the released 1.1.1; Esc the same ──')
  const one = as(first, 'row', '1')
  check('Profile 1 has the row saved and has not answered the warning (the scene stands)', show(one) === show({ row: '1', mode: null, start: 'sovereign', asks: true }), show(one))
  const made = [createProfile(), createProfile()]
  check('two profiles are made, each with the row and each shown the warning', made.every(each => each.ok) && [second, third].every(home => show(as(home)) === show(one)), show([made, as(second), as(third)]))
  const doorsBefore = show(quiet(second))
  const firstFacts = facts(first)
  const secondSaved = readFileSync(bootEnvPath(second), 'utf8')
  const marker = readFileSync(join(second, 'profile.json'), 'utf8')
  const declined = answer(second, 'no')
  const secondNames = madeFiles(second)
  check('profile 2 answers No: the process exits with code 1', declined === 1, String(declined), FIX_DECLINE)
  check('its saved row stands: its boot-env.json byte for byte, read on by the menu\'s own reader', readFileSync(bootEnvPath(second), 'utf8') === secondSaved && flagEnv(ROW, savedRows(second)) === '1', show(savedRows(second)), FIX_DECLINE)
  check('nothing else of that home moved: its marker byte for byte, no settings file written', readFileSync(join(second, 'profile.json'), 'utf8') === marker && !existsSync(join(second, 'settings.json')), secondNames, FIX_DECLINE)
  const next = as(second)
  check('its next start in a terminal is sovereign and is shown the warning again', show(next) === show(one), show(next), FIX_DECLINE)
  const doorsAfter = quiet(second)
  check('a prompt with no terminal, the demo flag and a test environment start there as before the answer: sovereign', show(doorsAfter) === doorsBefore && doorsAfter.every(seen => seen.start === 'sovereign'), show([doorsBefore, doorsAfter]), FIX_DECLINE)
  const read = posture('mercury2')
  check('mercury2 health reads the row as armed, and computer use as full by sovereign mode', read.startsWith(ARMED) && computer(second) === FULL, show([read, computer(second)]), FIX_DECLINE)
  check('Profile 1\'s two files are byte for byte what they were', facts(first) === firstFacts, facts(first), FIX_DECLINE)

  const thirdSaved = readFileSync(bootEnvPath(third), 'utf8')
  const escaped = answer(third, 'esc')
  const thirdNames = madeFiles(third)
  check('profile 3 presses Esc: the process exits with code 0 and its saved file is byte for byte what it was', escaped === 0 && readFileSync(bootEnvPath(third), 'utf8') === thirdSaved, String(escaped), FIX_DECLINE)
  check('the home that said No and the home that pressed Esc hold the same files', secondNames === thirdNames, show([secondNames, thirdNames]), FIX_DECLINE)
  const again = as(third)
  check('its next start is sovereign and is shown the warning again', show(again) === show(one), show(again), FIX_DECLINE)

  const firstDeclined = answer(first, 'no')
  const firstNext = as(first)
  check('Profile 1 answers No the same way: exit 1, its two files byte for byte, its next start sovereign and shown the warning again', firstDeclined === 1 && facts(first) === firstFacts && show(firstNext) === show(one), show([firstDeclined, firstNext]), FIX_DECLINE)
}

if (mode === 'doors') {
  console.log('── launched through the staged commands against the stand-in: a home that holds the row runs as on the released 1.1.1, answered or not ──')
  as(first, 'row', '1')
  as(first, 'consent')
  const made = createProfile()
  check('create answers profile 2, holding the row and no acceptance of its own', made.ok && madeFiles(second) === show(['boot-env.json', 'profile.json']), show([made, existsSync(second) ? madeFiles(second) : null]))
  const project = join(userHome, 'proj')
  mkdirSync(project)
  const fileOf = (mark: string): string => join(project, `${mark}.txt`)
  const DOORS: ReadonlyArray<[name: string, argv: (prompt: string) => string[], stdin: (prompt: string) => string | undefined]> = [
    ['a prompt with stdout not a terminal', prompt => [prompt], () => undefined],
    ['the prompt on stdin', () => [], prompt => `${prompt}\n`],
    ['--continue with a prompt', prompt => ['--continue', prompt], () => undefined],
    ['mercury run', prompt => ['run', prompt, '--format', 'json'], () => undefined],
  ]
  const PIPED = [0, 1, 2]
  const RUN = 3
  const marks = ['P2-BEFORE', 'P1-BEFORE', 'P2-DECLINED', 'P2-AFTER', 'P1-AFTER'].flatMap(stage => DOORS.map((_, door) => `DOOR-${stage}-${door}`))
  const turns: ScriptedTurn[] = [
    ...Array.from({ length: 30 }, () => handoffTurn()),
    ...marks.flatMap((mark): ScriptedTurn[] => [
      { kind: 'tool_use', name: 'Write', input: { file_path: fileOf(mark), content: `${mark}\n` }, whenBody: mark },
      { kind: 'text', text: `finished ${mark}`, whenBody: mark },
    ]),
    ...Array.from({ length: 30 }, (_, index): ScriptedTurn => ({ kind: 'text', text: `slack ${index}` })),
  ]
  const api = await startFixtureApi(turns)
  const env: NodeJS.ProcessEnv = { ...staged.env, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: FIXTURE_API_KEY, MERCURY_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
  type Ran = { code: number | null; written: boolean; asked: number; said: string }
  const launch = (word: string, stage: string, door: number): Promise<Ran> =>
    new Promise(done => {
      const mark = `DOOR-${stage}-${door}`
      const prompt = `${mark} write the file now`
      const input = DOORS[door]![2](prompt)
      const child = spawn(join(staged.bin, word), DOORS[door]![1](prompt), { cwd: project, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
      let said = ''
      child.stdout?.on('data', chunk => { said += String(chunk) })
      child.stderr?.on('data', chunk => { said += String(chunk) })
      if (input !== undefined) child.stdin?.end(input)
      const bound = setTimeout(() => child.kill('SIGKILL'), 120_000)
      child.on('close', code => {
        clearTimeout(bound)
        done({ code, written: existsSync(fileOf(mark)), asked: api.messageRequests().filter(request => request.raw.includes(mark)).length, said: said.replace(/\s+/g, ' ').slice(-240) })
      })
    })
  try {
    for (const door of PIPED) {
      const name = DOORS[door]![0]
      const before = await launch('mercury2', 'P2-BEFORE', door)
      check(`mercury2, ${name}, before any answer in profile 2: the saved row arms it and the model's Write runs, exit 0`, before.written && before.code === 0, show(before), FIX_ARMS)
      const firstProfile = await launch('mercury', 'P1-BEFORE', door)
      check(`mercury, ${name}: Profile 1, its warning accepted, runs the Write the same`, firstProfile.written && firstProfile.code === 0, show(firstProfile), FIX_ARMS)
    }
    const ranVerb = [await launch('mercury2', 'P2-BEFORE', RUN), await launch('mercury', 'P1-BEFORE', RUN)]
    check('mercury2 run and mercury run never take the row: the Write is not run and the run ends blocked, in both homes', ranVerb.every(ran => ran.asked >= 1 && !ran.written && ran.code === 1), show(ranVerb), FIX_ARMS)
    const saved = readFileSync(bootEnvPath(second), 'utf8')
    const declined = answer(second, 'no')
    check('profile 2 answers No, exit at its warning: exit 1, and its saved row stands byte for byte', declined === 1 && readFileSync(bootEnvPath(second), 'utf8') === saved, show([declined, savedRows(second)]), FIX_DECLINE)
    for (const door of PIPED) {
      const after = await launch('mercury2', 'P2-DECLINED', door)
      check(`mercury2, ${DOORS[door]![0]}, after that No: the Write runs as before the answer`, after.written && after.code === 0, show(after), FIX_DECLINE)
    }
    const accepted = answer(second, 'yes')
    const then = as(second)
    check('profile 2 answers Yes, I accept at its own warning, and is not shown it again', accepted === 0 && show(then) === show({ row: '1', mode: null, start: 'sovereign', asks: false }), show([accepted, then]))
    for (const door of PIPED) {
      const after = await launch('mercury2', 'P2-AFTER', door)
      check(`mercury2, ${DOORS[door]![0]}, after that Yes: the Write runs`, after.written && after.code === 0, show(after), FIX_ARMS)
    }
    const still = await launch('mercury', 'P1-AFTER', 0)
    check('and Profile 1 runs as before', still.written && still.code === 0, show(still), FIX_ARMS)
  } finally {
    await api.close()
  }
}

if (mode === 'halfway') {
  console.log('── a create that is refused leaves nothing it made ──')
  as(first, 'row', '1')
  as(first, 'mode', 'implement')
  const word2 = join(staged.bin, 'mercury2')
  chmodSync(first, 0o555)
  const unsaved = createProfile()
  chmodSync(first, 0o755)
  check('refused at its last write (the record in Profile 1\'s home): the home and the command it had made are gone', !unsaved.ok && !existsSync(second) && !existsSync(word2), show([unsaved, existsSync(second) ? madeFiles(second) : null, existsSync(word2)]))
  chmodSync(staged.bin, 0o555)
  const refusedCreate = createProfile()
  chmodSync(staged.bin, 0o755)
  check('refused at the command (the commands folder read-only): the home it had made is gone', !refusedCreate.ok && !existsSync(second), show([refusedCreate, existsSync(second) ? madeFiles(second) : null]))
  as(first, 'row', '')
  as(first, 'mode', 'default')
  const made = createProfile()
  const fresh = existsSync(second) ? as(second) : null
  check('the next create is a fresh one: profile 2 has what Profile 1 holds now', made.ok && madeFiles(second) === show(['profile.json', 'settings.json']) && show(fresh) === show({ row: null, mode: 'default', start: 'default', asks: false }), show([made, existsSync(second) ? madeFiles(second) : null, fresh]))
  mkdirSync(third)
  writeFileSync(join(third, 'keep.txt'), 'mine\n')
  chmodSync(staged.bin, 0o555)
  const stood = createProfile()
  chmodSync(staged.bin, 0o755)
  check('a folder that stood before the refused create still stands, with what it held', !stood.ok && existsSync(third) && readFileSync(join(third, 'keep.txt'), 'utf8') === 'mine\n', show([stood, existsSync(third) ? madeFiles(third) : null]))
}

if (mode === 'reader') {
  console.log('── the default mode is read as Profile 1\'s own start reads it ──')
  mkdirSync(first, { recursive: true })
  writeFileSync(join(first, 'settings.json'), `\uFEFF${JSON.stringify({ guardrails: { mode: 'implement' } }, null, 2)}\n`)
  const one = as(first)
  const made = createProfile()
  const two = existsSync(second) ? as(second) : null
  check('a settings file that begins with a byte-order mark: Profile 1 starts in its saved mode, and so does the new profile', one.mode === 'implement' && made.ok && show(two) === show({ row: null, mode: 'implement', start: 'implement', asks: false }), show([one, made, two]))
  writeFileSync(join(first, 'settings.json'), `${JSON.stringify({ guardrails: { mode: 'bypass' } }, null, 2)}\n`)
  const next = createProfile()
  check('a mode word Profile 1\'s own start cannot read is not carried: profile 3 holds its marker alone', next.ok && madeFiles(third) === show(['profile.json']), show([next, existsSync(third) ? madeFiles(third) : null]))
}

if (mode === 'strange') {
  console.log('── Profile 1 holds a row value the Boot Menu does not declare and a settings file that does not parse ──')
  mkdirSync(first, { recursive: true })
  writeFileSync(join(first, 'boot-env.json'), `${JSON.stringify({ version: 1, env: { [ROW]: 'yes' } })}\n`)
  writeFileSync(join(first, 'settings.json'), '{ "guardrails": ')
  const made = createProfile()
  check('create still answers profile 2', made.ok && made.profile.home === second, show(made))
  check('neither is carried: the new home holds its marker alone', existsSync(second) && madeFiles(second) === show(['profile.json']), existsSync(second) ? madeFiles(second) : 'no folder')
  const seen = as(second)
  check('profile 2 starts Default and is asked nothing', show(seen) === show({ row: null, mode: null, start: 'default', asks: false }), show(seen))
}

if (mode === 'restart') {
  console.log('── what profile 2 saves holds across its restarts; the mode a running session cycles to (shift+tab) is never saved, in any profile ──')
  const made = createProfile()
  const fresh = existsSync(second) ? as(second) : null
  check('profile 2 is made from a Profile 1 that has saved nothing: its marker alone, and it starts Default', made.ok && madeFiles(second) === show(['profile.json']) && show(fresh) === show({ row: null, mode: null, start: 'default', asks: false }), show([made, existsSync(second) ? madeFiles(second) : null, fresh]), FIX_RESTART)
  const cycled = cycle(second)
  check('with nothing saved, the session\'s own cycle (shift+tab) walks default → implement → apollo and on to Sovereign Mode', cycled[0] === 'default' && cycled[1] === 'implement' && cycled[2] === 'apollo' && cycled.includes('sovereign'), show(cycled), FIX_RESTART)
  const afterCycle = as(second)
  check('that cycle saved nothing: profile 2\'s home holds its marker alone, and its restart is Default with no warning', madeFiles(second) === show(['profile.json']) && show(afterCycle) === show(fresh), show([madeFiles(second), afterCycle]), FIX_RESTART)
  const cycledOne = cycle(first)
  const afterOne = as(first)
  check('Profile 1 is the same: its cycle reaches Sovereign Mode, saves nothing, and its restart is Default', cycledOne.includes('sovereign') && facts(first) === show([null, null]) && show(afterOne) === show(fresh), show([cycledOne, facts(first), afterOne]), FIX_RESTART)

  as(second, 'row', '1')
  check('the Boot Menu\'s writer, run as profile 2, saves the Sovereign row in profile 2\'s home and nowhere else', show(savedRows(second)) === show({ [ROW]: '1' }) && !existsSync(bootEnvPath(first)), show([savedRows(second), existsSync(bootEnvPath(first))]), FIX_RESTART)
  const armed = as(second)
  check('restarted, profile 2 starts sovereign and is shown the launch warning', show(armed) === show({ row: '1', mode: null, start: 'sovereign', asks: true }), show(armed), FIX_RESTART)
  const unasked = quiet(second)
  check('and so does every start that shows no warning: a prompt with no terminal, the demo flag, a test environment', unasked.every(seen => seen.start === 'sovereign'), show(unasked), FIX_RESTART)
  const read = posture('mercury2')
  check('started through its own command, mercury2 health reads the row as armed and computer use as full by sovereign mode', read.startsWith(ARMED) && computer(second) === FULL, show([read, computer(second)]), FIX_RESTART)
  const one = as(first)
  const readOne = posture('mercury')
  check('Profile 1 holds no row: it starts Default and mercury health reads sovereign mode off', show(one) === show({ row: null, mode: null, start: 'default', asks: false }) && readOne.startsWith(OFF), show([one, readOne]), FIX_RESTART)
  as(second, 'consent')
  const answered = as(second)
  check('the warning answered once in profile 2, its next restart is sovereign and is not asked again', show(answered) === show({ row: '1', mode: null, start: 'sovereign', asks: false }), show(answered), FIX_RESTART)
  const reaches = cycle(second)
  check('started sovereign, the cycle leaves Sovereign Mode and comes back to it', reaches[0] === 'sovereign' && reaches[1] === 'default' && reaches.slice(1).includes('sovereign'), show(reaches), FIX_RESTART)

  as(second, 'mode', 'implement')
  const both = as(second)
  check('/config\'s writer, run as profile 2, saves the default mode beside the row: the next restart reads both', show(both) === show({ row: '1', mode: 'implement', start: 'sovereign', asks: false }), show(both), FIX_RESTART)
  as(second, 'row', '')
  const saved = as(second)
  check('with the row turned off in profile 2, its next restart is its saved default mode', show(saved) === show({ row: null, mode: 'implement', start: 'implement', asks: false }), show(saved), FIX_RESTART)
  const held = facts(second)
  const walked = cycle(second)
  check('the cycle moves the running session off the saved mode and writes nothing: both files of profile 2 are byte for byte what they were', walked[0] === 'implement' && walked[1] === 'apollo' && facts(second) === held, show([walked, facts(second) === held]), FIX_RESTART)
  const next = as(second)
  check('so the restart after a cycled session is the saved mode again', show(next) === show(saved), show(next), FIX_RESTART)
  check('nothing of this was written into Profile 1\'s home', facts(first) === show([null, null]), facts(first), FIX_RESTART)
}

if (mode === 'saved') {
  console.log('── Profile 1 has the Sovereign row and a default mode saved, and has answered the launch warning ──')
  as(first, 'row', '1')
  as(first, 'mode', 'implement')
  const samples = writeBootEnvChoice('MERCURY_SAMPLES', '1')
  const one = as(first, 'consent')
  check('Profile 1 starts sovereign and is not asked again (the scene stands)', show(one) === show({ row: '1', mode: 'implement', start: 'sovereign', asks: false }), show(one))
  check('Profile 1 holds a second saved Boot Menu row, Samples, written by the menu\'s writer (the scene stands)', samples.ok && savedRows(first)[ROW] === '1' && savedRows(first).MERCURY_SAMPLES === '1' && Object.keys(savedRows(first)).length === 2, show([samples, savedRows(first)]))
  const oneQuiet = quiet(first)
  check('and Profile 1 starts sovereign by every start that shows no warning (a prompt with no terminal, the demo flag, a test environment); its health reads the row as armed and computer use as full', oneQuiet.every(seen => seen.start === 'sovereign') && posture('mercury').startsWith(ARMED) && computer(first) === FULL, show([oneQuiet, posture('mercury'), computer(first)]), FIX_ARMS)
  const firstFacts = facts(first)
  const made = createProfile()
  check('create answers profile 2', made.ok && made.profile.home === second, show(made))
  check('the new home holds its marker and the two saved facts, and no other file', madeFiles(second) === show(['boot-env.json', 'profile.json', 'settings.json']), madeFiles(second))
  check('of Profile 1\'s saved Boot Menu rows the new home holds the Sovereign row and no other', show(savedRows(second)) === show({ [ROW]: '1' }), show(savedRows(second)))
  check('the mode file private to the user as Mercury wrote it, holding the mode alone', existsSync(join(second, 'settings.json')) && (statSync(join(second, 'settings.json')).mode & 0o777) === 0o600 && readFileSync(join(second, 'settings.json'), 'utf8') === `${JSON.stringify({ guardrails: { mode: 'implement' } }, null, 2)}\n`, existsSync(join(second, 'settings.json')) ? readFileSync(join(second, 'settings.json'), 'utf8') : 'no file')
  check('Profile 1\'s two files are byte for byte what they were', facts(first) === firstFacts, facts(first))
  const two = as(second)
  check('started in a terminal as profile 2, the row arms the start and the warning is shown', two.row === '1' && two.start === 'sovereign', show(two))
  check('its saved default mode is Profile 1\'s', two.mode === 'implement', show(two))
  check('the launch warning is NOT carried: profile 2 is shown it', two.asks === true, show(two))
  const unasked = quiet(second)
  check('before the warning is answered there, every other start of profile 2 is sovereign as in any home that holds the row: a prompt with no terminal, the demo flag, a test environment', unasked.every(seen => show(seen) === show({ row: '1', mode: 'implement', start: 'sovereign', asks: false })), show(unasked), FIX_ARMS)
  const read = posture('mercury2')
  check('mercury2 health reads the row as armed, and computer use as full by sovereign mode, the sentences of a home that holds the row', read.startsWith(ARMED) && computer(second) === FULL, show([read, computer(second)]), FIX_ARMS)
  const reread = as(second, '', '', 'pipe', 'live')
  check('and the same after the running process has re-read a Boot Menu save of another row', reread.start === 'sovereign', show(reread), FIX_ARMS)
  const ownWord = [as(second, '', '', 'pipe', 'env'), as(second, '', '', 'pipe', 'flag'), as(second, '', '', 'pipe', 'mode')]
  check('the caller\'s own word arms a run there too: the environment variable, --sovereign, --mode sovereign', ownWord.every(seen => seen.start === 'sovereign'), show(ownWord), FIX_ARMS)
  const answered = as(second, 'consent')
  check('answered once in profile 2, it is not shown again there', answered.asks === false && answered.start === 'sovereign', show(answered))
  const armed = quiet(second)
  const readArmed = posture('mercury2')
  check('and every start of profile 2 and its health read exactly as before the answer', show(armed) === show(unasked) && readArmed === read && computer(second) === FULL, show([armed, readArmed]), FIX_ARMS)

  console.log('── after the create each profile\'s mode is its own ──')
  as(first, 'row', '')
  const changed = as(first, 'mode', 'apollo')
  check('Profile 1 turns the row off and saves another mode', show(changed) === show({ row: null, mode: 'apollo', start: 'apollo', asks: false }), show(changed))
  const kept = as(second)
  check('profile 2 keeps the row and the mode it was made with', kept.row === '1' && kept.mode === 'implement' && kept.start === 'sovereign', show(kept))
  as(second, 'row', '')
  const own = as(second, 'mode', 'default')
  check('profile 2 turns its row off and saves Default', show(own) === show({ row: null, mode: 'default', start: 'default', asks: false }), show(own))
  const still = as(first)
  check('Profile 1 keeps its own', show(still) === show(changed), show(still))

  console.log('── a profile made now takes what Profile 1 holds now; one that exists is left alone ──')
  const secondFacts = facts(second)
  const next = createProfile()
  check('create answers profile 3', next.ok && next.profile.home === third, show(next))
  check('with no row saved in Profile 1, profile 3 holds its marker and the mode alone', madeFiles(third) === show(['profile.json', 'settings.json']), madeFiles(third))
  const three = as(third)
  check('profile 3 starts in Profile 1\'s saved mode and is asked nothing', show(three) === show({ row: null, mode: 'apollo', start: 'apollo', asks: false }), show(three))
  const readThree = posture('mercury3')
  check('mercury3 health reads sovereign mode off', readThree.startsWith(OFF), readThree)
  check('profile 2\'s two files are byte for byte what they were', facts(second) === secondFacts, facts(second))
  const dropped = removeProfile(2)
  const again = createProfile()
  const adopted = existsSync(second) ? as(second) : null
  check('a removed profile created again adopts its kept home as it stands, though Profile 1 holds another mode', dropped.ok && again.ok && again.profile.home === second && facts(second) === secondFacts && show(adopted) === show(own), show([dropped, again, adopted]))
}

for (const word of ['mercury', 'mercury2', 'mercury3']) if (existsSync(join(staged.bin, word))) spawnSync(join(staged.bin, word), ['daemon', 'stop'], { env: staged.env, timeout: 10_000, stdio: 'pipe' })
console.log(failures === 0 ? `prove-profile-saved-mode ${mode}: all checks passed` : `prove-profile-saved-mode ${mode}: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
