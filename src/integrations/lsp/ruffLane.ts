
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { flagEnabled } from '../../platform/substrate/flagRegistry.js'
import { getCwd } from '../../platform/files/cwd.js'
import { resolveProgramInPath } from '../../platform/host-os/programs.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { languageServerEnv } from '../../platform/processes/subprocessEnv.js'
import { whichSync } from '../../platform/processes/which.js'
import { findPythonProjectRoot, pythonEnvironmentInterpreters, type PythonEnvKind } from '../ide/pythonProject.js'
import { mercuryLspEnabled } from './mercuryLsp.js'
import type { ScopedLspServerConfig } from './types.js'

export const MERCURY_RUFF_SERVER_NAME = 'mercury-ruff'

const RUFF_SERVER_FLOOR: [number, number, number] = [0, 5, 3]

interface RuffProbe {
  available: boolean
  ruffPath?: string
  source?: PythonEnvKind | 'path'
  version?: string
  reason?: string
  probing?: true
}

const VERSION_TTL_MS = 30_000
const VERSION_TIMEOUT_MS = 8_000

type VersionResult = { ok: true; version: string } | { ok: false; reason: string }
interface VersionEntry {
  at: number
  result: VersionResult | null
  inflight: Promise<VersionResult> | null
}
const versionCache = new Map<string, VersionEntry>()

function versionAtLeast(v: string, floor: [number, number, number]): boolean {
  const parts = v.split('.').map(n => Number(n))
  const [a, b, c] = [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
  if (a !== floor[0]) return a > floor[0]
  if (b !== floor[1]) return b > floor[1]
  return c >= floor[2]
}

function runVersionProbe(bin: string): Promise<VersionResult> {
  return new Promise(resolve => {
    try {
      execFile(
        bin,
        ['--version'],
        { windowsHide: true, timeout: VERSION_TIMEOUT_MS, encoding: 'utf8', env: { ...languageServerEnv() } },
        (error, stdout) => {
          const version = String(stdout ?? '').trim().replace(/^ruff\s+/, '')
          if (error || !version) {
            const code = (error as (NodeJS.ErrnoException & { code?: number | string }) | null)?.code
            const why = typeof code === 'number' ? `exit ${code}` : error ? error.message : 'no output'
            resolve({ ok: false, reason: `ruff --version failed (${why})` })
            return
          }
          resolve({ ok: true, version })
        },
      )
    } catch (e) {
      resolve({ ok: false, reason: `ruff probe failed: ${e instanceof Error ? e.message : String(e)}` })
    }
  })
}

function readVersion(bin: string, mayStart: boolean): VersionResult | null {
  let entry = versionCache.get(bin)
  if (!entry) {
    entry = { at: 0, result: null, inflight: null }
    versionCache.set(bin, entry)
  }
  const stale = entry.result === null || Date.now() - entry.at >= VERSION_TTL_MS
  if (mayStart && stale && entry.inflight === null) {
    const owner = entry
    owner.inflight = runVersionProbe(bin).then(result => {
      owner.result = result
      owner.at = Date.now()
      owner.inflight = null
      return result
    })
  }
  return entry.result
}

function findRuff(): Required<Pick<RuffProbe, 'ruffPath' | 'source'>> | null {
  const onPath = whichSync('ruff')
  if (onPath) return { ruffPath: onPath, source: 'path' }
  for (const { command, envKind } of pythonEnvironmentInterpreters(findPythonProjectRoot(getCwd()).root)) {
    const beside = resolveProgramInPath(join(dirname(command), 'ruff'), '')
    if (beside) return { ruffPath: beside, source: envKind }
  }
  return null
}

export function probeRuff(mayRunProjectProgram = true): RuffProbe {
  const found = findRuff()
  if (!found) {
    return {
      available: false,
      reason: "no ruff in the project's environment or on PATH (install: brew install ruff · pipx install ruff · uv tool install ruff) — lint/fix/format for Python stays off",
    }
  }
  const version = readVersion(found.ruffPath, mayRunProjectProgram || found.source === 'path')
  if (version === null) return { available: true, ...found, probing: true }
  if (!version.ok) return { available: false, ...found, reason: version.reason }
  if (!versionAtLeast(version.version, RUFF_SERVER_FLOOR)) {
    return {
      available: false,
      ...found,
      version: version.version,
      reason: `ruff ${version.version} predates \`ruff server\` (needs ≥${RUFF_SERVER_FLOOR.join('.')}) — upgrade ruff`,
    }
  }
  return { available: true, ...found, version: version.version }
}

export async function primeRuffProbe(): Promise<RuffProbe> {
  const first = probeRuff()
  if (!first.probing || !first.ruffPath) return first
  const inflight = versionCache.get(first.ruffPath)?.inflight
  if (inflight) await inflight
  return probeRuff()
}

export function _resetRuffProbeCacheForTesting(): void {
  versionCache.clear()
}

export function builtinRuffServer(): Record<string, ScopedLspServerConfig> {
  if (!mercuryLspEnabled() || !flagEnabled('MERCURY_LSP_PYTHON')) return {}
  const probe = probeRuff(false)
  if (!probe.available || !probe.ruffPath) {
    logForDebugging(`[LSP BUILTIN] mercury-ruff unavailable: ${probe.reason ?? 'unknown'}`)
    return {}
  }
  return {
    [MERCURY_RUFF_SERVER_NAME]: {
      command: probe.ruffPath,
      args: ['server'],
      extensionToLanguage: { '.py': 'python' },
      transport: 'stdio',
      workspaceFolder: findPythonProjectRoot(getCwd()).root,
      startupTimeout: 15_000,
      maxRestarts: 2,
      scope: 'dynamic',
      source: 'mercury-builtin',
    },
  }
}
