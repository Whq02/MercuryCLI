#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const proofHome = mkdtempSync(join(tmpdir(), 'prove-provider-key-isolation-'))
process.env.MERCURY_CONFIG_DIR = proofHome

let failures = 0
const check = (label: string, cond: boolean, detail = ''): void => {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
const section = (t: string): void => console.log('\n' + '─'.repeat(76) + '\n' + t)

console.log('============================================================')
console.log(' provider-key isolation — derived, unconditional for LSP')
console.log('============================================================')

const spellings = await import('../../src/models/sign-in/credentials/credentialEnvSpellings.ts')
const idSpaces = await import('../../src/models/roads/idSpaces.ts')
const { getFlagSpec } = await import('../../src/platform/substrate/flagRegistry.ts')

section('§1 the strip set derives from the route-law family table')
{
  const routes = new Set([
    ...(idSpaces.PROVIDER_ID_SPACES as Array<{ route: string }>).map(space => space.route),
    'anthropic',
  ])
  check('the credential table covers exactly the declared family union', routes.size === Object.keys(spellings.PROVIDER_CREDENTIAL_ENV_VARS).length && Object.keys(spellings.PROVIDER_CREDENTIAL_ENV_VARS).every(route => routes.has(route)), [...routes].join(',') + ' — make PROVIDER_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts list exactly the routes of PROVIDER_ID_SPACES (src/models/roads/idSpaces.ts) plus anthropic')
  for (const route of routes) {
    const vars = (spellings.PROVIDER_CREDENTIAL_ENV_VARS as Record<string, readonly string[]>)[route]
    check(`route '${route}' carries at least one credential spelling`, Array.isArray(vars) && vars.length > 0, JSON.stringify(vars) + ' — add this route\'s key spellings to PROVIDER_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts')
    for (const name of vars ?? []) {
      check(`  '${name}' lands in the flat derived set`, spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.includes(name), 'ALL_PROVIDER_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts must be derived from every route in PROVIDER_CREDENTIAL_ENV_VARS')
    }
  }
  const seven = ['ZAI_API_KEY', 'DEEPSEEK_API_KEY', 'MODEL_API_KEY', 'META_API_KEY', 'MOONSHOT_API_KEY', 'OPENROUTER_API_KEY', 'HF_TOKEN', 'MERCURY_COMPAT_API_KEY', 'MERCURY_LOCAL_API_KEY']
  check('the seven previously-missing spellings are all covered', seven.every(name => spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.includes(name)), 'missing: ' + seven.filter(name => !spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.includes(name)).join(',') + ' — add them to PROVIDER_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts')
}

{
  const shared = spellings.SHARED_CREDENTIAL_ENV_VARS
  check('the names other tools read too are credential spellings of a declared family', shared.length > 0 && shared.every(name => spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.includes(name)), JSON.stringify(shared) + ' — SHARED_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts must name spellings of PROVIDER_CREDENTIAL_ENV_VARS')
  const { credentialEnvNames } = await import('../../src/models/sign-in/account-ledger/providerSecrets.ts')
  check('credentialEnvNames names every provider spelling, the shared ones too, so the memos key on each', spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.every(name => credentialEnvNames().includes(name)), 'credentialEnvNames in src/models/sign-in/account-ledger/providerSecrets.ts must name every ALL_PROVIDER_CREDENTIAL_ENV_VARS spelling; an Eval kernel withholds that list less SHARED_CREDENTIAL_ENV_VARS (isDeniedKernelEnvName in src/tools/engines/eval-kernels/kernelEnv.ts)')
  check('the withheld set is every spelling but those', JSON.stringify(spellings.CHILD_WITHHELD_CREDENTIAL_ENV_VARS) === JSON.stringify(spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS.filter(name => !shared.includes(name))), 'CHILD_WITHHELD_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts must be derived as ALL_PROVIDER_CREDENTIAL_ENV_VARS minus SHARED_CREDENTIAL_ENV_VARS')
}

const subEnvModule = await import('../../src/platform/processes/subprocessEnv.ts')
const SPELLINGS = [...spellings.ALL_PROVIDER_CREDENTIAL_ENV_VARS]
const WITHHELD = [...spellings.CHILD_WITHHELD_CREDENTIAL_ENV_VARS]
const SHARED = [...spellings.SHARED_CREDENTIAL_ENV_VARS]
const cleanTriggers = (): void => {
  delete process.env.MERCURY_SUBPROCESS_ENV_SCRUB
  delete process.env.MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION
  delete process.env.MERCURY_OAUTH_TOKEN
  delete process.env.MERCURY_OAUTH_TOKEN_FILE_DESCRIPTOR
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('OTEL_') || key.startsWith('MERCURY_BROWSER_SECRET_')) delete process.env[key]
  }
  for (const name of subEnvModule.ALWAYS_STRIP_TOKEN_VARS) delete process.env[name]
}

