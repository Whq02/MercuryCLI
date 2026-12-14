
import { execFile, spawnSync } from 'node:child_process'
import { killChildOnAbort } from '../../platform/processes/processGroup.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { existsSync, openSync, readSync, closeSync, readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import { getCwd } from '../../platform/files/cwd.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import {
  bundledPythonInterpreter,
  defaultInterpreterCandidates,
  resolvePythonDebugAdapter,
  resolvePythonDebugAdapterAsync,
  type PythonAdapterResolution,
  type PythonDebuggerProvenance,
} from '../debugger/debugpyResolver.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { storePythonInstallerAlias, venvPythonPath } from '../../platform/host-os/programs.js'
import { isBatchShim } from '../../platform/host-os/spawn.js'
import { spawnPlanOf, type SpawnPlan } from '../../platform/processes/spawnPlan.js'
import { resolveExecutable } from '../../platform/processes/which.js'

export type PythonEnvKind = 'explicit' | 'active-venv' | 'conda' | 'project-venv' | 'system' | 'bundled'

interface PythonInterpreterSelection {
  state: 'ok'
  command: string
  version: string
  envKind: PythonEnvKind
  prefix: string
  source: string
}

interface PythonInterpreterUnavailable {
  state: 'unavailable'
  detail: string
  remedy: string
}

type PythonInterpreterResult = PythonInterpreterSelection | PythonInterpreterUnavailable

interface PythonProjectProfile {
  projectRoot: string
  markers: string[]
  interpreter: PythonInterpreterResult
  packageRootHints: string[]
  testFrameworks: {
    pytest: { detected: boolean; evidence?: string; configured: boolean }
    unittest: { detected: boolean; evidence?: string }
    testFiles: string[]
    bareFiles: string[]
  }
  pyright: { configured: boolean; evidence?: string }
  ruff: { available: boolean; version?: string; configured: boolean; evidence?: string }
  debugger: PythonDebuggerProvenance
  collectedAt: number
}

const PROBE_TIMEOUT_MS = 8_000
const CACHE_TTL_MS = 30_000
const ROOT_WALK_LIMIT = 12

const PROJECT_MARKERS = [
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'requirements.txt',
  'Pipfile',
  'poetry.lock',
  'uv.lock',
  'pytest.ini',
  'tox.ini',
] as const


export function findPythonProjectRoot(from: string = getCwd()): { root: string; markers: string[] } {
  let dir = path.resolve(from)
  for (let depth = 0; depth < ROOT_WALK_LIMIT; depth++) {
    const parent = path.dirname(dir)
    if (parent === dir) break
    const markers: string[] = PROJECT_MARKERS.filter(m => existsSync(path.join(dir, m)))
    if (existsSync(path.join(dir, '.venv'))) markers.push('.venv')
    else if (existsSync(path.join(dir, 'venv'))) markers.push('venv')
    if (markers.length > 0) return { root: dir, markers }
    dir = parent
  }
  return { root: path.resolve(from), markers: [] }
}

