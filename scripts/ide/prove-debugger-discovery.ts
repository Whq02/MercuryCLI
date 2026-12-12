#!/usr/bin/env bun
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'

;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }
const { builtinAdapters } = await import('../../src/integrations/debugger/client/builtins.ts')
const { resolveAdapter, settleDapAdapterProbes } = await import('../../src/integrations/debugger/client/adapters.ts')
const { adapterProgramSearch, gdbProbeFromMemo, lldbDapFromMemo, resolveLldbDap } = await import('../../src/integrations/debugger/client/probes.ts')
let failures = 0
function check(name: string, held: boolean): void {
  if (!held) failures++
  console.log(`[${held ? 'PASS' : 'FAIL'}] ${name}`)
}
const root = mkdtempSync(join(tmpdir(), 'adapter-search-'))
const bin = join(root, 'bin')
const at = (name: string): string => join(bin, process.platform === 'win32' ? `${name}.exe` : name)
function install(name: string): void {
  writeFileSync(at(name), '')
  chmodSync(at(name), 0o755)
}
try {
  mkdirSync(bin)
  const env = { PATH: bin, HOME: root, MERCURY_CONFIG_DIR: root }
  await withFrozenEnv(env, async () => {
    check('the initial catalogue finds neither stand-in', !builtinAdapters('memo').go && lldbDapFromMemo() === null)
    install('dlv')
    install('lldb-dap')
    check('another catalogue read uses the same absent answer', !builtinAdapters('memo').go)
    check('the next live resolution finds an adapter installed during the session', resolveAdapter('go')?.command === 'dlv' && resolveLldbDap()?.path === at('lldb-dap'))
    rmSync(at('dlv'))
    check('a catalogue read shares the successful lookup too', !!builtinAdapters('memo').go)
    check('the next live resolution sees removal', resolveAdapter('go') === null && !builtinAdapters('memo').go)
    const custom = { ...env, MERCURY_DAP_ADAPTERS: JSON.stringify({ go: { command: 'custom-dlv' } }) }
    check('adapter decisions are not in the executable snapshot', withFrozenEnv(custom, () => resolveAdapter('go')?.command) === 'custom-dlv' && resolveAdapter('go') === null)
    install('dlv')
    await settleDapAdapterProbes()
    check('the health refresh sees a new executable without a restart', !!builtinAdapters('memo').go)
  })
  const calls: string[] = []
  const search = adapterProgramSearch(path => {
    calls.push(path)
    return path === at('dlv')
  })
  const firstCwd = process.cwd()
  withFrozenEnv({ PATH: bin, HOME: root, MERCURY_CONFIG_DIR: root }, () => {
    const table = builtinAdapters('memo', search)
    const once = calls.length
    const again = builtinAdapters('memo', search)
    const gdb = gdbProbeFromMemo(search)
    check('two catalogues and the GDB keyword share hits and misses in one search world', !!table.go && !!again.go && !gdb.viable && once > 1 && calls.length === once)
    withFrozenEnv({ PATH: root }, () => check('a different PATH loses the previous answer', search.find('dlv', 'memo') === undefined && calls.length > once))
    const before = calls.length
    check('returning to the previous PATH starts a new snapshot', search.find('dlv', 'memo') === at('dlv') && calls.length > before)
    try {
      const count = calls.length
      process.chdir(root)
      search.find('dlv', 'memo')
      check('a cwd change starts another walk', calls.length > count)
    } finally { process.chdir(firstCwd) }
    search.find('dlv', 'memo')
    const count = calls.length
    search.refresh()
    search.find('dlv', 'memo')
    check('an explicit refresh reads the same PATH again', calls.length > count)
  })
} finally {
  rmSync(root, { recursive: true, force: true })
}
process.exitCode = failures === 0 ? 0 : 1
