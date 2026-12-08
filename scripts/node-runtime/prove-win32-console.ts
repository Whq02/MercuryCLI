#!/usr/bin/env bun
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { vendoredNodeIn } from '../lib/vendoredNode.ts'
import { join } from 'node:path'
import {
  chcpSpawnShape,
  decideWin32ConsoleUtf8,
  ensureWin32ConsoleUtf8,
  parseChcpCodepage,
  restoreWin32ConsoleNow,
  UTF8_CODEPAGE,
  _resetWin32ConsoleForTest,
  type Win32ConsoleSyscalls,
} from '../../src/platform/node-runtime/win32Console.js'
import { flagEnabled } from '../../src/platform/substrate/flagRegistry.js'

const ROOT = join(import.meta.dir, '..', '..')
let failures = 0
const win32FailHint =
  'fix: the seam is decideWin32ConsoleUtf8, parseChcpCodepage, chcpSpawnShape, ensureWin32ConsoleUtf8 and restoreWin32ConsoleNow in src/platform/node-runtime/win32Console.ts (the MERCURY_WIN32_UTF8 entry is in FLAG_REGISTRY); change the function this check names, or rebuild dist with bun run build.ts for the bundle checks'
const check = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${cond || !detail ? '' : ` — ${detail}`}${cond ? '' : ` — ${win32FailHint}`}`)
  if (!cond) failures++
}
const section = (s: string): void => console.log(`\n── ${s} ──`)

section('(1) decide matrix — win32-gated · TTY-gated · opt-out')
{
  const d1 = decideWin32ConsoleUtf8('darwin', true, {})
  check('darwin ⇒ no engage (not-win32)', !d1.engage && d1.reason === 'not-win32')
  const d2 = decideWin32ConsoleUtf8('linux', true, {})
  check('linux ⇒ no engage', !d2.engage)
  const d3 = decideWin32ConsoleUtf8('win32', false, {})
  check('win32 non-TTY ⇒ no engage (no-tty)', !d3.engage && d3.reason === 'no-tty')
  const d4 = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8: '0' })
  check('win32 TTY =0 ⇒ no engage (opted-out)', !d4.engage && d4.reason === 'opted-out')
  const d5 = decideWin32ConsoleUtf8('win32', true, {})
  check('win32 TTY ⇒ engage', d5.engage)
  const d6 = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8: '1' })
  check('win32 TTY =1 ⇒ engage', d6.engage)
  const OFF = ['0', 'false', 'no', 'off', 'FALSE', 'No', 'OFF', 'Off', ' off ', '"off"', "'0'", '"False"']
  const ON = ['1', 'true', 'yes', 'on', '', ' ', '2', '00', 'disabled', 'none', 'offf', 'n', 'o ff']
  const registry = (value: string | undefined): boolean => {
    const kept = process.env.MERCURY_WIN32_UTF8
    if (value === undefined) delete process.env.MERCURY_WIN32_UTF8
    else process.env.MERCURY_WIN32_UTF8 = value
    try {
      return flagEnabled('MERCURY_WIN32_UTF8')
    } finally {
      if (kept === undefined) delete process.env.MERCURY_WIN32_UTF8
      else process.env.MERCURY_WIN32_UTF8 = kept
    }
  }
  const stillOn = OFF.filter(word => decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8: word }).engage)
  check(`the four off words, in any case, quoted or padded, opt out (${OFF.length} spellings)`, stillOn.length === 0, `still engaged: ${JSON.stringify(stillOn)}`)
  const reasons = new Set(OFF.map(word => { const d = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8: word }); return d.engage ? 'engaged' : d.reason }))
  check('each of them is stated as opted-out', reasons.size === 1 && reasons.has('opted-out'), [...reasons].join(','))
  const wronglyOff = ON.filter(word => !decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8: word }).engage)
  check(`unset and every other value stay on (${ON.length} values)`, wronglyOff.length === 0 && decideWin32ConsoleUtf8('win32', true, {}).engage, `opted out: ${JSON.stringify(wronglyOff)}`)
  const apart = [undefined, ...OFF, ...ON].filter(value => registry(value) !== decideWin32ConsoleUtf8('win32', true, value === undefined ? {} : { MERCURY_WIN32_UTF8: value }).engage)
  check('the seam and the flag registry read the switch by one rule', apart.length === 0, `they differ on: ${JSON.stringify(apart)}`)
  const d7 = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8_PRESET: '1' })
  check('win32 TTY launcher-preset ⇒ no engage (launcher-preset)', !d7.engage && d7.reason === 'launcher-preset')
  const d8 = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8_PRESET: '1', MERCURY_WIN32_UTF8: '0' })
  check('opt-out outranks the preset marker in the stated reason', !d8.engage && d8.reason === 'opted-out')
  const d9 = decideWin32ConsoleUtf8('win32', true, { MERCURY_WIN32_UTF8_PRESET: '' })
  check('an empty preset marker does not skip (only =1)', d9.engage)
}

section('(2) chcp output parsing — localized, garbage, null')
check('en-US: "Active code page: 437"', parseChcpCodepage('Active code page: 437\r\n') === 437)
check('de-DE trailing dot: "Aktive Codepage: 850."', parseChcpCodepage('Aktive Codepage: 850.\r\n') === 850)
check('es-ES: "Página de códigos activa: 65001"', parseChcpCodepage('Página de códigos activa: 65001') === 65001)
check('no number ⇒ null', parseChcpCodepage('no digits here') === null)
check('null ⇒ null', parseChcpCodepage(null) === null)
check('empty ⇒ null', parseChcpCodepage('') === null)

section('(3) performer + restore honesty (injected chcp seam)')

interface Call {
  arg: string | undefined
}
function seam(prevOutput: string | null, setOutput: string | null): { calls: Call[]; sys: Win32ConsoleSyscalls } {
  const calls: Call[] = []
  return {
    calls,
    sys: {
      chcp: arg => {
        calls.push({ arg })
        return arg === undefined ? prevOutput : setOutput
      },
    },
  }
}
const WIN_TTY = { platform: 'win32', stdoutIsTTY: true, env: {} as Record<string, string | undefined> }

{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 437', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  check('prev 437 ⇒ engaged + changed + restore armed', o.engaged && o.previous === 437 && o.changed && o.restoreArmed)
  check('exactly query + set calls (no more)', calls.length === 2 && calls[0]!.arg === undefined && calls[1]!.arg === String(UTF8_CODEPAGE))
  check('an exit restore was registered', exits.length === 1)
  exits[0]!()
  check('exit restore ran chcp back to 437', calls.length === 3 && calls[2]!.arg === '437')
  exits[0]!()
  restoreWin32ConsoleNow(sys)
  check('restore is exactly-once (second call is a no-op)', calls.length === 3)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 850', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  exits[0]?.()
  check('chcp says 850 ⇒ set, and 850 put back at exit, as it was', o.previous === 850 && o.changed && o.restoreArmed && calls.map(call => call.arg ?? 'query').join(',') === 'query,65001,850', calls.map(call => call.arg ?? 'query').join(','))
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 65001', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  check('chcp says 65001 ⇒ the set is made all the same, one call (chcp prints the INPUT page: a console can stand at input 65001 and output 850, and the output page draws)', calls.map(call => call.arg ?? 'query').join(',') === 'query,65001', calls.map(call => call.arg ?? 'query').join(','))
  check('and nothing is put back at exit: the half that may have changed is the half nobody read', o.engaged && o.previous === UTF8_CODEPAGE && !o.changed && !o.restoreArmed && exits.length === 0)
  restoreWin32ConsoleNow(sys)
  check('a restore asked for by hand does nothing there either', calls.length === 2)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 65001', null)
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: () => {} })
  check('a set that fails there is silent: the start goes on, nothing armed', o.engaged && !o.changed && !o.restoreArmed && calls.length === 2)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('kein parsebarer text', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  check('unparseable prev ⇒ set WITHOUT restore (deliberate)', o.engaged && o.previous === null && o.changed && !o.restoreArmed)
  check('no exit hook when previous is unknown', exits.length === 0)
  restoreWin32ConsoleNow(sys)
  check('restore refuses to run blind', calls.length === 2)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam(null, null)
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: () => {} })
  check('query failure ⇒ still attempts the set, reports unchanged', o.engaged && o.previous === null && !o.changed && !o.restoreArmed)
  check('both syscalls attempted, none repeated', calls.length === 2)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 437', 'Active code page: 65001')
  const o = ensureWin32ConsoleUtf8(sys, { platform: 'darwin', stdoutIsTTY: true, env: {} })
  check('non-win32 ⇒ ZERO syscalls', !o.engaged && calls.length === 0)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 437', 'Active code page: 65001')
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, env: { MERCURY_WIN32_UTF8: '0' } })
  check('=0 opt-out ⇒ ZERO syscalls', !o.engaged && calls.length === 0)
}
for (const word of ['false', 'no', 'off', 'OFF']) {
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 437', 'Active code page: 65001')
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, env: { MERCURY_WIN32_UTF8: word } })
  check(`=${word} opt-out ⇒ ZERO syscalls`, !o.engaged && calls.length === 0, `engaged=${o.engaged} calls=${calls.length}`)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 65001', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const o = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, env: { MERCURY_WIN32_UTF8_PRESET: '1' }, registerExit: fn => exits.push(fn) })
  check('launcher-preset ⇒ ZERO syscalls (even the query is skipped)', !o.engaged && calls.length === 0)
  check('launcher-preset ⇒ no restore armed, no exit hook', !o.restoreArmed && exits.length === 0)
}
{
  _resetWin32ConsoleForTest()
  const { calls, sys } = seam('Active code page: 437', 'Active code page: 65001')
  const exits: Array<() => void> = []
  const first = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  const second = ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  check('idempotent — the second call returns the latched outcome, no extra syscalls', first === second && calls.length === 2 && exits.length === 1)
}


section('(5) a direct Windows boot sets the console before the splash without opening the app')
{
  const dist = join(ROOT, 'dist')
  const entry = join(dist, 'mercury.mjs')
  const probe = `
    import cp from 'node:child_process'
    import { statSync, writeSync } from 'node:fs'
    import { registerHooks, syncBuiltinESMExports } from 'node:module'
    import { pathToFileURL } from 'node:url'
    const calls = []
    let liveSet = false
    let bytes = 0
    const entry = pathToFileURL(process.argv[1])
    const dir = new URL('.', entry).href
    registerHooks({ load(url, context, next) {
      if (url.startsWith(dir) && url.endsWith('.mjs')) bytes += statSync(new URL(url)).size
      return next(url, context)
    } })
    cp.spawnSync = (exe, args, opts) => {
      if (exe.endsWith('chcp.com')) {
        calls.push([args[0] || 'query', Object.keys(opts.env).sort()])
        if (args.length === 0) {
          const original = cp.spawnSync
          cp.spawnSync = (file, argv, options) => {
            if (file.endsWith('chcp.com') && argv[0] === '65001') liveSet = true
            return original(file, argv, options)
          }
          syncBuiltinESMExports()
        }
        return { status: 0, stdout: '65001' }
      }
      throw new Error('unexpected child before splash: ' + exe)
    }
    cp.spawn = (exe, args) => {
      if (args[0]?.endsWith('splash.mjs')) {
        writeSync(1, JSON.stringify({ calls, bytes, liveSet }) + '\\n')
        process.exit(0)
      }
      throw new Error('unexpected child before splash: ' + exe)
    }
    syncBuiltinESMExports()
    for (const stream of [process.stdin, process.stdout]) Object.defineProperty(stream, 'isTTY', { value: true })
    Object.defineProperty(process, 'platform', { value: 'win32' })
    for (const name of ['MERCURY_SPLASH_HANDOFF', 'MERCURY_ALT_HELD', 'MERCURY_NO_BANNER', 'MERCURY_SPLASH', 'MERCURY_WIN32_UTF8_PRESET', 'MERCURY_WIN32_UTF8']) delete process.env[name]
    await import(entry.href)
  `
  const node = vendoredNodeIn(dist)
  const boot = spawnSync(existsSync(node) ? node : 'node', ['--input-type=module', '-e', probe, entry], { encoding: 'utf8', timeout: 15_000 })
  const saw = JSON.parse(boot.stdout.trim() || '{}') as { calls?: [string, string[]][]; bytes?: number; liveSet?: boolean }
  check(`the built Windows path queries and sets chcp with only SystemRoot before splash (child status ${boot.status})`, boot.status === 0 && JSON.stringify(saw.calls) === JSON.stringify([['query', ['SystemRoot']], ['65001', ['SystemRoot']]]))
  check('the code-page set uses the current Node spawnSync binding after syncBuiltinESMExports', saw.liveSet === true, 'preserve live Node imports in build.ts; a plain constant captures the first spawnSync even after Node updates the binding')
  check(`the splash did not load the app (${saw.bytes ?? 0} bundle bytes, ceiling 2 MiB)`, saw.bytes !== undefined && saw.bytes < 2 * 1024 * 1024)
}

section('(7) the chcp spawn shape — the console must be OURS')
{
  const shape = chcpSpawnShape({ SystemRoot: 'C:\\WINDOWS' })
  check(
    'windowsHide is FALSE (CREATE_NO_WINDOW re-aims chcp at a throwaway console — the inert-seam class)',
    shape.options.windowsHide === false,
  )
  check('the exe is System32 chcp.com under the env SystemRoot', shape.exe.startsWith('C:\\WINDOWS') && shape.exe.endsWith('chcp.com') && shape.exe.includes('System32'))
  check('the spawn is bounded (timeout armed, ≤ 5s)', shape.options.timeout > 0 && shape.options.timeout <= 5_000)
  check('SystemRoot absent falls back to C:\\Windows', chcpSpawnShape({}).exe.startsWith('C:\\Windows'))
}

section('(8) input and output pages are separate: the query sees input, the set changes both')
for (const row of [
  { input: 65001, output: 850, end: 65001, calls: 'query,65001' },
  { input: 850, output: 850, end: 850, calls: 'query,65001,850' },
  { input: 65001, output: 65001, end: 65001, calls: 'query,65001' },
  { input: 850, output: 65001, end: 850, calls: 'query,65001,850' },
]) {
  _resetWin32ConsoleForTest()
  let input = row.input
  let output = row.output
  const calls: string[] = []
  const exits: Array<() => void> = []
  const sys: Win32ConsoleSyscalls = { chcp: arg => {
    calls.push(arg ?? 'query')
    if (arg !== undefined) input = output = Number(arg)
    return `Active code page: ${input}`
  } }
  ensureWin32ConsoleUtf8(sys, { ...WIN_TTY, registerExit: fn => exits.push(fn) })
  check(`input ${row.input}, output ${row.output}: both UTF-8 before paint`, input === 65001 && output === 65001)
  exits.forEach(exit => exit())
  restoreWin32ConsoleNow(sys)
  check(`input ${row.input}, output ${row.output}: the ruled exit and call count`, input === row.end && output === row.end && calls.join(',') === row.calls, `${input}/${output} ${calls.join(',')}`)
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ WIN32 CONSOLE SEAM PROOFS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
