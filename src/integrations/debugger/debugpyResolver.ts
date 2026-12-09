
import { execFile, spawnSync } from 'node:child_process'
import { killChildOnAbort } from '../../platform/processes/processGroup.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import envPaths from 'env-paths'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'
import { pythonBinaryFor, pythonPackPlatform } from '../../platform/update-channel/vendoredPython.js'
import { lockPathParts } from '../../platform/update-channel/vendoredRuntime.js'
import { passedOver } from '../../platform/errors/passedOver.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.join(__filename, '../')

export interface PythonDebuggerProvenance {
  interpreter?: string
  interpreterVersion?: string
  adapterSource: 'bundled' | 'environment' | 'none'
  debugpyVersion?: string
  adapterPath?: string
  bundleState: 'vendored' | 'absent'
  lastProbe: string
}

export type PythonAdapterResolution =
  | {
      state: 'ok'
      command: string
      args: string[]
      debuggee: string
      provenance: PythonDebuggerProvenance
    }
  | {
      state: 'unavailable'
      reason: string
      remedy: string
      provenance: PythonDebuggerProvenance
    }

const PROBE_TIMEOUT_MS = 8_000
const CACHE_TTL_MS = 30_000
const PYCACHE_KEYS_KEPT = 4

const UNAVAILABLE_REMEDY =
  'rebuild the artifact with the pinned adapter (bun run scripts/vendor/fetch-debugpy.ts && bun run build.ts), ' +
  'or install debugpy into the interpreter (pip install debugpy)'


let pycachePrefixMemo: string | null | undefined
function pycachePrefix(): string | null {
  if (pycachePrefixMemo !== undefined) return pycachePrefixMemo
  try {
    const manifestPath = path.resolve(__dirname, 'manifest.json')
    let buildKey = 'dev'
    if (existsSync(manifestPath)) {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8')) as { buildTree?: string }
      if (typeof m.buildTree === 'string' && m.buildTree.length >= 12) {
        buildKey = m.buildTree.slice(0, 12)
      }
    }
    const parent = path.join(envPaths('mercury').cache, 'pycache')
    const root = path.join(parent, buildKey)
    mkdirSync(root, { recursive: true })
    try {
      const now = new Date()
      utimesSync(root, now, now)
      const others = readdirSync(parent)
        .filter(entry => entry !== buildKey)
        .map(entry => {
          const full = path.join(parent, entry)
          let usedAt = 0
          try {
            usedAt = statSync(full).mtimeMs
          } catch (error) {
            passedOver(error)
          }
          return { full, usedAt }
        })
        .sort((a, b) => b.usedAt - a.usedAt)
      for (const stale of others.slice(PYCACHE_KEYS_KEPT - 1)) rmSync(stale.full, { recursive: true, force: true })
    } catch (error) {
      passedOver(error)
    }
    pycachePrefixMemo = root
  } catch {
    pycachePrefixMemo = null
  }
  return pycachePrefixMemo
}

export function pythonSpawnEnv(): NodeJS.ProcessEnv {
  const prefix = pycachePrefix()
  return prefix !== null
    ? { ...subprocessEnv(), PYTHONPYCACHEPREFIX: prefix }
    : { ...subprocessEnv(), PYTHONDONTWRITEBYTECODE: '1' }
}

export function debugpyVendorRoot(): string | null {
  const override = flagEnv('MERCURY_DEBUGPY_VENDOR_DIR')
  const root = override && override !== '' ? override : path.resolve(__dirname, 'vendor', 'debugpy')
  return existsSync(path.join(root, 'debugpy', 'adapter', '__main__.py')) ? root : null
}

export function bundledPythonInterpreter(): string | null {
  const host = pythonPackPlatform(process.platform, process.arch)
  if (host === null) return null
  const override = flagEnv('MERCURY_PYTHON_VENDOR_DIR')
  const root = override && override !== '' ? override : path.resolve(__dirname, 'vendor', 'python')
  const binary = path.join(root, ...lockPathParts(pythonBinaryFor(host)))
  return existsSync(binary) ? binary : null
}

function debugpyVendorDiagnosis(): {
  pin: string | null
  pinBroken: boolean
  bundledPresent: boolean
} {
  const override = flagEnv('MERCURY_DEBUGPY_VENDOR_DIR')
  const pin = override && override !== '' ? override : null
  const adapterAt = (root: string): boolean => existsSync(path.join(root, 'debugpy', 'adapter', '__main__.py'))
  return {
    pin,
    pinBroken: pin !== null && !adapterAt(pin),
    bundledPresent: adapterAt(path.resolve(__dirname, 'vendor', 'debugpy')),
  }
}

