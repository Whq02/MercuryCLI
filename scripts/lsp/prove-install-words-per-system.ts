#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { runWithCwdOverride } from '../../src/platform/files/cwd.ts'
import { compileDbRemedy, probeBuiltinClangd } from '../../src/integrations/lsp/clangdLane.ts'
import { probeRuff } from '../../src/integrations/lsp/ruffLane.ts'

const HINT = 'clangdInstallWords and compileDbRemedy in src/integrations/lsp/clangdLane.ts and ruffInstallWords in src/integrations/lsp/ruffLane.ts choose the words by process.platform'
const SYSTEMS = [
  {
    platform: 'win32',
    name: 'Windows',
    foreign: /\bbrew\b|\bapt\b|xcode-select|\bbear\b/,
    clangd: 'winget install LLVM.LLVM',
    ruff: 'winget install astral-sh.ruff',
    compileDb: 'compile_flags.txt',
  },
  {
    platform: 'darwin',
    name: 'macOS',
    foreign: /\bwinget\b|\bapt\b/,
    clangd: 'xcode-select --install · brew install llvm',
    ruff: 'brew install ruff',
    compileDb: '`bear -- make`',
  },
  {
    platform: 'linux',
    name: 'Linux',
    foreign: /\bwinget\b|\bbrew\b|xcode-select/,
    clangd: 'apt install clangd',
    ruff: 'pipx install ruff · uv tool install ruff',
    compileDb: '`bear -- make`',
  },
] as const
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'install-words-')))
const project = join(scratch, 'project')
const emptyPath = join(scratch, 'empty')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: string): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — the words: ${detail}; ${HINT}`}`)
}

try {
  mkdirSync(project)
  mkdirSync(emptyPath)
  for (const system of SYSTEMS) {
    Object.defineProperty(process, 'platform', { ...platform, value: system.platform })
    const [clangd, ruff] = runWithCwdOverride(project, () => withFrozenEnv({ PATH: emptyPath }, () => [probeBuiltinClangd({ skipSystemFallbacks: true }).reason ?? '', probeRuff().reason ?? '']))
    const compileDb = compileDbRemedy({})
    check(`${system.name}: a missing clangd is told ${system.clangd}, and nothing of another system`, clangd.includes(system.clangd) && !system.foreign.test(clangd), clangd)
    check(`${system.name}: a missing ruff is told ${system.ruff}, and nothing of another system`, ruff.includes(system.ruff) && !system.foreign.test(ruff), ruff)
    check(`${system.name}: a missing compile_commands.json is told cmake or ${system.compileDb}, and nothing of another system`, compileDb.includes(system.compileDb) && !system.foreign.test(compileDb), compileDb)
  }
} finally {
  Object.defineProperty(process, 'platform', platform)
  removeScratch(scratch)
}

console.log(`prove-install-words-per-system: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
