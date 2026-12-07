#!/usr/bin/env bun
;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0' }

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { DEBUGPY_FLOOR, debugFixturePython, reachesDebugpyFloor } from '../lib/debugFixturePython.ts'

const ROOT = resolve(import.meta.dir, '..', '..')
const SYS_PY = debugFixturePython(ROOT) ?? '/usr/bin/python3'

let failures = 0
function check(label: string, cond: boolean, detail = ''): void {
  if (!cond) failures++
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail ? ` — ${detail}` : ''}`)
}
function section(t: string): void {
  console.log('\n' + '─'.repeat(76) + '\n' + t + '\n' + '─'.repeat(76))
}

const guard = setTimeout(() => {
  console.log('\n❌ TIMEOUT — proof exceeded 240s; an interpreter probe or debug adapter resolution hung, see selectPythonInterpreter and projectPythonDebugAdapter in src/integrations/ide/pythonProject.ts')
  process.exit(1)
}, 240_000)
guard.unref?.()

const savedEnv = { ...process.env }
function restoreEnv(): void {
  for (const k of ['MERCURY_PYTHON', 'MERCURY_PYTHON_VENDOR_DIR', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'MERCURY_DEBUGPY_VENDOR_DIR']) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  process.env.PATH = savedEnv.PATH
}
delete process.env.MERCURY_PYTHON
delete process.env.MERCURY_PYTHON_VENDOR_DIR
delete process.env.VIRTUAL_ENV
delete process.env.CONDA_PREFIX

const proj = await import('../../src/integrations/ide/pythonProject.js')

function venvPy(dir: string): string {
  return process.platform === 'win32' ? join(dir, 'Scripts', 'python.exe') : join(dir, 'bin', 'python')
}

function makeFakeVenv(dir: string): string {
  if (process.platform === 'win32') {
    execFileSync(SYS_PY, ['-m', 'venv', '--without-pip', dir], { windowsHide: true, timeout: 60_000 })
    return venvPy(dir)
  }
  mkdirSync(join(dir, 'bin'), { recursive: true })
  const py = join(dir, 'bin', 'python')
  writeFileSync(py, `#!/bin/sh\nexec ${SYS_PY} "$@"\n`)
  chmodSync(py, 0o755)
  return py
}

if (!reachesDebugpyFloor(SYS_PY)) {
  console.log(`\n  [SKIP — LOUD] no interpreter at or above debugpy's ${DEBUGPY_FLOOR} floor here (tried the built Python runtime pack, /usr/bin/python3 and a PATH python3); the precedence fixtures need one known-good interpreter.`)
  console.log('  remedy: bun run scripts/vendor/fetch-python.ts && bun run build.ts')
  process.exit(0)
}

console.log('============================================================')
console.log(' python project owner — precedence · debug · resource')
console.log('============================================================')