const TEST_FILE_NAME = /(^test_.*|_test)\.py$/
const TEST_FILE_SCAN_CAP = 400
const TEST_FILE_SNIFF_CAP = 50
const TEST_FILE_SNIFF_BYTES = 65_536
const UNITTEST_FRAMEWORK = /^[ \t]*class[ \t]+\w+[ \t]*\([^)]*\bTestCase\b[^)]*\)|\bunittest\.main\(/m

export function findPythonTestFiles(root: string, skipDirs: ReadonlySet<string> = new Set()): string[] {
  const found = new Set<string>()
  let seen = 0
  const scan = (dir: string, depth: number, top: boolean): void => {
    let entries: import('node:fs').Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      passedOver(error)
      return
    }
    for (const e of entries) {
      if (++seen > TEST_FILE_SCAN_CAP) return
      if (e.isFile() && TEST_FILE_NAME.test(e.name)) {
        found.add(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/'))
      } else if (e.isDirectory() && depth > 0 && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'venv' && e.name !== '__pycache__' && !(top && skipDirs.has(e.name))) {
        scan(path.join(dir, e.name), depth - 1, false)
      }
    }
  }
  for (const d of ['tests', 'test', '.']) {
    const p = d === '.' ? root : path.join(root, d)
    if (d !== '.' && skipDirs.has(d)) continue
    if (existsSync(p)) scan(p, 2, d === '.')
  }
  return [...found].sort()
}

function carriesUnittest(file: string): boolean {
  try {
    const fd = openSync(file, 'r')
    try {
      const buf = Buffer.alloc(TEST_FILE_SNIFF_BYTES)
      const n = readSync(fd, buf, 0, TEST_FILE_SNIFF_BYTES, 0)
      return UNITTEST_FRAMEWORK.test(buf.toString('utf8', 0, n))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    passedOver(error)
    return false
  }
}


interface InterpreterProbe {
  ok: boolean
  version?: string
  prefix?: string
  command?: string
  detail: string
}

const INTERPRETER_PROBE_SCRIPT =
  "import sys, json; print(json.dumps({'v': '.'.join(map(str, sys.version_info[:3])), 'prefix': sys.prefix, 'executable': sys.executable}))"

function parseInterpreterProbe(command: string, behindShim: boolean, ok: boolean, stdout: string, stderr: string, status: number | null): InterpreterProbe {
  if (ok) {
    const parsed = JSON.parse(stdout.trim()) as { v?: string; prefix?: string; executable?: string }
    return { ok: true, version: parsed.v, prefix: parsed.prefix, command: behindShim ? parsed.executable : command, detail: `probed ${command} → ${parsed.v}` }
  }
  const tail = stderr.trim().split('\n').slice(-1)[0]?.slice(0, 160) ?? ''
  return { ok: false, detail: `${command}: ${tail || `probe exited ${status ?? 'null'}`}` }
}

function probeRoad(command: string, env: NodeJS.ProcessEnv): { plan: SpawnPlan; behindShim: boolean } {
  const program = resolveExecutable(command)
  if (program !== null && isBatchShim(program)) return { plan: spawnPlanOf([program, '-c', INTERPRETER_PROBE_SCRIPT]), behindShim: true }
  const installer = storePythonInstallerAlias(command, env)
  if (installer !== null) return { plan: { refused: `${installer} is the Microsoft Store's Python installer, not a Python` }, behindShim: false }
  return { plan: { file: command, args: ['-c', INTERPRETER_PROBE_SCRIPT], windowsVerbatimArguments: false }, behindShim: false }
}

function probeInterpreter(command: string): InterpreterProbe {
  try {
    const env = { ...subprocessEnv() }
    const { plan, behindShim } = probeRoad(command, env)
    if ('refused' in plan) return { ok: false, detail: `${command}: ${plan.refused}` }
    const r = spawnSync(plan.file, plan.args, {
      windowsHide: true,
      timeout: PROBE_TIMEOUT_MS,
      encoding: 'utf8',
      env,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
    })
    if (r.error) throw r.error
    return parseInterpreterProbe(command, behindShim, r.status === 0, r.stdout ?? '', r.stderr ?? '', r.status)
  } catch (e) {
    return { ok: false, detail: `${command}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

function probeInterpreterAsync(command: string, signal?: AbortSignal): Promise<InterpreterProbe> {
  if (signal?.aborted) return Promise.resolve({ ok: false, detail: `${command}: aborted` })
  return new Promise(resolve => {
    try {
      const env = { ...subprocessEnv() }
      const { plan, behindShim } = probeRoad(command, env)
      if ('refused' in plan) {
        resolve({ ok: false, detail: `${command}: ${plan.refused}` })
        return
      }
      const child = execFile(
        plan.file,
        plan.args,
        {
          windowsHide: true,
          timeout: PROBE_TIMEOUT_MS,
          encoding: 'utf8',
          env,
          windowsVerbatimArguments: plan.windowsVerbatimArguments,
        },
        (error, stdout, stderr) => {
          if (error) {
            if (stderr) resolve(parseInterpreterProbe(command, behindShim, false, stdout ?? '', stderr, null))
            else resolve({ ok: false, detail: `${command}: ${error.message}` })
            return
          }
          try {
            resolve(parseInterpreterProbe(command, behindShim, true, stdout ?? '', stderr ?? '', 0))
          } catch (e) {
            resolve({ ok: false, detail: `${command}: ${e instanceof Error ? e.message : String(e)}` })
          }
        },
      )
      killChildOnAbort(child, signal)
    } catch (e) {
      resolve({ ok: false, detail: `${command}: ${e instanceof Error ? e.message : String(e)}` })
    }
  })
}

let selectionCache: { at: number; key: string; result: PythonInterpreterResult } | null = null
let selectionInflight: { key: string; run: Promise<PythonInterpreterResult> } | null = null

function selectionKey(root: string): string {
  return [
    root,
    flagEnv('MERCURY_PYTHON') ?? '',
    flagEnv('MERCURY_PYTHON_VENDOR_DIR') ?? '',
    hostEnv().VIRTUAL_ENV ?? '',
    hostEnv().CONDA_PREFIX ?? '',
    hostEnv().PATH ?? '',
  ].join('\0')
}

type InterpreterCandidate = { command: string; envKind: PythonEnvKind; source: string }

export function pythonEnvironmentInterpreters(root: string): InterpreterCandidate[] {
  const { VIRTUAL_ENV, CONDA_PREFIX } = hostEnv()
  const candidates: InterpreterCandidate[] = []
  if (VIRTUAL_ENV) candidates.push({ command: venvPythonPath(VIRTUAL_ENV), envKind: 'active-venv', source: `$VIRTUAL_ENV (${VIRTUAL_ENV})` })
  if (CONDA_PREFIX) candidates.push({ command: venvPythonPath(CONDA_PREFIX), envKind: 'conda', source: `$CONDA_PREFIX (${CONDA_PREFIX})` })
  for (const name of ['.venv', 'venv'] as const) {
    const envDir = path.join(root, name)
    if (existsSync(envDir)) candidates.push({ command: venvPythonPath(envDir), envKind: 'project-venv', source: `project ${name}/` })
  }
  return candidates
}

function interpreterCandidatesFor(root: string, pin: string | undefined): InterpreterCandidate[] {
  const candidates: InterpreterCandidate[] = []
  if (pin && pin !== '') {
    candidates.push({ command: pin, envKind: 'explicit', source: 'MERCURY_PYTHON pin' })
  } else {
    candidates.push(...pythonEnvironmentInterpreters(root))
    candidates.push({ command: 'python3', envKind: 'system', source: 'python3 on PATH' })
    candidates.push({ command: 'python', envKind: 'system', source: 'python on PATH' })
    const bundled = bundledPythonInterpreter()
    if (bundled !== null) candidates.push({ command: bundled, envKind: 'bundled', source: 'the Python Mercury ships' })
  }
  return candidates
}

function unavailableInterpreter(pin: string | undefined, failures: string[]): PythonInterpreterResult {
  return {
    state: 'unavailable',
    detail:
      pin && pin !== ''
        ? `the MERCURY_PYTHON pin is not viable: ${failures[0] ?? pin}`
        : `no viable Python interpreter — ${failures.slice(0, 3).join(' | ') || 'no candidates'}`,
    remedy:
      pin && pin !== ''
        ? 'fix or unset MERCURY_PYTHON — install Python 3 to use the python lanes'
        : 'install Python 3 to use the python lanes (or pin one: MERCURY_PYTHON=/path/to/python)',
  }
}

export function selectPythonInterpreter(from: string = getCwd()): PythonInterpreterResult {
  const { root } = findPythonProjectRoot(from)
  const key = selectionKey(root)
  if (selectionCache && selectionCache.key === key && Date.now() - selectionCache.at < CACHE_TTL_MS) {
    return selectionCache.result
  }

  const pin = flagEnv('MERCURY_PYTHON')
  const candidates = interpreterCandidatesFor(root, pin)
  const failures: string[] = []
  let result: PythonInterpreterResult | null = null
  for (const c of candidates) {
    const probe = probeInterpreter(c.command)
    if (probe.ok && probe.version && probe.prefix && probe.command) {
      result = {
        state: 'ok',
        command: probe.command,
        version: probe.version,
        envKind: c.envKind,
        prefix: probe.prefix,
        source: c.source,
      }
      break
    }
    failures.push(probe.detail)
    if (c.envKind === 'explicit') break
  }
  if (!result) result = unavailableInterpreter(pin, failures)
  selectionCache = { at: Date.now(), key, result }
  return result
}

export async function selectPythonInterpreterAsync(from: string = getCwd(), signal?: AbortSignal): Promise<PythonInterpreterResult> {
  const { root } = findPythonProjectRoot(from)
  const key = selectionKey(root)
  if (selectionCache && selectionCache.key === key && Date.now() - selectionCache.at < CACHE_TTL_MS) {
    return selectionCache.result
  }
  if (selectionInflight && selectionInflight.key === key && signal === undefined) return selectionInflight.run

  const run = (async (): Promise<PythonInterpreterResult> => {
    const pin = flagEnv('MERCURY_PYTHON')
    const candidates = interpreterCandidatesFor(root, pin)
    const failures: string[] = []
    let result: PythonInterpreterResult | null = null
    for (const c of candidates) {
      if (signal?.aborted) break
      const probe = await probeInterpreterAsync(c.command, signal)
      if (probe.ok && probe.version && probe.prefix && probe.command) {
        result = {
          state: 'ok',
          command: probe.command,
          version: probe.version,
          envKind: c.envKind,
          prefix: probe.prefix,
          source: c.source,
        }
        break
      }
      failures.push(probe.detail)
      if (c.envKind === 'explicit') break
    }
    if (!result) result = unavailableInterpreter(pin, failures)
    if (!signal?.aborted) selectionCache = { at: Date.now(), key, result }
    return result
  })()

  if (signal === undefined) selectionInflight = { key, run }
  try {
    return await run
  } finally {
    if (selectionInflight?.run === run) selectionInflight = null
  }
}

export function projectPythonDebugAdapter(from: string = getCwd()): PythonAdapterResolution {
  const selection = selectPythonInterpreter(from)
  const pin = flagEnv('MERCURY_PYTHON')
  if (pin && pin !== '') {
    return resolvePythonDebugAdapter({ candidates: [pin], exclusive: true })
  }
  const rest = defaultInterpreterCandidates()
  const candidates =
    selection.state === 'ok'
      ? [selection.command, ...rest.filter(c => c !== selection.command)]
      : rest
  return resolvePythonDebugAdapter({ candidates })
}

export async function projectPythonDebugAdapterAsync(from: string = getCwd(), signal?: AbortSignal): Promise<PythonAdapterResolution> {
  const pin = flagEnv('MERCURY_PYTHON')
  if (pin && pin !== '') {
    return resolvePythonDebugAdapterAsync({ candidates: [pin], exclusive: true, ...(signal !== undefined ? { signal } : {}) })
  }
  const selection = await selectPythonInterpreterAsync(from, signal)
  const rest = defaultInterpreterCandidates()
  const candidates =
    selection.state === 'ok'
      ? [selection.command, ...rest.filter(c => c !== selection.command)]
      : rest
  return resolvePythonDebugAdapterAsync({ candidates, ...(signal !== undefined ? { signal } : {}) })
}

export function projectPythonDebuggerProvenance(from: string = getCwd()): PythonDebuggerProvenance {
  return projectPythonDebugAdapter(from).provenance
}

export async function projectPythonDebuggerProvenanceAsync(from: string = getCwd(), signal?: AbortSignal): Promise<PythonDebuggerProvenance> {
  return (await projectPythonDebugAdapterAsync(from, signal)).provenance
}


function fileContains(p: string, needle: string): boolean {
  try {
    return readFileSync(p, 'utf8').includes(needle)
  } catch (error) {
    passedOver(error)
    return false
  }
}

let profileCache: { at: number; key: string; profile: PythonProjectProfile } | null = null

export function buildPythonProjectProfile(from: string = getCwd()): PythonProjectProfile {
  const { root, markers } = findPythonProjectRoot(from)
  const key = selectionKey(root)
  if (profileCache && profileCache.key === key && Date.now() - profileCache.at < CACHE_TTL_MS) {
    return profileCache.profile
  }
  const interpreter = selectPythonInterpreter(from)

  const pyproject = path.join(root, 'pyproject.toml')
  const setupCfg = path.join(root, 'setup.cfg')

  let pytestEvidence: string | undefined
  if (existsSync(path.join(root, 'pytest.ini'))) pytestEvidence = 'pytest.ini'
  else if (existsSync(pyproject) && fileContains(pyproject, '[tool.pytest')) pytestEvidence = 'pyproject.toml [tool.pytest]'
  else if (existsSync(setupCfg) && fileContains(setupCfg, '[tool:pytest]')) pytestEvidence = 'setup.cfg [tool:pytest]'
  else if (existsSync(path.join(root, 'conftest.py'))) pytestEvidence = 'conftest.py'
  else if (existsSync(path.join(root, 'tests', 'conftest.py'))) pytestEvidence = 'tests/conftest.py'
  const pytestConfigured = pytestEvidence !== undefined

  const testFiles = findPythonTestFiles(root)
  const unittestFiles = testFiles.slice(0, TEST_FILE_SNIFF_CAP).filter(f => carriesUnittest(path.join(root, f)))
  const bareFiles = testFiles.filter(f => !unittestFiles.includes(f))
  if (!pytestConfigured && bareFiles.length > 0) {
    pytestEvidence = `${bareFiles.length} bare test file(s): ${bareFiles.slice(0, 3).join(', ')}${bareFiles.length > 3 ? ', …' : ''}`
  }

  let unittestEvidence: string | undefined
  if (unittestFiles.length > 0) unittestEvidence = `${unittestFiles[0]} carries unittest.TestCase / unittest.main`
  for (const dir of ['tests', 'test']) {
    if (unittestEvidence !== undefined) break
    if (existsSync(path.join(root, dir))) unittestEvidence = `${dir}/ directory`
  }

  let pyrightEvidence: string | undefined
  if (existsSync(path.join(root, 'pyrightconfig.json'))) pyrightEvidence = 'pyrightconfig.json'
  else if (existsSync(pyproject) && fileContains(pyproject, '[tool.pyright')) pyrightEvidence = 'pyproject.toml [tool.pyright]'

  const { probeRuff } = require('../lsp/ruffLane.js') as typeof import('../lsp/ruffLane.js')
  const ruffProbe = probeRuff()
  const ruffBin = ruffProbe.ruffPath ?? null
  const ruffVersion = ruffProbe.version
  let ruffConfigEvidence: string | undefined
  if (existsSync(path.join(root, '.ruff.toml'))) ruffConfigEvidence = '.ruff.toml'
  else if (existsSync(path.join(root, 'ruff.toml'))) ruffConfigEvidence = 'ruff.toml'
  else if (existsSync(pyproject) && fileContains(pyproject, '[tool.ruff')) ruffConfigEvidence = 'pyproject.toml [tool.ruff]'

  const packageRootHints = [
    ...(existsSync(path.join(root, 'src')) ? [path.join(root, 'src')] : []),
    root,
  ]

  const profile: PythonProjectProfile = {
    projectRoot: root,
    markers,
    interpreter,
    packageRootHints,
    testFrameworks: {
      pytest: { detected: pytestEvidence !== undefined, ...(pytestEvidence ? { evidence: pytestEvidence } : {}), configured: pytestConfigured },
      unittest: {
        detected: unittestEvidence !== undefined,
        ...(unittestEvidence ? { evidence: unittestEvidence } : {}),
      },
      testFiles,
      bareFiles,
    },
    pyright: { configured: pyrightEvidence !== undefined, ...(pyrightEvidence ? { evidence: pyrightEvidence } : {}) },
    ruff: {
      available: ruffBin !== null && ruffBin !== undefined,
      ...(ruffVersion ? { version: ruffVersion } : {}),
      configured: ruffConfigEvidence !== undefined,
      ...(ruffConfigEvidence ? { evidence: ruffConfigEvidence } : {}),
    },
    debugger: projectPythonDebuggerProvenance(from),
    collectedAt: Date.now(),
  }
  profileCache = { at: Date.now(), key, profile }
  return profile
}
