#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { PIPE_PAGE_LINE, pipePageDue, pipePageRow } from '../../src/platform/health/pipePage.ts'
import { consolePageFound, ensureWin32ConsoleUtf8 } from '../../src/platform/node-runtime/win32Console.ts'
import { noteProofSkip } from '../lib/captureDriver.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✅ ${name}`)
  else {
    failures++
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('the decision, on every system: the platform, the page found, a console or not')
check('Windows, page 850, a console: the row is due', pipePageDue('win32', 850, true))
check('Windows, page 437, a console: the row is due', pipePageDue('win32', 437, true))
for (const [platform, page, attached, why] of [
  ['win32', 65001, true, 'Windows on UTF-8'],
  ['win32', null, true, 'Windows with no page found'],
  ['win32', 850, false, 'Windows with no console'],
  ['linux', 850, true, 'Linux'],
  ['darwin', 850, true, 'macOS'],
] as const) {
  check(`${why}: nothing`, !pipePageDue(platform, page, attached))
}

console.log("the row's words, for each policy the two PowerShells can read")
const ps7 = (effective: string) => ({ shell: 'PowerShell 7', effective })
const ps51 = (effective: string) => ({ shell: 'Windows PowerShell', effective })
const cases = [
  { why: 'both run a profile', policies: [ps7('RemoteSigned'), ps51('RemoteSigned')], fix: `Put this line in your PowerShell profile (the file $PROFILE names), then open a new window: ${PIPE_PAGE_LINE}` },
  { why: '7 runs one and 5.1 is Restricted', policies: [ps7('RemoteSigned'), ps51('Restricted')], fix: `In PowerShell 7, put this line in your profile (the file $PROFILE names), then open a new window. Windows PowerShell's script policy is Restricted, so it runs no profile: there, type the line in the window, and it holds for that window. The line: ${PIPE_PAGE_LINE}` },
  { why: 'both Restricted', policies: [ps7('Restricted'), ps51('Restricted')], fix: `The script policy of PowerShell 7 and Windows PowerShell is Restricted, so they run no profile: type this line in the window, and it holds for that window: ${PIPE_PAGE_LINE}` },
  { why: 'only 5.1, Restricted', policies: [ps51('Restricted')], fix: `Windows PowerShell's script policy is Restricted, so it runs no profile: type this line in the window, and it holds for that window: ${PIPE_PAGE_LINE}` },
  { why: 'only 5.1, AllSigned', policies: [ps51('AllSigned')], fix: `Windows PowerShell's script policy is AllSigned, so it runs no unsigned profile: type this line in the window, and it holds for that window: ${PIPE_PAGE_LINE}` },
  { why: 'no policy read', policies: [], fix: `Type this line in the PowerShell window, and it holds for that window: ${PIPE_PAGE_LINE}` },
]
for (const { why, policies, fix } of cases) {
  const row = pipePageRow(850, policies)
  check(`${why}: the fix as ruled`, row.fix === fix, row.fix)
  const words = row.evidence + row.fix
  check(`${why}: $PROFILE is named only where a profile runs`, words.includes('$PROFILE') === policies.some(policy => policy.effective === 'RemoteSigned'))
  check(`${why}: no advice to change the policy`, !/Set-ExecutionPolicy|ExecutionPolicy -|allow scripts|change (the|your) (script )?policy/i.test(words))
  check(`${why}: every character is ASCII, so it reads right in the very pipe it speaks of`, /^[\x20-\x7e]*$/.test(words))
}
const row = pipePageRow(850, [ps7('RemoteSigned'), ps51('Restricted')])
check('the evidence names the page, both PowerShells and both directions', row.evidence.includes('code page 850') && row.evidence.includes('Windows PowerShell 5.1 and PowerShell 7 read what Mercury writes as page 850') && row.evidence.includes('sends text piped into Mercury'), row.evidence)
check('the line is UTF-8 without a mark, never [Text.Encoding]::UTF8', PIPE_PAGE_LINE === '$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new()' && !(row.evidence + row.fix).includes('[Text.Encoding]::UTF8'))

console.log('where the runtime finds the page')
const asked: string[] = []
const consoleOn = (page: string) => ({
  chcp: (arg?: string) => {
    asked.push(arg ?? 'read')
    return `Active code page: ${arg ?? page}`
  },
})
check('the page the launcher handed wins, and nothing is asked', consolePageFound({ MERCURY_WIN32_CONSOLE_PAGE: '850', MERCURY_WIN32_UTF8_PRESET: '1' }, consoleOn('65001')) === 850 && asked.length === 0, asked.join(','))
check('a launcher that switched and handed no page: no page', consolePageFound({ MERCURY_WIN32_UTF8_PRESET: '1' }, consoleOn('65001')) === null && asked.length === 0, asked.join(','))
check('nothing switched: the page chcp reads', consolePageFound({}, consoleOn('437')) === 437)
ensureWin32ConsoleUtf8(consoleOn('850'), { platform: 'win32', stdoutIsTTY: true, env: {}, registerExit: () => {} })
check("the runtime's own switch: the page it found, not the page it set", consolePageFound({}, consoleOn('65001')) === 850)

console.log('the health section')
if (process.platform === 'win32') {
  const { interfaceChecks } = await import('../../src/platform/health/sections/interface.ts')
  const { readWindowsScriptPolicies } = await import('../../src/platform/update-channel/installLayout.ts')
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true })
  process.env.MERCURY_WIN32_CONSOLE_PAGE = '850'
  const listed = interfaceChecks().find(spec => spec.id === 'iface-pipe-page')
  const started = performance.now()
  const ran = listed ? await listed.run() : null
  const took = performance.now() - started
  const expected = pipePageRow(850, readWindowsScriptPolicies())
  check('handed page 850: the row stands in INTERFACE as info, worded for the policies this box reads', ran !== null && ran.status === 'info' && ran.evidence === expected.evidence && ran.fix === expected.fix, JSON.stringify(ran))
  console.log(`  the row's policy read took ${took.toFixed(0)} ms here, off the event loop`)
  process.env.MERCURY_WIN32_CONSOLE_PAGE = '65001'
  check('handed page 65001: the row is gone, and no policy is read for it', !interfaceChecks().some(spec => spec.id === 'iface-pipe-page'))
} else {
  console.log('  not Windows: the section has no row to show here')
}

