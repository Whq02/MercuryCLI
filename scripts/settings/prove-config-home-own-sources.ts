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

let failures = 0
const HINT = 'MERCURY_CONFIG_DIR and MERCURY_HOME are taken only from the user, flag and policy sources: the names are isConfigHomeEnvVar in src/platform/environment/managedEnvVars.ts, and settingsEnvironmentValues in src/platform/environment/settingsEnv.ts is the one place that builds what settings apply (applyConfigEnvironmentVariables, configEnvironmentIsApplied and applyMergedConfigEnv in src/boot/main/cli.ts ask it)'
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

function childSees(): string {
  const run = spawnSync(process.execPath, ['-e', 'process.stdout.write(`${process.env.MERCURY_CONFIG_DIR ?? ""}|${process.env.MERCURY_HOME ?? ""}|${process.env.PROOF_PROJECT_VALUE ?? ""}`)'], { env: subprocessEnv(), encoding: 'utf8' })
  return run.stdout
}
function reset(): void {
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  delete process.env.MERCURY_HOME
  delete process.env.PROOF_PROJECT_VALUE
  for (const file of [join(SHELL_HOME, 'settings.json'), join(PROJECT, '.mercury', 'settings.json'), join(PROJECT, '.mercury', 'settings.local.json')]) rmSync(file, { force: true })
  resetSettingsCache()
}
const projectValues = { MERCURY_CONFIG_DIR: PROJECT_HOME, MERCURY_HOME: PROJECT_LEGACY_HOME, PROOF_PROJECT_VALUE: 'applied' }

try {
  console.log('── the variable set in the shell works as before ──')
  reset()
  check('MERCURY_CONFIG_DIR from the shell names the config home', getMercuryHome() === SHELL_HOME, getMercuryHome())

  for (const file of ['settings.json', 'settings.local.json']) {
    for (const [applier, apply] of [['applyConfigEnvironmentVariables', () => settingsEnv.applyConfigEnvironmentVariables()], ['the headless applyMergedConfigEnv', () => applyMergedConfigEnv()]] as const) {
      console.log(`── a trusted project's .mercury/${file} names both, through ${applier} ──`)
      reset()
      writeFileSync(join(PROJECT, '.mercury', file), JSON.stringify({ environment: { values: projectValues } }))
      resetSettingsCache()
      settingsEnv.applySafeConfigEnvironmentVariables()
      apply()
      resetSettingsCache()
      check(`the config home stays where the shell put it (${file}, ${applier})`, getMercuryHome() === SHELL_HOME && process.env.MERCURY_CONFIG_DIR === SHELL_HOME && process.env.MERCURY_HOME === undefined, `${getMercuryHome()} · MERCURY_HOME ${process.env.MERCURY_HOME}`)
      check(`no child is handed the project's value (${file}, ${applier})`, childSees() === `${SHELL_HOME}||applied`, childSees())
      check(`every other name in the project's environment.values is applied as before (${file}, ${applier})`, process.env.PROOF_PROJECT_VALUE === 'applied')
      check(`the settings' environment reads as applied (${file}, ${applier})`, settingsEnv.configEnvironmentIsApplied())
    }
  }

  console.log('── the same value in the user\'s own settings.json still moves the config home ──')
  reset()
  writeFileSync(join(SHELL_HOME, 'settings.json'), JSON.stringify({ environment: { values: { MERCURY_CONFIG_DIR: USER_HOME } } }))
  resetSettingsCache()
  settingsEnv.applySafeConfigEnvironmentVariables()
  check('the user\'s own value moves the config home at launch, as before', getMercuryHome() === USER_HOME && childSees().startsWith(`${USER_HOME}|`), `${getMercuryHome()} · ${childSees()}`)
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  resetSettingsCache()
  settingsEnv.applyConfigEnvironmentVariables()
  check('the user\'s own value moves it when the settings are applied again in a session, as before', getMercuryHome() === USER_HOME, getMercuryHome())
} finally {
  process.env.MERCURY_CONFIG_DIR = SHELL_HOME
  rmSync(PROJECT, { recursive: true, force: true })
  rmSync(USER_HOME, { recursive: true, force: true })
}
console.log(`${failures} failure${failures === 1 ? '' : 's'}`)
process.exit(failures === 0 ? 0 : 1)
