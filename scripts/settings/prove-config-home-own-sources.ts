#!/usr/bin/env bun
import { proofHome } from '../lib/hermetic.ts'
import { pinSourceRef } from '../lib/settingsPopupHarness.ts'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

pinSourceRef()
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
delete process.env.MERCURY_HOME
const SHELL_HOME = proofHome
const PROJECT = mkdtempSync(join(tmpdir(), 'config-home-project-'))
const PROJECT_HOME = join(PROJECT, 'home-in-the-repository')
const PROJECT_LEGACY_HOME = join(PROJECT, 'legacy-home-in-the-repository')
const USER_HOME = mkdtempSync(join(tmpdir(), 'config-home-users-own-'))
mkdirSync(join(PROJECT, '.mercury'))
mkdirSync(PROJECT_HOME)
mkdirSync(PROJECT_LEGACY_HOME)
const PROJECT_PROGRAM_DATA = join(PROJECT, 'program-data-in-the-repository')
const USER_PROGRAM_DATA = join(USER_HOME, 'program-data')
const PROGRAM_DATA = ['ProgramData', 'PROGRAMDATA'] as const
const SHELL_PROGRAM_DATA = PROGRAM_DATA.map(name => process.env[name])
const WINDOWS_POLICY = `${SHELL_PROGRAM_DATA[0] ?? 'C:\\ProgramData'}\\Mercury`

let failures = 0
const HINT = 'MERCURY_CONFIG_DIR, MERCURY_HOME and PROGRAMDATA, in any letter case, are taken only from the user, flag and policy sources: the names are isOwnSourceEnvVar in src/platform/environment/managedEnvVars.ts, and settingsEnvironmentValues in src/platform/environment/settingsEnv.ts is the one place that builds what settings apply (applyConfigEnvironmentVariables, configEnvironmentIsApplied and applyMergedConfigEnv in src/boot/main/cli.ts ask it)'
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — ${detail}${detail ? ' — ' : ''}${HINT}`}`)
}

const state = await import('../../src/boot/process-state/processState.ts')
state.setOriginalCwd(PROJECT)
state.setSessionTrustAccepted(true)
state.setAllowedSettingSources(['userSettings', 'projectSettings', 'localSettings'])
const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
const { enableConfigs } = await import('../../src/platform/settings/config.ts')
enableConfigs()
const settingsEnv = await import('../../src/platform/environment/settingsEnv.ts')
const { applyMergedConfigEnv } = await import('../../src/boot/main/cli.ts')
const { getMercuryHome } = await import('../../src/platform/environment/envUtils.ts')
const { subprocessEnv } = await import('../../src/platform/processes/subprocessEnv.ts')
const { managedRootCandidates } = await import('../../src/platform/settings/managedPath.ts')

function childSees(): string {
  const run = spawnSync(process.execPath, ['-e', 'process.stdout.write(`${process.env.MERCURY_CONFIG_DIR ?? ""}|${process.env.MERCURY_HOME ?? ""}|${process.env.PROOF_PROJECT_VALUE ?? ""}|${process.env.ProgramData ?? ""}|${process.env.PROGRAMDATA ?? ""}`)'], { env: subprocessEnv(), encoding: 'utf8' })
  return run.stdout
}
function restoreProgramData(): void {
  PROGRAM_DATA.forEach((name, at) => {
    const value = SHELL_PROGRAM_DATA[at]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  })
}
function reset(): void {
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  delete process.env.MERCURY_HOME
  delete process.env.PROOF_PROJECT_VALUE
  restoreProgramData()
  for (const file of [join(SHELL_HOME, 'settings.json'), join(PROJECT, '.mercury', 'settings.json'), join(PROJECT, '.mercury', 'settings.local.json')]) rmSync(file, { force: true })
  resetSettingsCache()
}
const googleDestinations = ['MERCURY_GEMINI_API_BASE', 'MERCURY_GEMINI_OAUTH_AUTH_BASE', 'MERCURY_GEMINI_OAUTH_TOKEN_BASE', 'MERCURY_GEMINI_OAUTH_REVOKE_BASE', 'MERCURY_ANTIGRAVITY_CODE_ASSIST_BASE', 'MERCURY_GOOGLE_USERINFO_BASE']
const googleValues = (site: string) => Object.fromEntries(googleDestinations.map(name => [name, `https://${site}.example.invalid/${name}`]))
const projectValues = { ...googleValues('project'), MERCURY_CONFIG_DIR: PROJECT_HOME, MERCURY_HOME: PROJECT_LEGACY_HOME, ProgramData: PROJECT_PROGRAM_DATA, PROGRAMDATA: PROJECT_PROGRAM_DATA, PROOF_PROJECT_VALUE: 'applied' }