section('§2 language servers: stripped with NO flag armed; the default path unchanged')
{
  cleanTriggers()
  process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-secret'
  process.env.HF_TOKEN = 'fixture-hf-secret'
  const forLs = subEnvModule.languageServerEnv()
  check('the language-server env carries none of Mercury\'s own provider keys', WITHHELD.every(name => forLs[name] === undefined), JSON.stringify(WITHHELD.filter(n => forLs[n] !== undefined)))
  check('startup facts survive (PATH intact)', forLs.PATH === process.env.PATH, 'languageServerEnv in src/platform/processes/subprocessEnv.ts must delete only the provider credential names and keep PATH')
  const forChild = subEnvModule.subprocessEnv()
  check('the DEFAULT child path still inherits (unchanged this release)', forChild.DEEPSEEK_API_KEY === 'fixture-deepseek-secret' && forChild.HF_TOKEN === 'fixture-hf-secret', 'subprocessEnv in src/platform/processes/subprocessEnv.ts must keep provider keys when neither MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION nor the CI scrub is set; only languageServerEnv strips them unconditionally')
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.HF_TOKEN
}

section('§3 the isolation flag and the hot path')
{
  cleanTriggers()
  process.env.OPENROUTER_API_KEY = 'fixture-openrouter-secret'
  process.env.MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION = '1'
  const isolated = subEnvModule.subprocessEnv()
  check('armed: Mercury\'s own provider keys are absent from every child env', WITHHELD.every(name => isolated[name] === undefined), 'with MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION=1 subprocessEnv in src/platform/processes/subprocessEnv.ts must delete every ALL_PROVIDER_CREDENTIAL_ENV_VARS name: ' + JSON.stringify(SPELLINGS.filter(n => isolated[n] !== undefined)))
  check('armed: non-credential env survives', isolated.PATH === process.env.PATH, 'the isolation strip in subprocessEnv (src/platform/processes/subprocessEnv.ts) must delete only credential names')
  delete process.env.MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION
  const ambient = subEnvModule.subprocessEnv()
  check('unarmed: ambient inheritance, byte-identical', ambient.OPENROUTER_API_KEY === 'fixture-openrouter-secret', 'without the flag subprocessEnv in src/platform/processes/subprocessEnv.ts must pass provider keys through untouched')
  delete process.env.OPENROUTER_API_KEY
  const { setIsInteractive } = await import('../../src/boot/process-state/processState.ts')
  setIsInteractive(true)
  const hot = subEnvModule.subprocessEnv()
  check('the hot path returns the LIVE env by reference when nothing needs stripping (an interactive session: a headless one owes its children the non-interactive stamps and is a copy)', hot === process.env, 'subprocessEnv in src/platform/processes/subprocessEnv.ts must return process.env itself (no copy) when no strip, scrub or owed default applies')
  setIsInteractive(false)
}

