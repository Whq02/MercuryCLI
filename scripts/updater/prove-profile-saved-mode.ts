#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { stageInstall } from '../lib/stagedInstall.ts'

const SCENES = ['saved', 'strange', 'none'] as const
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
  const [home = '', op = '', value = ''] = rest
  process.env.MERCURY_CONFIG_DIR = home
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  const { isEnvTruthy } = await import('../../src/platform/environment/envUtils.ts')
  const { flagEnv } = await import('../../src/platform/substrate/flagRegistry.ts')
  const { applyBootMenuEnv, readBootEnvChoicesStrict, writeBootEnvChoice } = await import('../../src/platform/substrate/startupMenu.ts')
  const { hasSkipSovereignConsentPrompt, updateSettingsForSource } = await import('../../src/platform/settings/settings.ts')
  const { initialPermissionModeFromCLI, savedPermissionModeCandidate } = await import('../../src/permissions/rules/permissionSetup.ts')
  const { modeBypassesPermissions } = await import('../../src/permissions/rules/permissionMode.ts')
  enableConfigs()
  const picked = MODES.find(name => name === value)
  if (op === 'row') writeBootEnvChoice(ROW, value === '' ? null : value)
  if (op === 'mode' && picked !== undefined) updateSettingsForSource('userSettings', { guardrails: { mode: picked } })
  if (op === 'consent') updateSettingsForSource('userSettings', { guardrails: { sovereignConsentSeen: true } })
  const saved = readBootEnvChoicesStrict()
  applyBootMenuEnv()
  const start = initialPermissionModeFromCLI({ dangerouslySkipPermissions: isEnvTruthy(flagEnv(ROW)) })
  console.log(JSON.stringify({ row: saved.ok ? saved.env[ROW] ?? null : 'unread', mode: savedPermissionModeCandidate() ?? null, start: start.mode, asks: modeBypassesPermissions(start.mode) && !hasSkipSovereignConsentPrompt() }))
  process.exit(0)
}

process.env.MERCURY_CONFIG_DIR = first
const staged = stageInstall('source', userHome)
process.argv[1] = staged.bundle
const { createProfile, removeProfile } = await import('../../src/platform/profiles/profiles.ts')

let failures = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) failures++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail} — fix createProfile in src/platform/profiles/profiles.ts: a home it makes takes Profile 1's saved Sovereign row (boot-env.json, by writeBootEnvChoice) and its guardrails.mode (settings.json), and nothing else of either file; a home that stood before is left as it is`}`)
}
const show = (value: unknown): string => JSON.stringify(value)
type Seen = { row: string | null; mode: string | null; start: string; asks: boolean }
const as = (home: string, op = '', value = ''): Seen => {
  const ran = spawnSync(process.execPath, [import.meta.path, '--as', userHome, home, op, value], { encoding: 'utf8', env: process.env, timeout: 120_000 })
  if (ran.status !== 0) throw new Error(`the profile at ${home} could not be read: ${ran.stderr.slice(-400)}`)
  return JSON.parse(ran.stdout.trim().split('\n').at(-1) ?? '{}') as Seen
}
const posture = (word: string): string => {
  const ran = spawnSync(join(staged.bin, word), ['health', '--json'], { encoding: 'utf8', env: staged.env, cwd: userHome, timeout: 120_000 })
  const sections = ran.status === 0 ? (JSON.parse(ran.stdout) as { sections: Array<{ checks: Array<{ id: string; evidence?: string }> }> }).sections : []
  return sections.flatMap(section => section.checks).find(row => row.id === 'permission-posture')?.evidence ?? `exit ${ran.status}: ${ran.stderr.slice(-200)}`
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

if (mode === 'saved') {
  console.log('── Profile 1 has the Sovereign row and a default mode saved, and has answered the launch warning ──')
  as(first, 'row', '1')
  as(first, 'mode', 'implement')
  const one = as(first, 'consent')
  check('Profile 1 starts sovereign and is not asked again (the scene stands)', show(one) === show({ row: '1', mode: 'implement', start: 'sovereign', asks: false }), show(one))
  const firstFacts = facts(first)
  const made = createProfile()
  check('create answers profile 2', made.ok && made.profile.home === second, show(made))
  check('the new home holds its marker and the two saved facts, and no other file', madeFiles(second) === show(['boot-env.json', 'profile.json', 'settings.json']), madeFiles(second))
  check('the mode file private to the user as Mercury wrote it, holding the mode alone', existsSync(join(second, 'settings.json')) && (statSync(join(second, 'settings.json')).mode & 0o777) === 0o600 && readFileSync(join(second, 'settings.json'), 'utf8') === `${JSON.stringify({ guardrails: { mode: 'implement' } }, null, 2)}\n`, existsSync(join(second, 'settings.json')) ? readFileSync(join(second, 'settings.json'), 'utf8') : 'no file')
  check('Profile 1\'s two files are byte for byte what they were', facts(first) === firstFacts, facts(first))
  const two = as(second)
  check('started as profile 2, the boot applies the row and the session starts sovereign', two.row === '1' && two.start === 'sovereign', show(two))
  check('its saved default mode is Profile 1\'s', two.mode === 'implement', show(two))
  check('the launch warning is NOT carried: profile 2 is asked', two.asks === true, show(two))
  const read = posture('mercury2')
  check('mercury2 health reads the row as armed in profile 2', read.startsWith(ARMED), read)
  const answered = as(second, 'consent')
  check('answered once in profile 2, it is not asked again there', answered.asks === false && answered.start === 'sovereign', show(answered))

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