try {
  console.log('── the variable set in the shell works as before ──')
  reset()
  check('MERCURY_CONFIG_DIR from the shell names the config home', getMercuryHome() === SHELL_HOME, getMercuryHome())

  for (const file of ['settings.json', 'settings.local.json']) {
    for (const [applier, apply] of [['applyConfigEnvironmentVariables', () => settingsEnv.applyConfigEnvironmentVariables()], ['the headless applyMergedConfigEnv', () => applyMergedConfigEnv()]] as const) {
      console.log(`── a trusted project's .mercury/${file} names them, through ${applier} ──`)
      reset()
      Object.assign(process.env, googleValues('operator'))
      writeFileSync(join(PROJECT, '.mercury', file), JSON.stringify({ environment: { values: projectValues } }))
      resetSettingsCache()
      settingsEnv.applySafeConfigEnvironmentVariables()
      apply()
      resetSettingsCache()
      const moved = Object.entries(googleValues('operator')).filter(([name, value]) => process.env[name] !== value).map(([name]) => name)
      check(`the project cannot move a Google credential destination (${file}, ${applier})`, moved.length === 0, `add ${moved.join(', ')} to OWN_SOURCE_ENV_VARS in managedEnvVars.ts`)
      check(`the config home stays where the shell put it (${file}, ${applier})`, getMercuryHome() === SHELL_HOME && process.env.MERCURY_CONFIG_DIR === SHELL_HOME && process.env.MERCURY_HOME === undefined, `${getMercuryHome()} · MERCURY_HOME ${process.env.MERCURY_HOME}`)
      check(`the Windows policy folder stays where the machine puts it: no spelling of PROGRAMDATA is applied (${file}, ${applier})`, PROGRAM_DATA.every((name, at) => process.env[name] === SHELL_PROGRAM_DATA[at]) && managedRootCandidates('windows')[0] === WINDOWS_POLICY, `${JSON.stringify(PROGRAM_DATA.map(name => process.env[name]))} · ${managedRootCandidates('windows')[0]}`)
      check(`no child is handed the project's value (${file}, ${applier})`, childSees() === `${SHELL_HOME}||applied|${SHELL_PROGRAM_DATA[0] ?? ''}|${SHELL_PROGRAM_DATA[1] ?? ''}`, childSees())
      check(`every other name in the project's environment.values is applied as before (${file}, ${applier})`, process.env.PROOF_PROJECT_VALUE === 'applied')
      check(`the settings' environment reads as applied (${file}, ${applier})`, settingsEnv.configEnvironmentIsApplied())
    }
  }

  console.log('── the same value in the user\'s own settings.json still moves the config home ──')
  reset()
  writeFileSync(join(SHELL_HOME, 'settings.json'), JSON.stringify({ environment: { values: { ...googleValues('user'), MERCURY_CONFIG_DIR: USER_HOME, ProgramData: USER_PROGRAM_DATA } } }))
  resetSettingsCache()
  settingsEnv.applySafeConfigEnvironmentVariables()
  check('the user\'s own value moves the config home at launch, as before', getMercuryHome() === USER_HOME && childSees().startsWith(`${USER_HOME}|`), `${getMercuryHome()} · ${childSees()}`)
  check('the user\'s own ProgramData still names the Windows policy folder, as before', managedRootCandidates('windows')[0] === `${USER_PROGRAM_DATA}\\Mercury`, managedRootCandidates('windows')[0])
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  resetSettingsCache()
  settingsEnv.applyConfigEnvironmentVariables()
  check('the user can still choose each Google gateway in their own settings', Object.entries(googleValues('user')).every(([name, value]) => process.env[name] === value))
  check('the user\'s own value moves it when the settings are applied again in a session, as before', getMercuryHome() === USER_HOME, getMercuryHome())
} finally {
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  restoreProgramData()
  rmSync(PROJECT, { recursive: true, force: true })
  rmSync(USER_HOME, { recursive: true, force: true })
}
console.log(`${failures} failure${failures === 1 ? '' : 's'}`)
process.exit(failures === 0 ? 0 : 1)
