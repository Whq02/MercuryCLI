#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fakeCommand } from '../dap/fakeCommand.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const CACHE = join(ROOT, 'dist', 'vendor', 'pyright')
const PINNED = (JSON.parse(readFileSync(join(ROOT, 'vendor', 'pyright.lock.json'), 'utf8')) as { version: string }).version

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const saved = { ...process.env }
function restore(...keys: string[]): void {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
}

const pyright = await import('../../src/integrations/lsp/pyrightLane.js')
const ruff = await import('../../src/integrations/lsp/ruffLane.js')
const { builtinImplementationInfo, getMercuryLspServerSources } = await import('../../src/integrations/lsp/builtinServers.js')
const { getFlagSpec } = await import('../../src/platform/substrate/flagRegistry.js')

console.log('============================================================')
console.log(' python lanes — gating · probes · config resolver · merge order')
console.log('============================================================')

section('(1) gating polarity')
{
  delete process.env.MERCURY_LSP
  delete process.env.MERCURY_LSP_PYTHON
  process.env.MERCURY_PYRIGHT_VENDOR_DIR = CACHE
  pyright._resetPyrightProbeCacheForTesting()
  const on = pyright.builtinPyrightServer()
  check('bridge on + lane unset ⇒ mercury-pyright registers (cache present)', existsSync(CACHE) ? 'mercury-pyright' in on : Object.keys(on).length === 0, 'fix builtinPyrightServer / mercuryLspPythonEnabled in src/integrations/lsp/pyrightLane.ts; registered: ' + Object.keys(on).join(', '))

  process.env.MERCURY_LSP_PYTHON = '0'
  check('MERCURY_LSP_PYTHON=0 ⇒ pyright lane gone', Object.keys(pyright.builtinPyrightServer()).length === 0, 'builtinPyrightServer in src/integrations/lsp/pyrightLane.ts must return {} when mercuryLspPythonEnabled() is false')
  check('MERCURY_LSP_PYTHON=0 ⇒ ruff lane gone', Object.keys(ruff.builtinRuffServer()).length === 0, 'builtinRuffServer in src/integrations/lsp/ruffLane.ts must return {} when the MERCURY_LSP_PYTHON gate is off')
  delete process.env.MERCURY_LSP_PYTHON

  process.env.MERCURY_LSP = '0'
  check('MERCURY_LSP=0 ⇒ pyright lane gone (master gate)', Object.keys(pyright.builtinPyrightServer()).length === 0, 'mercuryLspPythonEnabled in src/integrations/lsp/pyrightLane.ts must require mercuryLspEnabled()')
  delete process.env.MERCURY_LSP
}

section('(2) pyright probe honesty')
if (existsSync(CACHE)) {
  process.env.MERCURY_PYRIGHT_VENDOR_DIR = CACHE
  pyright._resetPyrightProbeCacheForTesting()
  const bundled = pyright.probeBuiltinPyright()
  check(`cache tree probes as BUNDLED with the pinned version (vendor/pyright.lock.json: ${PINNED})`, bundled.available && bundled.source === 'bundled' && bundled.version === PINNED, JSON.stringify(bundled) + ' — fix probeBuiltinPyright in src/integrations/lsp/pyrightLane.ts, or re-fetch the vendor tree with bun run scripts/vendor/fetch-pyright.ts')

  const empty = mkdtempSync(join(tmpdir(), 'no-pyright-'))
  try {
    process.env.MERCURY_PYRIGHT_VENDOR_DIR = empty
    pyright._resetPyrightProbeCacheForTesting()
    const broken = pyright.probeBuiltinPyright()
    check(
      'a BROKEN pin refuses by name (no silent fallback — S8 pin honesty)',
      !broken.available && (broken.reason ?? '').includes('MERCURY_PYRIGHT_VENDOR_DIR'),
      JSON.stringify(broken) + ' — probeBuiltinPyright in src/integrations/lsp/pyrightLane.ts must refuse a bad MERCURY_PYRIGHT_VENDOR_DIR with a reason naming it',
    )
    delete process.env.MERCURY_PYRIGHT_VENDOR_DIR
    pyright._resetPyrightProbeCacheForTesting()
    const fallback = pyright.probeBuiltinPyright()
    check(
      'unpinned + no vendor tree ⇒ PATH fallback or honest unavailable with remedy',
      (fallback.available && (fallback.source === 'path' || fallback.source === 'project-local')) ||
        (!fallback.available && (fallback.reason ?? '').includes('fetch-pyright')),
      JSON.stringify(fallback) + ' — probeBuiltinPyright in src/integrations/lsp/pyrightLane.ts must fall back to PATH or give a reason naming fetch-pyright',
    )
  } finally {
    rmSync(empty, { recursive: true, force: true })
    restore('MERCURY_PYRIGHT_VENDOR_DIR')
    pyright._resetPyrightProbeCacheForTesting()
  }
} else {
  console.log('  [SKIP — LOUD] vendor/pyright/extracted absent — run: bun run scripts/vendor/fetch-pyright.ts')
  failures++
}