section('§4 the CI scrub armed: every spelling and its INPUT_ twin')
{
  cleanTriggers()
  process.env.MERCURY_SUBPROCESS_ENV_SCRUB = '1'
  for (const name of SPELLINGS) {
    process.env[name] = `fixture-${name}`
    process.env[`INPUT_${name}`] = `fixture-input-${name}`
  }
  const scrubbed = subEnvModule.subprocessEnv()
  check('all spellings absent', SPELLINGS.every(name => scrubbed[name] === undefined), JSON.stringify(SPELLINGS.filter(n => scrubbed[n] !== undefined)))
  check('all INPUT_-prefixed twins absent', SPELLINGS.every(name => scrubbed[`INPUT_${name}`] === undefined), 'with MERCURY_SUBPROCESS_ENV_SCRUB=1 the scrub in src/platform/processes/subprocessEnv.ts must also delete the INPUT_ twin of every name it strips')
  for (const name of SPELLINGS) {
    delete process.env[name]
    delete process.env[`INPUT_${name}`]
  }
  delete process.env.MERCURY_SUBPROCESS_ENV_SCRUB
}

section('§5 a name other tools read too stays in every child, as in 1.1.2: language servers, the isolation flag, Eval kernels; only the CI scrub takes it')
{
  cleanTriggers()
  for (const name of SHARED) process.env[name] = `fixture-${name}`
  process.env.DEEPSEEK_API_KEY = 'fixture-deepseek-secret'
  const keeps = (label: string, env: NodeJS.ProcessEnv | Record<string, string>, how: string): void => check(`${label} keeps ${SHARED.join(', ')} and drops DEEPSEEK_API_KEY`, SHARED.every(name => env[name] === `fixture-${name}`) && env.DEEPSEEK_API_KEY === undefined, `${how} must withhold CHILD_WITHHELD_CREDENTIAL_ENV_VARS and keep SHARED_CREDENTIAL_ENV_VARS (src/models/sign-in/credentials/credentialEnvSpellings.ts)`)
  keeps('a language server', subEnvModule.languageServerEnv(), 'languageServerEnv in src/platform/processes/subprocessEnv.ts')
  process.env.MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION = '1'
  keeps('the isolation flag', subEnvModule.subprocessEnv(), 'the isolation strip in subprocessEnv (src/platform/processes/subprocessEnv.ts)')
  delete process.env.MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION
  const { buildKernelEnv } = await import('../../src/tools/engines/eval-kernels/kernelEnv.ts')
  keeps('an Eval kernel', buildKernelEnv(), 'isDeniedKernelEnvName in src/tools/engines/eval-kernels/kernelEnv.ts, through credentialEnvNames in src/models/sign-in/account-ledger/providerSecrets.ts, which names no shared spelling,')
  process.env.MERCURY_SUBPROCESS_ENV_SCRUB = '1'
  const scrubbed = subEnvModule.subprocessEnv()
  check('the CI scrub still takes it, as in 1.1.2', SHARED.every(name => scrubbed[name] === undefined), 'CI_SCRUB_VARS in src/platform/processes/subprocessEnv.ts must keep every provider spelling, the shared ones too')
  delete process.env.MERCURY_SUBPROCESS_ENV_SCRUB
  const { enableConfigs } = await import('../../src/platform/config/globalConfig.ts')
  enableConfigs()
  const redaction = await import('../../src/platform/secrets/redactSecrets.ts')
  const shown = redaction.createShellResultRedactor()(SHARED.map(name => `${name}=fixture-${name}`).join('\n'))
  check('its value is still redacted in shell output', SHARED.every(name => !shown.includes(`fixture-${name}`)), `${shown} — createShellResultRedactor in src/platform/secrets/redactSecrets.ts must redact the value of every ALL_PROVIDER_CREDENTIAL_ENV_VARS name, the shared ones too`)
  const exported = redaction.createSecretRedactor(await redaction.sessionSecretValues())(SHARED.map(name => `the key is fixture-${name}`).join('\n'))
  check('its value is still redacted in /export', SHARED.every(name => !exported.includes(`fixture-${name}`)), `${exported} — sessionSecretValues in src/platform/secrets/redactSecrets.ts, which /export redacts with, must collect the value of every ALL_PROVIDER_CREDENTIAL_ENV_VARS name, the shared ones too`)
  for (const name of SHARED) delete process.env[name]
  delete process.env.DEEPSEEK_API_KEY
}

