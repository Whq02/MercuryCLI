import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MercuryError } from '../../sdk/src/index.ts'
import { executableOf } from '../../sdk/src/executable.ts'
import { PYTHON } from './runtime.ts'

const root = resolve(import.meta.dir, '../..')
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-managed-command-')))
const VERSION = '9.9.9'
const GIT_BASH_COMMAND = '#!/bin/sh\n# mercury-managed-command v1 — the stable Mercury command.\nexit 9\n'
const EARLIER_GIT_BASH_COMMAND = '#!/bin/sh\n# mercury-managed-shim v3 — the stable Mercury command.\nexit 9\n'
const THE_CALLERS = '#!/bin/sh\necho the caller wrote this\n'
const NATIVE_COMMAND = 'MZ a copy of the current version\'s launcher'
const NO_INSTALL = "is Mercury's managed command, but the install it points at was not found"

type Answer = { argv?: string[]; refusal?: string }
type Home = { command: string; bundle: string[]; env: Record<string, string> }

function windowsHome(name: string, text: string, installed = true, file = 'mercury'): Home {
  const home = join(scratch, name, 'home')
  const bin = join(home, 'AppData', 'Local', 'Mercury', 'bin')
  const payload = join(home, '.mercury', 'versions', VERSION)
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(payload, 'vendor', 'node'), { recursive: true })
  writeFileSync(join(payload, 'mercury.mjs'), '')
  writeFileSync(join(payload, 'vendor', 'node', 'node.exe'), '')
  if (installed) writeFileSync(join(home, '.mercury', 'versions', 'current.txt'), `${VERSION}\n`)
  writeFileSync(join(bin, file), text)
  return { command: join(bin, file), bundle: [join(payload, 'vendor', 'node', 'node.exe'), join(payload, 'mercury.mjs')], env: { USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD' } }
}

const failures: string[] = []
try {
  const current = windowsHome('current', GIT_BASH_COMMAND)
  const earlier = windowsHome('earlier', EARLIER_GIT_BASH_COMMAND)
  const callers = windowsHome('callers', THE_CALLERS)
  const emptied = windowsHome('emptied', GIT_BASH_COMMAND, false)
  const native = windowsHome('native', NATIVE_COMMAND, true, 'mercury.exe')
  const expectations: [string, Home, (answer: Answer, home: Home) => boolean][] = [
    ['the Git Bash command of this release resolves to the installed bundle on the Node the version carries', current, (answer, home) => JSON.stringify(answer.argv) === JSON.stringify(home.bundle)],
    ['the Git Bash command an earlier release wrote resolves to the installed bundle', earlier, (answer, home) => JSON.stringify(answer.argv) === JSON.stringify(home.bundle)],
    ["a file of the caller's own under that name is started as named", callers, (answer, home) => JSON.stringify(answer.argv) === JSON.stringify([home.command])],
    ['the Git Bash command of this release with no install behind it is refused as the managed command it is', emptied, answer => answer.refusal?.includes(NO_INSTALL) === true],
    ['the native stable command mercury.exe is started as named, since it follows the version pointer itself', native, (answer, home) => JSON.stringify(answer.argv) === JSON.stringify([home.command])],
  ]
  const roads: [string, (home: Home) => { executable: string | null; env: Record<string, string>; cwd: string }][] = [
    ['named as the executable', home => ({ executable: home.command, env: home.env, cwd: scratch })],
    ['named in MERCURY_BIN', home => ({ executable: null, env: { ...home.env, MERCURY_BIN: home.command }, cwd: scratch })],
  ]
  const cases = expectations.flatMap(([label, home, holds]) => roads.map(([road, call]) => ({ label: `${label}, ${road}`, home, holds, call: call(home) })))
  const typescript: Answer[] = cases.map(({ call }) => {
    try { return { argv: executableOf(call.executable ?? undefined, call.env, call.cwd, 'win32') } }
    catch (error) { if (!(error instanceof MercuryError)) throw error; return { refusal: error.message } }
  })
  const py = spawnSync(PYTHON, [join(root, 'scripts/sdk/python-managed-command.py')], { cwd: root, input: JSON.stringify(cases.map(({ call }) => call)), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(root, 'sdk-py/src') }, encoding: 'utf8', timeout: 30000 })
  assert.equal(py.status, 0, `scripts/sdk/python-managed-command.py exited ${py.status ?? py.signal}: ${py.stderr}`)
  const python = JSON.parse(py.stdout) as Answer[]
  for (const [language, answers, source] of [['TypeScript', typescript, 'sdk/src/executable.ts'], ['Python', python, 'sdk-py/src/mercury_cli_sdk/executable.py']] as const) {
    cases.forEach(({ label, home, holds }, at) => {
      const name = `${language}: ${label}`
      if (holds(answers[at]!, home)) { console.log(`PASS ${name}`); return }
      failures.push(name)
      console.error(`FAIL ${name}\nresolved: ${JSON.stringify(answers[at])}\nChange: the reader of a managed command file in ${source} so it takes the words isManagedCommand takes in src/platform/update-channel/installLayout.ts, and no other`)
    })
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
assert.deepEqual(failures, [], `these managed-command checks failed: ${JSON.stringify(failures)}; each FAIL line above says what to change`)
