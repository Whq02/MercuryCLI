
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  evalEnabled,
  evalLanguageEnabled,
  evalPythonOverride,
  type EvalLanguage,
  type EvalLanguageAvailability,
} from './contracts.js'
import { killChildOnAbort } from '../../../platform/processes/processGroup.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { storePythonInstallerAlias, venvPythonPath } from '../../../platform/host-os/programs.js'

const PROBE_TTL_MS = 30_000
const PROBE_TIMEOUT_MS = 4_000

type ProbeResult = { ok: true; version: string } | { ok: false; whyNot: string }

function runProbe(path: string, versionArgs: string[], signal?: AbortSignal): Promise<ProbeResult> {
  if (signal?.aborted) return Promise.resolve({ ok: false, whyNot: 'aborted' })
  return new Promise(resolve => {
    try {
      const env = { ...subprocessEnv() }
      const installer = storePythonInstallerAlias(path, env)
      if (installer !== null) {
        resolve({ ok: false, whyNot: `${installer} is the Microsoft Store's Python installer, not a Python` })
        return
      }
      const child = execFile(
        path,
        versionArgs,
        { windowsHide: true, timeout: PROBE_TIMEOUT_MS, encoding: 'utf8', env },
        (error, stdout, stderr) => {
          if (error) {
            const code = (error as NodeJS.ErrnoException & { code?: number | string }).code
            resolve({ ok: false, whyNot: typeof code === 'number' ? `exit ${code}` : String(error.message) })
            return
          }
          resolve({ ok: true, version: `${stdout ?? ''}${stderr ?? ''}`.trim() })
        },
      )
      killChildOnAbort(child, signal)
    } catch (error) {
      resolve({ ok: false, whyNot: String(error) })
    }
  })
}

function pythonVersionTuple(version: string): [number, number] | null {
  const match = /Python\s+(\d+)\.(\d+)/.exec(version)
  if (!match) return null
  return [Number(match[1]), Number(match[2])]
}

function pythonCandidates(cwd: string, env: NodeJS.ProcessEnv = hostEnv(), platform: NodeJS.Platform = process.platform): string[] {
  const candidates: string[] = []
  const explicit = evalPythonOverride()
  if (explicit) candidates.push(explicit)
  const venv = env.VIRTUAL_ENV?.trim()
  if (venv) {
    const bin = venvPythonPath(venv, platform)
    if (existsSync(bin)) candidates.push(bin)
  }
  const local = venvPythonPath(join(cwd, '.venv'), platform)
  if (existsSync(local)) candidates.push(local)
  candidates.push('python3')
  if (platform === 'win32') candidates.push('python', 'py')
  return candidates
}

type Choice = { current: EvalLanguageAvailability; ready?: Promise<EvalLanguageAvailability> }
type Search = { ready: Promise<EvalLanguageAvailability>; controller: AbortController; callers: number }

function joinSearch(search: Search, current: EvalLanguageAvailability, signal?: AbortSignal): Choice {
  search.callers++
  if (!signal) return { current, ready: search.ready }
  const ready = new Promise<EvalLanguageAvailability>((done, reject) => {
    const leave = (): void => {
      if (--search.callers === 0) search.controller.abort()
      done(current)
    }
    if (signal.aborted) return leave()
    signal.addEventListener('abort', leave, { once: true })
    search.ready.then(done, reject).finally(() => signal.removeEventListener('abort', leave))
  })
  return { current, ready }
}

export function evalInterpreterDiscovery(probeVersion = runProbe, candidates = pythonCandidates) {
  const recent = new Map<EvalLanguage, { key: string; at: number; row: EvalLanguageAvailability }>()
  const running = new Map<string, Search>()

  async function resolve(language: EvalLanguage, paths: string[], signal?: AbortSignal): Promise<EvalLanguageAvailability> {
    let whyNot = 'no python3 found on PATH'
    for (const path of paths) {
      const answer = await probeVersion(path, ['--version'], signal)
      if (signal?.aborted) return { language, available: false, probing: true, whyNot: 'aborted' }
      if (!answer.ok) {
        whyNot = language === 'py' ? `${path}: ${answer.whyNot}` : `no node binary reachable (host: ${process.execPath}; PATH probe failed: ${answer.whyNot})`
        continue
      }
      if (language === 'py') {
        const version = pythonVersionTuple(answer.version)
        if (!version || version[0] < 3 || (version[0] === 3 && version[1] < 10)) {
          whyNot = `${path} is ${answer.version} — Python 3.10+ is required`
          continue
        }
      }
      return { language, available: true, interpreterPath: path, version: answer.version }
    }
    return { language, available: false, whyNot }
  }

  function choice(language: EvalLanguage, cwd: string, signal?: AbortSignal): Choice {
    if (language === 'js' && /node/i.test(basename(process.execPath))) {
      return { current: { language, available: true, interpreterPath: process.execPath, version: process.version } }
    }
    const paths = language === 'py' ? [...new Set(candidates(cwd))] : ['node']
    const key = JSON.stringify([language, cwd, process.cwd(), hostEnv().PATH, paths])
    const last = recent.get(language)
    if (last?.key === key && Date.now() - last.at < PROBE_TTL_MS) return { current: last.row }
    const current: EvalLanguageAvailability = last?.key === key ? last.row : { language, available: false, probing: true, whyNot: `probing ${paths[0]} (the first answer is pending)` }
    if (signal?.aborted) return { current }
    const active = running.get(key)
    if (active && !active.controller.signal.aborted) return joinSearch(active, current, signal)
    const controller = new AbortController()
    const ready = resolve(language, paths, controller.signal).then(row => {
      if (!controller.signal.aborted) recent.set(language, { key, at: Date.now(), row })
      return row
    }).finally(() => {
      if (running.get(key)?.ready === ready) running.delete(key)
    })
    const search = { ready, controller, callers: 0 }
    running.set(key, search)
    return joinSearch(search, current, signal)
  }

  function catalogue(cwd: string, signal?: AbortSignal): Choice[] {
    return (['py', 'js'] as const).map(language => {
      if (!evalEnabled()) return { current: { language, available: false, whyNot: 'MERCURY_EVAL is off' } }
      if (!evalLanguageEnabled(language)) return { current: { language, available: false, whyNot: language === 'py' ? 'MERCURY_EVAL_PY is off' : 'MERCURY_EVAL_JS is off' } }
      return choice(language, cwd, signal)
    })
  }

  const settle = (answer: Choice): Promise<EvalLanguageAvailability> => answer.ready ?? Promise.resolve(answer.current)
  return {
    evalAvailability: (cwd: string) => catalogue(cwd).map(answer => answer.current),
    primeEvalAvailability: (cwd: string, signal?: AbortSignal) => Promise.all(catalogue(cwd, signal).map(settle)),
    settledPython: (cwd: string) => settle(choice('py', cwd)),
  }
}

export const { evalAvailability, primeEvalAvailability, settledPython } = evalInterpreterDiscovery()