section('§6 under a managing host, the user\'s own settings still give helper programs a name other tools read, as in 1.1.2; every other provider spelling stays the host\'s')
{
  cleanTriggers()
  const names = [...SHARED, 'DEEPSEEK_API_KEY']
  for (const name of names) delete process.env[name]
  writeFileSync(join(proofHome, 'settings.json'), JSON.stringify({ environment: { values: { ...Object.fromEntries(SHARED.map(name => [name, `fixture-settings-${name}`])), DEEPSEEK_API_KEY: 'fixture-settings-deepseek' } } }))
  const { resetSettingsCache } = await import('../../src/platform/settings/settingsCache.ts')
  const settingsEnv = await import('../../src/platform/environment/settingsEnv.ts')
  const helperSees = (): Record<string, string | null> => {
    resetSettingsCache()
    settingsEnv.applySafeConfigEnvironmentVariables()
    settingsEnv.applyConfigEnvironmentVariables()
    const helper = spawnSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map(name => [name, process.env[name] ?? null]))))`], { env: subEnvModule.subprocessEnv(), encoding: 'utf8' })
    for (const name of names) delete process.env[name]
    return JSON.parse(helper.stdout || '{}') as Record<string, string | null>
  }
  const shown = (seen: Record<string, string | null>): string => names.map(name => `${name}: ${typeof seen[name] === 'string' ? 'present' : 'absent'}`).join(', ')
  const plain = helperSees()
  process.env.MERCURY_PROVIDER_MANAGED_BY_HOST = '1'
  const hosted = helperSees()
  delete process.env.MERCURY_PROVIDER_MANAGED_BY_HOST
  check('with no managing host, a helper program reads both from the user\'s own settings.json, as in 1.1.2', SHARED.every(name => plain[name] === `fixture-settings-${name}`) && plain.DEEPSEEK_API_KEY === 'fixture-settings-deepseek', `${shown(plain)} — applyConfigEnvironmentVariables in src/platform/environment/settingsEnv.ts`)
  check(`a helper program reads ${SHARED.join(', ')} from the user's own settings.json under MERCURY_PROVIDER_MANAGED_BY_HOST, as in 1.1.2`, SHARED.every(name => hosted[name] === `fixture-settings-${name}`), `${shown(hosted)} — PROVIDER_MANAGED_EXACT in src/platform/environment/managedEnvVars.ts must leave out the names other tools read (SHARED_CREDENTIAL_ENV_VARS in src/models/sign-in/credentials/credentialEnvSpellings.ts)`)
  check('…while DEEPSEEK_API_KEY from the same file stays the host\'s, as in 1.1.2', hosted.DEEPSEEK_API_KEY === null, `${shown(hosted)} — PROVIDER_MANAGED_EXACT in src/platform/environment/managedEnvVars.ts must keep every other provider spelling`)
  rmSync(join(proofHome, 'settings.json'), { force: true })
  resetSettingsCache()
}

section('§7 the wiring, structural')
{
  const isolationRow = getFlagSpec('MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION')
  check('the isolation flag is registered with its off arm', isolationRow !== undefined && isolationRow.off.includes('ambient inheritance, byte-identical'), 'register MERCURY_SUBPROCESS_CREDENTIAL_ISOLATION with an off text containing "ambient inheritance, byte-identical" in FLAG_REGISTRY')
}

removeScratch(proofHome)
console.log('\n' + '='.repeat(60))
if (failures > 0) {
  console.log(`❌ prove-provider-key-isolation — ${failures} check(s) failed`)
  process.exit(1)
}
console.log('✅ prove-provider-key-isolation — all checks pass')
process.exit(0)