const arena = mkdtempSync(join(tmpdir(), 'python-project-'))
try {
  section('(A) precedence matrix (real spawn probes, fixture envs)')
  {
    const bare = join(arena, 'bare')
    mkdirSync(bare, { recursive: true })

    process.env.MERCURY_PYTHON = SYS_PY
    proj._resetPythonProjectForTesting()
    const pinned = proj.selectPythonInterpreter(bare)
    check('A1 explicit pin selected verbatim', pinned.state === 'ok' && pinned.command === SYS_PY && pinned.envKind === 'explicit', JSON.stringify(pinned).slice(0, 160) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must return the MERCURY_PYTHON pin verbatim as envKind explicit')

    process.env.MERCURY_PYTHON = '/nonexistent/python-pin'
    proj._resetPythonProjectForTesting()
    const broken = proj.selectPythonInterpreter(bare)
    check('A2 broken pin ⇒ unavailable NAMING the pin (no silent substitute)',
      broken.state === 'unavailable' && broken.detail.includes('MERCURY_PYTHON') && broken.remedy.includes('MERCURY_PYTHON'),
      JSON.stringify(broken).slice(0, 200) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must return unavailable with detail and remedy naming MERCURY_PYTHON for a broken pin')

    process.env.MERCURY_PYTHON = SYS_PY
    const reselected = proj.selectPythonInterpreter(bare)
    check('A3 env change re-selects immediately (no TTL wait, no reset)', reselected.state === 'ok' && reselected.command === SYS_PY, JSON.stringify(reselected).slice(0, 160) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must not cache across an env change')

    delete process.env.MERCURY_PYTHON
    const activeVenv = join(arena, 'active-venv')
    makeFakeVenv(activeVenv)
    process.env.VIRTUAL_ENV = activeVenv
    proj._resetPythonProjectForTesting()
    const active = proj.selectPythonInterpreter(bare)
    check('A4 $VIRTUAL_ENV selected (active-venv rung)',
      active.state === 'ok' && active.command === venvPy(activeVenv) && active.envKind === 'active-venv',
      JSON.stringify(active).slice(0, 160) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must pick VIRTUAL_ENV as the active-venv rung')
    delete process.env.VIRTUAL_ENV

    const withVenvs = join(arena, 'proj-venvs')
    makeFakeVenv(join(withVenvs, '.venv'))
    makeFakeVenv(join(withVenvs, 'venv'))
    writeFileSync(join(withVenvs, 'pyproject.toml'), '[project]\nname = "fixture"\n')
    proj._resetPythonProjectForTesting()
    const projVenv = proj.selectPythonInterpreter(withVenvs)
    check('A5 project .venv selected over venv/ and PATH',
      projVenv.state === 'ok' && projVenv.command === venvPy(join(withVenvs, '.venv')) && projVenv.envKind === 'project-venv',
      JSON.stringify(projVenv).slice(0, 160) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must prefer the project .venv over venv and PATH')

    const rooted = proj.findPythonProjectRoot(withVenvs)
    check('A6 root detection carries marker evidence', rooted.root === withVenvs && rooted.markers.includes('pyproject.toml') && rooted.markers.includes('.venv'), JSON.stringify(rooted) + ' — findPythonProjectRoot in src/integrations/ide/pythonProject.ts must return the root and its marker evidence')

    proj._resetPythonProjectForTesting()
    const system = proj.selectPythonInterpreter(bare)
    check('A7 bare dir falls to PATH python3 (system rung)', system.state === 'ok' && system.envKind === 'system', JSON.stringify(system).slice(0, 160) + ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must fall to PATH python3 as envKind system')

    const SHIPPED = join(ROOT, 'dist', 'vendor', 'python')
    const shippedPy = join(SHIPPED, process.platform === 'win32' ? 'python.exe' : 'bin/python3')
    if (!existsSync(shippedPy)) {
      console.log('  [SKIP — LOUD] dist/vendor/python absent — build with the vendor cache first (fetch-python + build).')
      failures++
    } else {
      const noPython = join(arena, 'no-python-on-path')
      mkdirSync(noPython, { recursive: true })
      const hostPath = process.env.PATH
      const fixHere = ' — selectPythonInterpreter in src/integrations/ide/pythonProject.ts must try the shipped Python last, after python3 and python on PATH, and never beside a MERCURY_PYTHON pin'
      process.env.PATH = noPython
      proj._resetPythonProjectForTesting()
      const none = proj.selectPythonInterpreter(bare)
      check('A8 no Python on PATH and none shipped beside the bundle ⇒ unavailable, as before', none.state === 'unavailable' && none.detail.startsWith('no viable Python interpreter') && none.remedy.startsWith('install Python 3'), JSON.stringify(none).slice(0, 200) + fixHere)

      process.env.MERCURY_PYTHON_VENDOR_DIR = SHIPPED
      const shipped = proj.selectPythonInterpreter(bare)
      check('A9 no Python on PATH but the pack Mercury ships is there ⇒ that interpreter is selected and runs (the bundled rung, picked up with no reset)', shipped.state === 'ok' && shipped.command === shippedPy && shipped.envKind === 'bundled' && /^3\.\d+\.\d+/.test(shipped.version) && shipped.source === 'the Python Mercury ships', JSON.stringify(shipped).slice(0, 220) + fixHere)

      const tests = await import('../../src/integrations/ide/pythonTests.js')
      tests._resetPytestProbeForTesting()
      const pytestOnShipped = tests.probePytest(bare)
      const pytestRun = await tests.runPythonTests({ from: bare, framework: 'pytest' })
      check('A10 the shipped Python carries no pip, so a pytest run on it is unavailable with a way out that can be taken: install Python 3 with pytest, or run under unittest', !pytestOnShipped.available && pytestOnShipped.detail === `pytest not importable on ${shippedPy} (install Python 3 with pytest)` && pytestRun.state === 'unavailable' && pytestRun.remedy === 'install Python 3 with pytest, or pass framework: "unittest"', JSON.stringify({ pytestOnShipped, pytestRun }).slice(0, 300) + ' — the pytest words in src/integrations/ide/pythonTests.ts must not offer pip on the bundled rung')
      const stdlibOnly = join(arena, 'stdlib-only')
      mkdirSync(join(stdlibOnly, 'tests'), { recursive: true })
      writeFileSync(join(stdlibOnly, 'pyproject.toml'), '[project]\nname = "stdlib-only"\nversion = "0.0.1"\n')
      writeFileSync(join(stdlibOnly, 'tests', '__init__.py'), '')
      writeFileSync(join(stdlibOnly, 'tests', 'test_sum.py'), 'import unittest\n\nclass TestSum(unittest.TestCase):\n    def test_sum(self):\n        self.assertEqual(sum([2, 3]), 5)\n')
      proj._resetPythonProjectForTesting()
      const unittestRun = await tests.runPythonTests({ from: stdlibOnly, framework: 'unittest', selectionLabel: 'all' })
      check('A11 a unittest run on that machine goes through on the shipped Python: one test, passed', unittestRun.state === 'ok' && unittestRun.record.counts.passed === 1 && unittestRun.record.counts.failed === 0, JSON.stringify(unittestRun).slice(0, 300) + fixHere)

      process.env.MERCURY_PYTHON = '/nonexistent/python-pin'
      const pinnedAway = proj.selectPythonInterpreter(bare)
      check('A12 a broken MERCURY_PYTHON pin is still unavailable naming the pin: the shipped Python never stands in for one', pinnedAway.state === 'unavailable' && pinnedAway.detail.includes('MERCURY_PYTHON'), JSON.stringify(pinnedAway).slice(0, 200) + fixHere)
      delete process.env.MERCURY_PYTHON

      process.env.PATH = hostPath
      proj._resetPythonProjectForTesting()
      const stillSystem = proj.selectPythonInterpreter(bare)
      check('A13 with a Python on PATH the shipped one is not chosen: the system rung keeps its place', stillSystem.state === 'ok' && stillSystem.envKind === 'system', JSON.stringify(stillSystem).slice(0, 160) + fixHere)
      delete process.env.MERCURY_PYTHON_VENDOR_DIR
    }
  }


  section('(C) debug coupling — shared selection leads; pins never fall through')
  {
    const DIST_VENDOR = join(ROOT, 'dist', 'vendor', 'debugpy')
    const resolver = await import('../../src/integrations/debugger/debugpyResolver.js')
    if (!existsSync(join(DIST_VENDOR, 'debugpy', 'adapter', '__main__.py'))) {
      console.log('  [SKIP — LOUD] dist/vendor/debugpy absent — build with the vendor cache first (fetch-debugpy + build).')
      failures++
    } else {
      process.env.MERCURY_DEBUGPY_VENDOR_DIR = DIST_VENDOR

      process.env.MERCURY_PYTHON = SYS_PY
      proj._resetPythonProjectForTesting()
      resolver._resetDebugpyResolverForTesting()
      const viaPin = proj.projectPythonDebugAdapter(arena)
      check('C1 pinned interpreter drives the debug adapter', viaPin.state === 'ok' && viaPin.provenance.interpreter === SYS_PY && viaPin.provenance.adapterSource === 'bundled', JSON.stringify(viaPin.state === 'ok' ? viaPin.provenance : viaPin).slice(0, 200) + ' — projectPythonDebugAdapter in src/integrations/ide/pythonProject.ts must use the pinned interpreter with the bundled adapter')

      process.env.MERCURY_PYTHON = '/nonexistent/python-pin'
      proj._resetPythonProjectForTesting()
      resolver._resetDebugpyResolverForTesting()
      const brokenPin = proj.projectPythonDebugAdapter(arena)
      check('C2 broken pin ⇒ debug unavailable naming the pin (exclusive)', brokenPin.state === 'unavailable' && brokenPin.reason.includes('/nonexistent/python-pin'), JSON.stringify(brokenPin).slice(0, 220) + ' — projectPythonDebugAdapter in src/integrations/ide/pythonProject.ts must return unavailable naming the broken pin, not fall through')

      delete process.env.MERCURY_PYTHON
      proj._resetPythonProjectForTesting()
      resolver._resetDebugpyResolverForTesting()
      const walked = proj.projectPythonDebugAdapter(arena)
      check('C3 unpinned resolution lands on a HEALTHY interpreter (walks past pydevd-broken selections)', walked.state === 'ok' && walked.provenance.lastProbe.includes('pydevd import chain OK'), JSON.stringify(walked.state === 'ok' ? walked.provenance : walked).slice(0, 220) + ' — projectPythonDebugAdapter in src/integrations/ide/pythonProject.ts must walk past selections whose pydevd import chain is broken')
      delete process.env.MERCURY_DEBUGPY_VENDOR_DIR
      resolver._resetDebugpyResolverForTesting()
    }
  }

  section('(D) the mercury://ide/python/project resource')
  {
    const { resolveResource } = await import('../../src/integrations/resources/registry.js')
    const { makeOwnerKey } = await import('../../src/engine/run-owner/ownerKey.js')
    const owner = makeOwnerKey({ workspace: arena, sessionId: 'py-res-proof', lane: 'main' })
    const withVenvs = join(arena, 'proj-venvs')
    process.env.MERCURY_PYTHON = SYS_PY
    proj._resetPythonProjectForTesting()
    const res = await resolveResource('mercury://ide/python/project', { owner, cwd: withVenvs })
    check('D1 resource resolves ok', res.state === 'ok', (res.state !== 'ok' ? res.note : '') + ' — fix the mercury://ide/python/project projection in src/integrations/resources/adapters/ide.ts')
    if (res.state === 'ok') {
      const structured = res.resource.structured as { projectRoot?: string; interpreter?: { command?: string } }
      check('D2 profile roots at the fixture project', structured.projectRoot === withVenvs, String(structured.projectRoot) + ' — the python project resource in src/integrations/resources/adapters/ide.ts must root the profile at findPythonProjectRoot of the cwd')
      check('D3 profile carries the pinned interpreter', structured.interpreter?.command === SYS_PY, 'got ' + String(structured.interpreter?.command) + ' — the python project resource in src/integrations/resources/adapters/ide.ts must carry the selectPythonInterpreter command')
      check('D4 summary is a one-line truth', res.resource.summary.includes(SYS_PY) && res.resource.summary.includes('debugpy'), res.resource.summary + ' — the summary of the python project resource in src/integrations/resources/adapters/ide.ts must name the interpreter and debugpy')
    }
    const listing = await resolveResource('mercury://ide', { owner, cwd: withVenvs })
    check('D5 kind listing names the projection', listing.state === 'ok' && (listing.state === 'ok' ? listing.resource.children?.some(c => c.ref === 'mercury://ide/python/project') === true : false), 'list mercury://ide/python/project among the children of mercury://ide in src/integrations/resources/adapters/ide.ts')
  }
} finally {
  restoreEnv()
  rmSync(arena, { recursive: true, force: true })
}

console.log('\n============================================================')
if (failures === 0) {
  console.log(' ✅ ALL PYTHON PROJECT-OWNER CHECKS PASS')
  process.exit(0)
}
console.log(` ❌ ${failures} CHECK(S) FAILED`)
process.exit(1)