console.log('the policies read, as a plain new window has them, whichever window Mercury was started from')
if (process.platform === 'win32') {
  const { readWindowsScriptPolicies, readWindowsScriptPoliciesAsync } = await import('../../src/platform/update-channel/installLayout.ts')
  const newerModules = [join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'Modules'), ...(process.env.PSModulePath ?? '').split(delimiter).filter(folder => /powershell[_\\]7/i.test(folder))].find(folder => existsSync(folder))
  const handed = { PSModulePath: process.env.PSModulePath, PSExecutionPolicyPreference: process.env.PSExecutionPolicyPreference }
  const handDown = (name: keyof typeof handed, value: string | undefined): void => {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  handDown('PSModulePath', undefined)
  handDown('PSExecutionPolicyPreference', undefined)
  const plain = readWindowsScriptPolicies()
  const read = plain.map(reading => `${reading.shell} ${reading.effective}`).join(', ')
  const readAlike = async (why: string, name: keyof typeof handed, value: string): Promise<void> => {
    handDown(name, value)
    const readings = [readWindowsScriptPolicies(), await readWindowsScriptPoliciesAsync()]
    handDown(name, undefined)
    check(`${why}: the installer's reader and the row's read what a plain new window reads (${read})`, readings.every(found => JSON.stringify(found) === JSON.stringify(plain)), JSON.stringify(readings))
  }
  if (newerModules === undefined) {
    noteProofSkip('pipe-page-row', 'this machine has no PowerShell 7 module folder, so no module path a PowerShell 7 window hands down makes Windows PowerShell 5.1 stumble')
  } else {
    await readAlike("a PowerShell 7 window's module path handed down", 'PSModulePath', newerModules)
  }
  await readAlike('a window started with -ExecutionPolicy Bypass, its policy handed down', 'PSExecutionPolicyPreference', 'Bypass')
  await readAlike('a window started with -ExecutionPolicy Restricted, its policy handed down', 'PSExecutionPolicyPreference', 'Restricted')
  handDown('PSModulePath', handed.PSModulePath)
  handDown('PSExecutionPolicyPreference', handed.PSExecutionPolicyPreference)
} else {
  console.log('  not Windows: no script policy to read')
}

if (failures > 0) {
  console.log(`\n❌ ${failures} CHECK(S) FAILED`)
  process.exit(1)
}
console.log('\n✅ the PowerShell pipes row stands exactly where the page found is not UTF-8, worded for the policies read')
