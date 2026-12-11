import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { noteProofSkip } from '../lib/captureDriver.ts'
import { shippedExtension } from '../lib/shippedExtension.ts'

const cases = ['repeat-private', 'clean-environment', 'original-error']
const selected = process.argv.includes('--case') ? [process.argv[process.argv.indexOf('--case') + 1]!] : cases
assert(selected.every(name => cases.includes(name)), 'Unknown ACL fixture')
const windows = process.platform === 'win32'
const newerModules = [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'Modules'), ...(process.env.PSModulePath ?? '').split(delimiter).filter(folder => /powershell[_\\]7/i.test(folder))].find(folder => existsSync(folder))
const scratch = mkdtempSync(join(process.env.MERCURY_CONFIG_DIR ?? tmpdir(), 'craft-windows-acl-'))
const fake = String.raw`#!/usr/bin/env node
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const script = process.argv.at(-1)
const path = process.env.MERCURY_LIGHTCRAFT_PRIVATE_DIR ?? process.env.PHOTOCRAFT_PRIVATE_PATH
const modules = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() === 'psmodulepath'))
const state = existsSync(process.env.CRAFT_FIXTURE_STATE) ? JSON.parse(readFileSync(process.env.CRAFT_FIXTURE_STATE, 'utf8')) : {}
const entry = { path, modules, script, read: script.includes('Get-Acl'), set: false }
if (process.env.CRAFT_FIXTURE_FAILURE) {
  appendFileSync(process.env.CRAFT_FIXTURE_LOG, JSON.stringify(entry) + '\n')
  console.error(process.env.CRAFT_FIXTURE_FAILURE)
  process.exit(1)
}
const checksBeforeSet = /if\s*\(\s*-not\s*\(Test-PrivateAcl\s+\$a\s+\$u\)\s*\)/.test(script)
if (checksBeforeSet) {
  assert(script.indexOf('Get-Acl') < script.indexOf('SetAccessControl'))
  for (const term of ['AreAccessRulesProtected', 'GetOwner', 'GetAccessRules', 'FullControl', 'ContainerInherit,ObjectInherit', 'PropagationFlags', 'AccessControlType']) assert(script.includes(term), term)
}
if (script.includes('SetAccessControl') && !(checksBeforeSet && state[path] === 'private')) {
  entry.set = true
  if (process.env.MERCURY_LIGHTCRAFT_PRIVATE_DIR && state[path] === 'private') {
    appendFileSync(process.env.CRAFT_FIXTURE_LOG, JSON.stringify(entry) + '\n')
    console.error('the stand-in refuses a second set of a folder it holds as private')
    process.exit(1)
  }
  state[path] = 'private'
  writeFileSync(process.env.CRAFT_FIXTURE_STATE, JSON.stringify(state))
}
appendFileSync(process.env.CRAFT_FIXTURE_LOG, JSON.stringify(entry) + '\n')
`
const runner = String.raw`import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.env.CRAFT_FIXTURE_ROOT
const light = await import(pathToFileURL(join(root, 'lightcraft/server/install.mjs')))
const photo = await import(pathToFileURL(join(root, 'photocraft/server/install.mjs')))
Object.defineProperty(process, 'platform', { value: 'win32' })
const readCalls = () => readFileSync(process.env.CRAFT_FIXTURE_LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const data = join(root, 'data')
if (process.argv[2] === 'repeat-private') {
  const first = light.privateEnvironment(data)
  const second = light.privateEnvironment(data)
  assert.equal(first.LIGHTCRAFT_CONFIG_DIR, second.LIGHTCRAFT_CONFIG_DIR, 'privateEnvironment must reuse the same config dir on every call: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  assert.notEqual(first.TMPDIR, second.TMPDIR, 'privateEnvironment must give each call its own TMPDIR: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  let calls = readCalls()
  assert.equal(calls.filter(call => call.path === first.LIGHTCRAFT_CONFIG_DIR && call.set).length, 1, 'the ACL must be set once and only read on the repeat call: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  assert.equal(calls.filter(call => call.path === first.LIGHTCRAFT_CONFIG_DIR && call.read).length, 2, 'each call must read the ACL with Get-Acl before deciding to set it: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  const state = JSON.parse(readFileSync(process.env.CRAFT_FIXTURE_STATE, 'utf8'))
  state[first.LIGHTCRAFT_CONFIG_DIR] = 'public'
  writeFileSync(process.env.CRAFT_FIXTURE_STATE, JSON.stringify(state))
  light.privateEnvironment(data)
  calls = readCalls()
  assert.equal(calls.filter(call => call.path === first.LIGHTCRAFT_CONFIG_DIR && call.set).length, 2, 'a directory that stopped being private must have its ACL set again: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
} else if (process.argv[2] === 'clean-environment') {
  light.privateEnvironment(data)
  const token = photo.prepareControl(join(root, 'photo-data'))
  writeFileSync(token, 'a'.repeat(64))
  assert.equal(photo.readPrivateToken(token), 'a'.repeat(64), 'readPrivateToken must return the token written to the control file: see readPrivateToken in src/integrations/extensions/bundled/photocraft/server/install.mjs')
  const calls = readCalls()
  assert.equal(calls.length, 4, 'expected four PowerShell ACL calls across privateEnvironment and prepareControl/readPrivateToken: see src/integrations/extensions/bundled/lightcraft/server/install.mjs and src/integrations/extensions/bundled/photocraft/server/install.mjs')
  for (const call of calls) assert.deepEqual(call.modules, {}, 'PowerShell 5.1 must rebuild its default module path')
  assert(process.env.PSModulePath.includes('WindowsApps'), 'the ACL helpers must strip PSModulePath from the child environment only and leave process.env untouched: see powershellEnvironment in src/integrations/extensions/bundled/shared/powershell.mjs')
  assert(process.env.PsModulePath.includes('WindowsApps'), 'the ACL helpers must strip every spelling of PSModulePath from the child environment only and leave process.env untouched: see powershellEnvironment in src/integrations/extensions/bundled/shared/powershell.mjs')
} else {
  for (const failure of ['Microsoft.PowerShell.Security module could not be loaded', 'PrivilegeNotHeld: SeSecurityPrivilege', 'PowerShell ACL operation timed out']) {
    process.env.CRAFT_FIXTURE_FAILURE = failure
    assert.throws(() => photo.prepareControl(join(root, 'photo-data')), error => error.message.includes(failure) && error.stderr.toString().includes(failure), 'prepareControl must surface the original PowerShell error in its message and stderr: see prepareControl in src/integrations/extensions/bundled/photocraft/server/install.mjs')
    assert.throws(() => light.privateEnvironment(data), error => error.message.includes(failure) && error.stderr.toString().includes(failure), 'privateEnvironment must surface the original PowerShell error in its message and stderr: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  }
}
`
const native = String.raw`import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = process.env.CRAFT_FIXTURE_ROOT
const light = await import(pathToFileURL(join(root, 'lightcraft/server/install.mjs')))
const photo = await import(pathToFileURL(join(root, 'photocraft/server/install.mjs')))
const data = join(root, 'data')
const photoData = join(root, 'photo-data')
const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const withoutModules = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'))
const READ = "'{0} {1}' -f [Security.Principal.WindowsIdentity]::GetCurrent().User.Value, (Get-Acl -LiteralPath $env:CRAFT_ACL_PATH).GetSecurityDescriptorSddlForm('Owner,Access')"
const acl = (path, env = withoutModules) => {
  const [account, list] = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + READ], { env: { ...env, CRAFT_ACL_PATH: path }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split(' ')
  return list.replaceAll(account, 'ACCOUNT')
}
const PRIVATE = 'O:ACCOUNTD:PAI(A;OICI;FA;;;ACCOUNT)'
const isPrivate = (path, words) => {
  const list = acl(path)
  assert.equal(list, PRIVATE, words + '; the folder reads ' + list)
}
if (process.argv[2] === 'repeat-private') {
  const failures = []
  const hold = (words, act) => {
    try {
      act()
    } catch (error) {
      failures.push(words + ': ' + String(error.stderr || error.message).split('\n').map(line => line.trim()).find(line => line !== ''))
    }
  }
  hold('LightCraft', () => {
    const first = light.privateEnvironment(data)
    isPrivate(first.LIGHTCRAFT_CONFIG_DIR, 'privateEnvironment must leave the config folder owned by the account, its list protected and holding one rule, the account in full control: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
    const second = light.privateEnvironment(data)
    assert.equal(first.LIGHTCRAFT_CONFIG_DIR, second.LIGHTCRAFT_CONFIG_DIR, 'privateEnvironment must reuse the same config dir on every call: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
    assert.notEqual(first.TMPDIR, second.TMPDIR, 'privateEnvironment must give each call its own TMPDIR: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
    isPrivate(first.LIGHTCRAFT_CONFIG_DIR, 'a second privateEnvironment must leave the config folder with the owner and the list the first call gave it: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
    execFileSync('icacls', [first.LIGHTCRAFT_CONFIG_DIR, '/grant', '*S-1-5-32-545:(OI)(CI)RX'], { stdio: 'ignore' })
    assert.notEqual(acl(first.LIGHTCRAFT_CONFIG_DIR), PRIVATE, 'the scene: icacls must have given the Users group a rule on the config folder')
    light.privateEnvironment(data)
    isPrivate(first.LIGHTCRAFT_CONFIG_DIR, 'a directory that stopped being private must have its ACL set again, to the owner and the list the first call gave it: see privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs')
  })
  hold('PhotoCraft', () => {
    const control = dirname(photo.prepareControl(photoData))
    isPrivate(control, 'prepareControl must leave the control folder owned by the account, its list protected and holding one rule, the account in full control: see windowsPrivate in src/integrations/extensions/bundled/photocraft/server/install.mjs')
    photo.prepareControl(photoData)
    isPrivate(control, 'a second prepareControl in the same data folder must go through and leave the control folder with the owner and the list the first call gave it: see windowsPrivate in src/integrations/extensions/bundled/photocraft/server/install.mjs')
  })
  assert.deepEqual(failures, [], 'on a real Windows the private-folder helpers must hold when they meet a folder they already made private')
} else {
  const handed = process.env.PSModulePath
  let stumbled = false
  try {
    acl(root, process.env)
  } catch {
    stumbled = true
  }
  if (!stumbled) process.exit(3)
  light.privateEnvironment(data)
  const token = photo.prepareControl(photoData)
  writeFileSync(token, 'a'.repeat(64))
  assert.equal(photo.readPrivateToken(token), 'a'.repeat(64), 'readPrivateToken must return the token written to the control file: see readPrivateToken in src/integrations/extensions/bundled/photocraft/server/install.mjs')
  assert.equal(process.env.PSModulePath, handed, 'the ACL helpers must strip PSModulePath from the child environment only and leave process.env untouched: see powershellEnvironment in src/integrations/extensions/bundled/shared/powershell.mjs')
}
`
try {
  const bin = join(scratch, 'bin')
  const system = join(scratch, 'system')
  const powershell = join(system, 'System32', 'WindowsPowerShell', 'v1.0')
  if (!windows) {
    mkdirSync(bin, { recursive: true })
    mkdirSync(powershell, { recursive: true })
    const fakeModule = join(scratch, 'powershell.mjs')
    writeFileSync(fakeModule, fake)
    const launcher = `#!/bin/sh\nexec node '${fakeModule.replaceAll("'", "'\\''")}' "$@"\n`
    for (const directory of [bin, powershell]) {
      writeFileSync(join(directory, 'powershell.exe'), launcher)
      chmodSync(join(directory, 'powershell.exe'), 0o755)
    }
  }
  const privateScript = (name: string): string => {
    const text = readFileSync(join(shippedExtension(name, join(scratch, 'scripts', name)), 'server', 'install.mjs'), 'utf8')
    return /function windowsPrivate\(path, create\) \{\s*const script = create\s*\? '([^']+)'/.exec(text)?.[1]?.replace(`${name.toUpperCase()}_PRIVATE_PATH`, 'PRIVATE_PATH') ?? `no windowsPrivate script in ${name}`
  }
  assert.equal(privateScript('filmcraft'), privateScript('photocraft'), 'FilmCraft must make its control folder private with the script PhotoCraft uses, which the repeat-private case runs on Windows; the helper that runs FilmCraft\'s is reached only by launching FilmCraft: see windowsPrivate in src/integrations/extensions/bundled/filmcraft/server/install.mjs')
  let failed = 0
  for (const name of selected) {
    if (windows && name === 'original-error') {
      noteProofSkip('craft-windows-acl', 'original-error: the leg needs a PowerShell that fails on demand; the stand-in that plays one on macOS and Linux is a shell script, and on Windows the helpers start the system powershell.exe')
      continue
    }
    if (windows && name === 'clean-environment' && newerModules === undefined) {
      noteProofSkip('craft-windows-acl', 'clean-environment: this machine has no PowerShell 7 module folder, so no PSModulePath makes Windows PowerShell 5.1 stumble')
      continue
    }
    const folder = join(scratch, name)
    mkdirSync(folder)
    for (const extension of ['lightcraft', 'photocraft']) shippedExtension(extension, join(folder, extension))
    const file = join(folder, 'runner.mjs')
    writeFileSync(file, windows ? native : runner)
    const result = spawnSync('node', [file, name], {
      encoding: 'utf8', timeout: windows ? 120000 : 30000,
      env: windows
        ? { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath')), PSModulePath: newerModules ?? '', CRAFT_FIXTURE_ROOT: folder }
        : {
            ...process.env, PATH: bin + delimiter + process.env.PATH, SystemRoot: system,
            PSModulePath: String.raw`C:\Program Files\WindowsApps\Microsoft.PowerShell_7\Modules`,
            PsModulePath: String.raw`C:\Program Files\WindowsApps\Microsoft.PowerShell_7\Modules`,
            CRAFT_FIXTURE_ROOT: folder, CRAFT_FIXTURE_LOG: join(folder, 'calls.jsonl'), CRAFT_FIXTURE_STATE: join(folder, 'state.json'),
          },
    })
    if (windows && name === 'clean-environment' && result.status === 3) {
      noteProofSkip('craft-windows-acl', `clean-environment: a Windows PowerShell 5.1 handed PSModulePath=${newerModules} still read an ACL here, so the scene is not live on this machine`)
      continue
    }
    if (result.status !== 0) {
      failed++
      console.error(`FAIL ${name}: exit ${result.status}\n${result.stderr || result.error}\nthe failing assertion ran in runner.mjs against privateEnvironment in src/integrations/extensions/bundled/lightcraft/server/install.mjs and prepareControl in src/integrations/extensions/bundled/photocraft/server/install.mjs`)
    } else console.log(`PASS ${name}: exit 0`)
  }
  assert.equal(failed, 0, 'Windows ACL fixtures failed: read the FAIL lines above for the case and its assertion; the code under test is in src/integrations/extensions/bundled/lightcraft/server/install.mjs and src/integrations/extensions/bundled/photocraft/server/install.mjs')
} finally { rmSync(scratch, { recursive: true, force: true }) }
