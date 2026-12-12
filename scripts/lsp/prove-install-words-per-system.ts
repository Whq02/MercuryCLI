#!/usr/bin/env bun
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeScratch } from '../lib/removeScratch.ts'
import { withFrozenEnv } from '../../src/platform/environment/hostEnv.ts'
import { runWithCwdOverride } from '../../src/platform/files/cwd.ts'
import { dapLaneRecords } from '../../src/platform/health/readiness.ts'
import { lldbDapInstallHint, netcoredbgInstallHint } from '../../src/integrations/debugger/client/probes.ts'
import { configureConventional } from '../../src/integrations/ide/cppBuild.ts'
import { compileDbRemedy, probeBuiltinClangd } from '../../src/integrations/lsp/clangdLane.ts'
import { probeRuff } from '../../src/integrations/lsp/ruffLane.ts'
import { serverCatalogueRecords } from '../../src/integrations/lsp/serverCatalogue.ts'
import { debugWithheldLine } from '../../src/screen/cockpit-gauges/harnessMap.ts'

const LSP_HINT = 'clangdInstallWords and compileDbRemedy in src/integrations/lsp/clangdLane.ts and ruffInstallWords in src/integrations/lsp/ruffLane.ts choose the words by process.platform'
const DAP_HINT = 'dapLaneRecords in src/platform/health/readiness.ts takes the debuggers\' words from lldbDapInstallHint, netcoredbgInstallHint and elixirDebugAdapterHint in src/integrations/debugger/client/probes.ts, and names the darwin toolchain on macOS alone'
const CMAKE_HINT = 'cmakeRemedy in src/integrations/ide/cppBuild.ts chooses the words by process.platform'
const CONFIGURE_HINT = 'configureConventional in src/integrations/ide/cppBuild.ts adds compileDbRemedy\'s words on Windows when its configure ends well and writes no compile_commands.json'
const CATALOGUE_HINT = 'the dart entry of SERVER_CATALOGUE in src/integrations/lsp/serverCatalogue.ts gives its Windows words in remedyWin32'
const HARNESS_HINT = 'debugWithheldLine in src/screen/cockpit-gauges/harnessMap.ts takes the native debugger\'s words from lldbDapInstallHint in src/integrations/debugger/client/probes.ts'
const SYSTEMS = [
  {
    platform: 'win32',
    name: 'Windows',
    foreign: /\bbrew\b|\bapt\b|xcode-select|\bbear\b/,
    clangd: 'winget install LLVM.LLVM',
    ruff: 'winget install astral-sh.ruff',
    compileDb: 'compile_flags.txt',
    cmakeExport: 'cmake -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmakeLists: 'cmake -B build -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmake: 'winget install Kitware.CMake',
    dart: 'winget install --id Google.DartSDK -e',
    elixir: 'debug_adapter.bat',
  },
  {
    platform: 'darwin',
    name: 'macOS',
    foreign: /\bwinget\b|\bapt\b/,
    clangd: 'xcode-select --install · brew install llvm',
    ruff: 'brew install ruff',
    compileDb: '`bear -- make`',
    cmakeExport: 'cmake -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmakeLists: 'cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmake: 'brew install cmake',
    dart: 'dart.dev/get-dart',
    elixir: 'brew install elixir-ls',
  },
  {
    platform: 'linux',
    name: 'Linux',
    foreign: /\bwinget\b|\bbrew\b|xcode-select/,
    clangd: 'apt install clangd',
    ruff: 'pipx install ruff · uv tool install ruff',
    compileDb: '`bear -- make`',
    cmakeExport: 'cmake -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmakeLists: 'cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
    cmake: 'apt install cmake',
    dart: 'dart.dev/get-dart',
    elixir: 'debug_adapter.sh',
  },
] as const
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'install-words-')))
const project = join(scratch, 'project')
const cmakeProject = join(scratch, 'cmake-project')
const emptyPath = join(scratch, 'empty')
const standIn = join(scratch, 'stand-in')
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
let failures = 0
let checks = 0
const check = (label: string, ok: boolean, detail: string, hint: string): void => {
  checks++
  if (!ok) failures++
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` — the words: ${detail}; ${hint}`}`)
}

try {
  mkdirSync(project)
  mkdirSync(emptyPath)
  mkdirSync(cmakeProject)
  writeFileSync(join(cmakeProject, 'CMakeLists.txt'), 'cmake_minimum_required(VERSION 3.20)\nproject(words)\n')
  mkdirSync(standIn)
  if (platform.value === 'win32') {
    copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), join(standIn, 'cmake.exe'))
  } else {
    writeFileSync(join(standIn, 'cmake'), '#!/bin/sh\nexit 0\n')
    chmodSync(join(standIn, 'cmake'), 0o755)
  }
  for (const system of SYSTEMS) {
    Object.defineProperty(process, 'platform', { ...platform, value: system.platform })
    const [clangd, ruff, debuggers, catalogue] = runWithCwdOverride(project, () => withFrozenEnv({ PATH: emptyPath }, () => [probeBuiltinClangd({ skipSystemFallbacks: true }).reason ?? '', probeRuff().reason ?? '', dapLaneRecords(), serverCatalogueRecords()] as const))
    const compileDb = compileDbRemedy({})
    const cmakeLists = compileDbRemedy({ cmakeLists: join(cmakeProject, 'CMakeLists.txt') })
    check(`${system.name}: a missing clangd is told ${system.clangd}, and nothing of another system`, clangd.includes(system.clangd) && !system.foreign.test(clangd), clangd, LSP_HINT)
    check(`${system.name}: a missing ruff is told ${system.ruff}, and nothing of another system`, ruff.includes(system.ruff) && !system.foreign.test(ruff), ruff, LSP_HINT)
    const dart = catalogue.find(record => record.id === 'catalogue:lsp:dart')?.remedy ?? 'no dart row'
    check(`${system.name}: a missing Dart analysis server is told ${system.dart}, and nothing of another system`, dart.includes(system.dart) && !system.foreign.test(dart), dart, CATALOGUE_HINT)
    check(`${system.name}: a missing compile_commands.json is told ${system.cmakeExport} or ${system.compileDb}, and nothing of another system`, compileDb.includes(system.cmakeExport) && compileDb.includes(system.compileDb) && !system.foreign.test(compileDb), compileDb, LSP_HINT)
    check(`${system.name}: a CMake project without compile_commands.json is told ${system.cmakeLists}, whose generator writes one, and nothing of another system`, cmakeLists.includes(system.cmakeLists) && !system.foreign.test(cmakeLists), cmakeLists, LSP_HINT)
    const cmake = (await runWithCwdOverride(project, () => withFrozenEnv({ PATH: emptyPath }, () => configureConventional(cmakeProject)))).detail
    check(`${system.name}: a CMake build op with no cmake on PATH is told ${system.cmake}, and nothing of another system`, cmake.includes(system.cmake) && !system.foreign.test(cmake), cmake, CMAKE_HINT)
    const configured = await runWithCwdOverride(project, () => withFrozenEnv({ PATH: standIn }, () => configureConventional(cmakeProject)))
    const configuredWords = system.platform === 'win32' ? `cmake exited 0 — ${cmakeLists}` : 'cmake exited 0'
    check(`${system.name}: a conventional configure that ends well and writes no compile_commands.json ${system.platform === 'win32' ? 'says so, in compileDbRemedy\'s words' : 'says only that it ended well'}`, configured.ok && configured.compileDb === undefined && configured.detail === configuredWords, configured.detail, CONFIGURE_HINT)
    const lldb = debuggers.find(record => record.id === 'lane:dap:lldb')
    const dotnet = debuggers.find(record => record.id === 'lane:dap:dotnet')
    const lldbWords = lldb?.remedy ?? 'no lldb-dap row'
    const dotnetWords = dotnet?.remedy ?? 'no netcoredbg row'
    const lldbSaid = `${lldb?.detail ?? 'no lldb-dap row'} · source: ${lldb?.source ?? ''}`
    check(`${system.name}: the readiness row for a missing lldb-dap is told the debugger probe's own words for ${system.name}, and nothing of another system`, lldbWords === lldbDapInstallHint(system.platform) && !system.foreign.test(lldbWords), lldbWords, DAP_HINT)
    check(`${system.name}: the readiness row for a missing netcoredbg is told the debugger probe's own words for ${system.name}, and nothing of another system`, dotnetWords === netcoredbgInstallHint(system.platform) && !system.foreign.test(dotnetWords), dotnetWords, DAP_HINT)
    const elixir = debuggers.find(record => record.id === 'lane:dap:elixir')?.remedy ?? 'no Elixir debug adapter row'
    check(`${system.name}: the readiness row for a missing Elixir debug adapter is told ${system.elixir}, and nothing of another system`, elixir.includes(system.elixir) && !system.foreign.test(elixir), elixir, DAP_HINT)
    const withheld = debugWithheldLine(false, () => false) ?? 'no Debug line'
    check(`${system.name}: the harness map's Debug line, with no adapter reachable, gives the native debugger's words for ${system.name}, and nothing of another system`, withheld.includes(lldbDapInstallHint(system.platform)) && !system.foreign.test(withheld), withheld, HARNESS_HINT)
    check(`${system.name}: the readiness row for a missing lldb-dap names the darwin toolchain ${system.platform === 'darwin' ? 'it asked' : 'nowhere, since it is not asked here'}`, lldb !== undefined && (system.platform === 'darwin' ? lldb.detail.includes('the darwin toolchain resolver found none') && lldb.source.includes('xcrun') : !/darwin|xcrun/.test(lldbSaid)), lldbSaid, DAP_HINT)
  }
} finally {
  Object.defineProperty(process, 'platform', platform)
  removeScratch(scratch)
}

console.log(`prove-install-words-per-system: ${checks - failures}/${checks} passed`)
process.exit(failures === 0 ? 0 : 1)