section('(3) the LIVE python-section configuration resolver')
{
  process.env.MERCURY_PYTHON = '/usr/bin/python3'
  const { _resetPythonProjectForTesting } = await import('../../src/integrations/ide/pythonProject.js')
  _resetPythonProjectForTesting()
  const python = pyright.pyrightWorkspaceConfiguration('python') as { pythonPath?: string }
  check('python section answers the SHARED selected interpreter', python?.pythonPath === '/usr/bin/python3', JSON.stringify(python) + ' — fix pyrightWorkspaceConfiguration in src/integrations/lsp/pyrightLane.ts (the python section must return the selectPythonInterpreter command)')
  check('other sections defer (null) to project config files', pyright.pyrightWorkspaceConfiguration('python.analysis') === null, 'pyrightWorkspaceConfiguration in src/integrations/lsp/pyrightLane.ts must return null for every section except python')
  restore('MERCURY_PYTHON')
  _resetPythonProjectForTesting()
}

section('(4) ruff probe honesty + version floor (PATH-controlled shims)')
{
  const shims = mkdtempSync(join(tmpdir(), 'ruff-shims-'))
  const mkShim = (version: string): void => {
    fakeCommand(shims, 'ruff', `ruff ${version}\n`, shims)
  }
  const savedPath = process.env.PATH
  try {
    process.env.PATH = shims
    ruff._resetRuffProbeCacheForTesting()
    const absent = ruff.probeRuff()
    check('no ruff ⇒ honest unavailable naming the install remedy', !absent.available && (absent.reason ?? '').includes('install'), JSON.stringify(absent) + ' — probeRuff in src/integrations/lsp/ruffLane.ts must give a reason naming the install remedy')

    mkShim('0.4.0')
    ruff._resetRuffProbeCacheForTesting()
    const old = await ruff.primeRuffProbe()
    check('pre-server ruff (0.4.0) ⇒ refused with the version floor', !old.available && (old.reason ?? '').includes('0.5.3'), JSON.stringify(old) + ' — primeRuffProbe in src/integrations/lsp/ruffLane.ts must refuse a ruff older than 0.5.3 and name that floor')

    mkShim('0.8.1')
    ruff._resetRuffProbeCacheForTesting()
    const first = ruff.probeRuff()
    check('a present ruff answers at once — present, version probing (never a synchronous version spawn)', first.available && first.probing === true && first.version === undefined, JSON.stringify(first) + ' — probeRuff in src/integrations/lsp/ruffLane.ts must answer available with probing true and no synchronous version spawn')
    const good = await ruff.primeRuffProbe()
    check('modern ruff (0.8.1) ⇒ available with version once settled', good.available && good.version === '0.8.1' && good.probing === undefined, JSON.stringify(good) + ' — primeRuffProbe in src/integrations/lsp/ruffLane.ts must settle with the parsed version and clear probing')

    const cfg = ruff.builtinRuffServer()
    const row = cfg['mercury-ruff']
    check('ruff lane config: `ruff server` claiming .py', row !== undefined && row.args?.join(' ') === 'server' && '.py' in row.extensionToLanguage, 'fix builtinRuffServer in src/integrations/lsp/ruffLane.ts; row: ' + JSON.stringify(row ?? null).slice(0, 140))
  } finally {
    process.env.PATH = savedPath
    ruff._resetRuffProbeCacheForTesting()
    rmSync(shims, { recursive: true, force: true })
  }
}