function vendoredVersion(root: string): string | undefined {
  try {
    const m = JSON.parse(
      readFileSync(path.join(root, '.vendor-manifest.json'), 'utf8'),
    ) as { version?: string }
    return typeof m.version === 'string' ? m.version : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function defaultInterpreterCandidates(): string[] {
  const out = ['python3', 'python']
  if (process.platform === 'win32') out.push('py')
  if (process.platform === 'darwin') out.push('/usr/bin/python3')
  return out
}

interface ResolveOptions {
  candidates?: string[]
  exclusive?: boolean
  signal?: AbortSignal
}

interface ProbeOutcome {
  ok: boolean
  interpreterVersion?: string
  debugpyVersion?: string
  detail: string
}

function debugpyProbeScript(vendorRoot: string | null): string {
  return (
    'import sys\n' +
    'assert sys.version_info >= (3, 10), "python %d.%d < 3.10" % sys.version_info[:2]\n' +
    (vendorRoot ? `sys.path.insert(0, ${JSON.stringify(vendorRoot)})\n` : '') +
    'import debugpy\n' +
    'import debugpy._vendored.force_pydevd\n' +
    'print("%d.%d.%d" % sys.version_info[:3], debugpy.__version__)\n'
  )
}

function parseDebugpyProbe(interpreter: string, vendorRoot: string | null, ok: boolean, stdout: string, stderr: string, code: number | null): ProbeOutcome {
  if (ok) {
    const [pyVersion, debugpyVersion] = stdout.trim().split(/\s+/)
    return {
      ok: true,
      ...(pyVersion ? { interpreterVersion: pyVersion } : {}),
      ...(debugpyVersion ? { debugpyVersion } : {}),
      detail: `pydevd import chain OK via ${interpreter}${vendorRoot ? ' (vendored tree)' : ' (installed module)'}`,
    }
  }
  const tail = stderr.trim().split('\n').slice(-2).join(' · ').slice(0, 220)
  return { ok: false, detail: `${interpreter}: ${tail || `probe exited ${code ?? 'null'}`}` }
}

function probeInterpreter(interpreter: string, vendorRoot: string | null): ProbeOutcome {
  const script = debugpyProbeScript(vendorRoot)
  try {
    const r = spawnSync(interpreter, ['-c', script], {
      windowsHide: true,
      timeout: PROBE_TIMEOUT_MS,
      encoding: 'utf8',
      env: pythonSpawnEnv(),
    })
    if (r.error) throw r.error
    return parseDebugpyProbe(interpreter, vendorRoot, r.status === 0, r.stdout ?? '', r.stderr ?? '', r.status)
  } catch (e) {
    return { ok: false, detail: `${interpreter}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

function probeInterpreterAsync(interpreter: string, vendorRoot: string | null, signal?: AbortSignal): Promise<ProbeOutcome> {
  if (signal?.aborted) return Promise.resolve({ ok: false, detail: `${interpreter}: aborted` })
  const script = debugpyProbeScript(vendorRoot)
  return new Promise(resolve => {
    try {
      const child = execFile(
        interpreter,
        ['-c', script],
        {
          windowsHide: true,
          timeout: PROBE_TIMEOUT_MS,
          encoding: 'utf8',
          env: pythonSpawnEnv(),
          ...(signal !== undefined ? { signal, killSignal: 'SIGKILL' } : {}),
        },
        (error, stdout, stderr) => {
          if (error) {
            const code = typeof (error as NodeJS.ErrnoException & { status?: number }).code === 'number'
              ? ((error as unknown as { code: number }).code)
              : null
            if (stderr) resolve(parseDebugpyProbe(interpreter, vendorRoot, false, stdout ?? '', stderr, code))
            else resolve({ ok: false, detail: `${interpreter}: ${error.message}` })
            return
          }
          resolve(parseDebugpyProbe(interpreter, vendorRoot, true, stdout ?? '', stderr ?? '', 0))
        },
      )
      killChildOnAbort(child, signal)
    } catch (e) {
      resolve({ ok: false, detail: `${interpreter}: ${e instanceof Error ? e.message : String(e)}` })
    }
  })
}

let cache: { at: number; key: string; result: PythonAdapterResolution } | null = null
let inflight: { key: string; run: Promise<PythonAdapterResolution> } | null = null

function resolveDebuggee(candidates: string[], vendorRoot: string, bundled: string, exclusive: boolean): { interpreter: string } | { refused: true } {
  for (const interpreter of candidates) {
    if (probeInterpreter(interpreter, vendorRoot).ok) return { interpreter }
  }
  return exclusive ? { refused: true } : { interpreter: bundled }
}

function unavailableAdapter(opts: ResolveOptions | undefined, candidates: string[], bundleState: PythonDebuggerProvenance['bundleState'], failures: string[]): PythonAdapterResolution {
  const reason =
    failures.length > 0
      ? `no viable Python debug interpreter${opts?.exclusive ? ` (explicit pin ${candidates[0]})` : ''} — ${failures.slice(0, 3).join(' | ')}`
      : `no Python interpreter found (tried ${candidates.join(', ')})`
  const vendorDiag = debugpyVendorDiagnosis()
  const remedy = vendorDiag.pinBroken
    ? `MERCURY_DEBUGPY_VENDOR_DIR points at ${vendorDiag.pin}, which holds no debugpy adapter${
        vendorDiag.bundledPresent
          ? " — the artifact's own vendored debugpy IS present; unset the pin to use it"
          : ''
      }; fix or unset the pin`
    : UNAVAILABLE_REMEDY
  return {
    state: 'unavailable',
    reason,
    remedy,
    provenance: {
      adapterSource: 'none',
      bundleState,
      lastProbe: failures[0] ?? 'no interpreter candidates resolved',
    },
  }
}

export function resolvePythonDebugAdapter(opts?: ResolveOptions): PythonAdapterResolution {
  const vendorRoot = debugpyVendorRoot()
  const bundled = vendorRoot ? bundledPythonInterpreter() : null
  const candidates =
    opts?.exclusive && opts.candidates?.[0]
      ? [opts.candidates[0]]
      : (opts?.candidates?.length ? opts.candidates : defaultInterpreterCandidates())
  const key = `${opts?.exclusive ? 'x:' : ''}${candidates.join(',')}::${vendorRoot ?? 'no-vendor'}::${bundled ?? 'no-python'}`
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS) return cache.result

  const bundleState: PythonDebuggerProvenance['bundleState'] = vendorRoot ? 'vendored' : 'absent'
  const failures: string[] = []
  let result: PythonAdapterResolution | null = null

  if (vendorRoot && bundled) {
    const probe = probeInterpreter(bundled, vendorRoot)
    if (probe.ok) {
      const debuggee = resolveDebuggee(candidates, vendorRoot, bundled, opts?.exclusive === true)
      if (!('refused' in debuggee)) {
        result = {
          state: 'ok',
          command: bundled,
          args: [path.join(vendorRoot, 'debugpy', 'adapter')],
          debuggee: debuggee.interpreter,
          provenance: {
            interpreter: bundled,
            ...(probe.interpreterVersion ? { interpreterVersion: probe.interpreterVersion } : {}),
            adapterSource: 'bundled',
            debugpyVersion: vendoredVersion(vendorRoot) ?? probe.debugpyVersion ?? 'unknown',
            adapterPath: vendorRoot,
            bundleState,
            lastProbe: probe.detail,
          },
        }
      }
    } else {
      failures.push(probe.detail)
    }
  }

  for (const interpreter of candidates) {
    if (result) break
    if (vendorRoot) {
      const probe = probeInterpreter(interpreter, vendorRoot)
      if (probe.ok) {
        result = {
          state: 'ok',
          command: interpreter,
          args: [path.join(vendorRoot, 'debugpy', 'adapter')],
          debuggee: interpreter,
          provenance: {
            interpreter,
            ...(probe.interpreterVersion ? { interpreterVersion: probe.interpreterVersion } : {}),
            adapterSource: 'bundled',
            debugpyVersion: vendoredVersion(vendorRoot) ?? probe.debugpyVersion ?? 'unknown',
            adapterPath: vendorRoot,
            bundleState,
            lastProbe: probe.detail,
          },
        }
        break
      }
      failures.push(probe.detail)
    }
    const envProbe = probeInterpreter(interpreter, null)
    if (envProbe.ok) {
      result = {
        state: 'ok',
        command: interpreter,
        args: ['-m', 'debugpy.adapter'],
        debuggee: interpreter,
        provenance: {
          interpreter,
          ...(envProbe.interpreterVersion ? { interpreterVersion: envProbe.interpreterVersion } : {}),
          adapterSource: 'environment',
          ...(envProbe.debugpyVersion ? { debugpyVersion: envProbe.debugpyVersion } : {}),
          adapterPath: '-m debugpy.adapter',
          bundleState,
          lastProbe: envProbe.detail,
        },
      }
      break
    }
    if (!vendorRoot) failures.push(envProbe.detail)
  }

  if (!result) result = unavailableAdapter(opts, candidates, bundleState, failures)

  cache = { at: Date.now(), key, result }
  return result
}

export async function resolvePythonDebugAdapterAsync(opts?: ResolveOptions): Promise<PythonAdapterResolution> {
  const vendorRoot = debugpyVendorRoot()
  const bundled = vendorRoot ? bundledPythonInterpreter() : null
  const candidates =
    opts?.exclusive && opts.candidates?.[0]
      ? [opts.candidates[0]]
      : (opts?.candidates?.length ? opts.candidates : defaultInterpreterCandidates())
  const key = `${opts?.exclusive ? 'x:' : ''}${candidates.join(',')}::${vendorRoot ?? 'no-vendor'}::${bundled ?? 'no-python'}`
  const signal = opts?.signal
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS) return cache.result
  if (inflight && inflight.key === key && signal === undefined) return inflight.run

  const run = (async (): Promise<PythonAdapterResolution> => {
    const bundleState: PythonDebuggerProvenance['bundleState'] = vendorRoot ? 'vendored' : 'absent'
    const failures: string[] = []
    let result: PythonAdapterResolution | null = null
    let firstCandidateProbe: ProbeOutcome | null = null

    if (vendorRoot && bundled && !signal?.aborted) {
      const firstCandidate = candidates[0]
      const [probe, prefetched] = await Promise.all([
        probeInterpreterAsync(bundled, vendorRoot, signal),
        firstCandidate !== undefined && firstCandidate !== bundled
          ? probeInterpreterAsync(firstCandidate, vendorRoot, signal)
          : Promise.resolve(null),
      ])
      firstCandidateProbe = prefetched
      if (probe.ok) {
        let debuggee: { interpreter: string } | { refused: true } | null = null
        for (let i = 0; i < candidates.length; i++) {
          if (signal?.aborted) break
          const interpreter = candidates[i]!
          const ok =
            i === 0 && firstCandidateProbe !== null
              ? firstCandidateProbe.ok
              : interpreter === bundled
                ? true
                : (await probeInterpreterAsync(interpreter, vendorRoot, signal)).ok
          if (ok) {
            debuggee = { interpreter }
            break
          }
        }
        debuggee ??= opts?.exclusive === true ? { refused: true } : { interpreter: bundled }
        if (!('refused' in debuggee)) {
          result = {
            state: 'ok',
            command: bundled,
            args: [path.join(vendorRoot, 'debugpy', 'adapter')],
            debuggee: debuggee.interpreter,
            provenance: {
              interpreter: bundled,
              ...(probe.interpreterVersion ? { interpreterVersion: probe.interpreterVersion } : {}),
              adapterSource: 'bundled',
              debugpyVersion: vendoredVersion(vendorRoot) ?? probe.debugpyVersion ?? 'unknown',
              adapterPath: vendorRoot,
              bundleState,
              lastProbe: probe.detail,
            },
          }
        }
      } else {
        failures.push(probe.detail)
      }
    }

    for (let i = 0; i < candidates.length; i++) {
      if (result || signal?.aborted) break
      const interpreter = candidates[i]!
      if (vendorRoot) {
        const probe = i === 0 && firstCandidateProbe !== null ? firstCandidateProbe : await probeInterpreterAsync(interpreter, vendorRoot, signal)
        if (probe.ok) {
          result = {
            state: 'ok',
            command: interpreter,
            args: [path.join(vendorRoot, 'debugpy', 'adapter')],
            debuggee: interpreter,
            provenance: {
              interpreter,
              ...(probe.interpreterVersion ? { interpreterVersion: probe.interpreterVersion } : {}),
              adapterSource: 'bundled',
              debugpyVersion: vendoredVersion(vendorRoot) ?? probe.debugpyVersion ?? 'unknown',
              adapterPath: vendorRoot,
              bundleState,
              lastProbe: probe.detail,
            },
          }
          break
        }
        failures.push(probe.detail)
      }
      const envProbe = await probeInterpreterAsync(interpreter, null, signal)
      if (envProbe.ok) {
        result = {
          state: 'ok',
          command: interpreter,
          args: ['-m', 'debugpy.adapter'],
          debuggee: interpreter,
          provenance: {
            interpreter,
            ...(envProbe.interpreterVersion ? { interpreterVersion: envProbe.interpreterVersion } : {}),
            adapterSource: 'environment',
            ...(envProbe.debugpyVersion ? { debugpyVersion: envProbe.debugpyVersion } : {}),
            adapterPath: '-m debugpy.adapter',
            bundleState,
            lastProbe: envProbe.detail,
          },
        }
        break
      }
      if (!vendorRoot) failures.push(envProbe.detail)
    }

    if (!result) result = unavailableAdapter(opts, candidates, bundleState, failures)

    if (!signal?.aborted) cache = { at: Date.now(), key, result }
    return result
  })()

  if (signal === undefined) inflight = { key, run }
  try {
    return await run
  } finally {
    if (inflight?.run === run) inflight = null
  }
}