section("(4b) a ruff in the project's own environment, with none on PATH")
{
  const { runWithCwdOverride } = await import('../../src/platform/files/cwd.js')
  const arena = mkdtempSync(join(tmpdir(), 'ruff-venv-'))
  const project = join(arena, 'project')
  const bare = join(arena, 'bare')
  const emptyPath = join(arena, 'empty-path')
  const onPathDir = join(arena, 'on-path')
  mkdirSync(bare)
  mkdirSync(emptyPath)
  const inVenv = fakeCommand(join(project, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin'), 'ruff', 'ruff 0.8.1\n', arena)
  const savedPath = process.env.PATH
  delete process.env.VIRTUAL_ENV
  delete process.env.CONDA_PREFIX
  try {
    process.env.PATH = emptyPath
    ruff._resetRuffProbeCacheForTesting()
    const found = await runWithCwdOverride(project, () => ruff.primeRuffProbe())
    check("venv/bin/ruff and no ruff on PATH ⇒ available with the venv's path and version", found.available && found.ruffPath === inVenv && found.version === '0.8.1', JSON.stringify(found) + ` — probeRuff in src/integrations/lsp/ruffLane.ts must find ${inVenv} through pythonEnvironmentInterpreters (src/integrations/ide/pythonProject.ts) when PATH holds no ruff`)
    const row = runWithCwdOverride(project, () => ruff.builtinRuffServer())['mercury-ruff']
    check("the lane registers the venv's ruff as `ruff server`", row?.command === inVenv && row.args?.join(' ') === 'server' && row.workspaceFolder === project, JSON.stringify(row ?? null).slice(0, 200) + ' — builtinRuffServer in src/integrations/lsp/ruffLane.ts must register the ruff its probe found, rooted at the project')
    const fromVenv = runWithCwdOverride(project, () => builtinImplementationInfo('mercury-ruff'))
    check("the server status says the venv's ruff came from the project's venv", fromVenv?.source === 'project-venv' && fromVenv.version === '0.8.1', JSON.stringify(fromVenv) + ' — builtinImplementationInfo in src/integrations/lsp/builtinServers.ts must answer the source probeRuff found the ruff by (src/integrations/lsp/ruffLane.ts)')

    const absent = runWithCwdOverride(bare, () => ruff.probeRuff())
    check('no venv and no ruff on PATH ⇒ unavailable, the reason naming both places and the install', !absent.available && (absent.reason ?? '').includes("no ruff in the project's environment or on PATH (install: "), JSON.stringify(absent) + ' — the reason of probeRuff in src/integrations/lsp/ruffLane.ts must name both places it looked')

    const onPath = fakeCommand(onPathDir, 'ruff', 'ruff 0.9.2\n', arena)
    process.env.PATH = onPathDir
    ruff._resetRuffProbeCacheForTesting()
    const kept = await runWithCwdOverride(project, () => ruff.primeRuffProbe())
    const fromPath = runWithCwdOverride(project, () => builtinImplementationInfo('mercury-ruff'))
    check('a ruff on PATH still answers as in 1.1.1, the venv one beside it', kept.available && kept.ruffPath === onPath && kept.version === '0.9.2' && fromPath?.source === 'path', JSON.stringify(kept) + ' — probeRuff in src/integrations/lsp/ruffLane.ts must keep the PATH ruff first: a setup that works on 1.1.1 is not moved to another ruff')
  } finally {
    process.env.PATH = savedPath
    restore('VIRTUAL_ENV', 'CONDA_PREFIX')
    ruff._resetRuffProbeCacheForTesting()
    rmSync(arena, { recursive: true, force: true })
  }
}

section('(5) the deliberate .py multi-provider merge order')
{
  const shims = mkdtempSync(join(tmpdir(), 'ruff-order-'))
  fakeCommand(shims, 'ruff', 'ruff 0.8.1\n', shims)
  const savedPath = process.env.PATH
  try {
    process.env.PATH = `${shims}${delimiter}${savedPath}`
    process.env.MERCURY_PYRIGHT_VENDOR_DIR = CACHE
    pyright._resetPyrightProbeCacheForTesting()
    ruff._resetRuffProbeCacheForTesting()
    const sources = getMercuryLspServerSources()
    const names = Object.keys(sources.builtin)
    const iPyright = names.indexOf('mercury-pyright')
    const iRuff = names.indexOf('mercury-ruff')
    check('both python lanes register', iPyright !== -1 && iRuff !== -1, 'getMercuryLspServerSources in src/integrations/lsp/builtinServers.ts must include builtinPyrightServer and builtinRuffServer; registered: ' + names.join(', '))
    check('pyright registers BEFORE ruff (semantic ownership of .py)', iPyright !== -1 && iRuff !== -1 && iPyright < iRuff, 'in getMercuryLspServerSources (src/integrations/lsp/builtinServers.ts) spread builtinPyrightServer() before builtinRuffServer(); order: ' + names.join(', '))
  } finally {
    process.env.PATH = savedPath
    restore('MERCURY_PYRIGHT_VENDOR_DIR')
    pyright._resetPyrightProbeCacheForTesting()
    ruff._resetRuffProbeCacheForTesting()
    rmSync(shims, { recursive: true, force: true })
  }
}

section('(6) registry rows')
{
  check('MERCURY_LSP_PYTHON registered', getFlagSpec('MERCURY_LSP_PYTHON') !== undefined, 'add the MERCURY_LSP_PYTHON row in FLAG_REGISTRY')
  check('MERCURY_PYRIGHT_VENDOR_DIR registered', getFlagSpec('MERCURY_PYRIGHT_VENDOR_DIR') !== undefined, 'add the MERCURY_PYRIGHT_VENDOR_DIR row in the flag registry (FLAG_REGISTRY holds the Python lane flags)')
  check('the Python language-server flag is a registered row', getFlagSpec('MERCURY_LSP_PYTHON') !== undefined, 'add the MERCURY_LSP_PYTHON row in FLAG_REGISTRY')
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ ALL PYRIGHT/RUFF LANE CHECKS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
