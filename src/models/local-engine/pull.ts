import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import type { EnginePullProgress } from './contracts.js'
import { ENGINE_COMMAND_WORDS, engineCommand, engineEntry, type EngineIo } from './engine.js'
import { cacheDirOfRepo, hfCacheRoot } from './hfCache.js'
import { engineCheckpointOf } from './server/models.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { startInterval, stopInterval } from '../../platform/async/timers.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'

export type PullIo = EngineIo & {
  cacheRoot?: string
  signal?: AbortSignal
  pollMs?: number
  spawnImpl?: typeof spawn
  logDir?: string
}

function cacheBytesOf(root: string, repo: string): number {
  const blobs = join(root, cacheDirOfRepo(repo), 'blobs')
  let names: string[]
  try {
    names = readdirSync(blobs)
  } catch (error) {
    passedOver(error)
    return 0
  }
  let total = 0
  for (const name of names) {
    try {
      total += statSync(join(blobs, name)).size
    } catch (error) {
      passedOver(error)
    }
  }
  return total
}

export function pullCommandLine(repo: string): string {
  return `${ENGINE_COMMAND_WORDS} pull ${repo}`
}

export class EnginePullError extends Error {
  constructor(message: string, public readonly repo: string, public readonly stopped: boolean) {
    super(message)
  }
}

const pulls = new Map<string, ChildProcess>()

export function stopEnginePull(repo: string): boolean {
  const child = pulls.get(repo)
  if (child === undefined) return false
  child.kill('SIGTERM')
  return true
}

export async function pullCheckpoint(repo: string, onProgress: (progress: EnginePullProgress) => void, io: PullIo = {}): Promise<void> {
  const point = engineCheckpointOf(repo)
  if (point === undefined) throw new EnginePullError(`Mercury's engine has no checkpoint named ${repo}`, repo, false)
  const root = io.cacheRoot ?? hfCacheRoot(io.env ?? hostEnv(), io.home ?? homedir())
  const logDir = io.logDir ?? join(getMercuryHome(), 'local-engine')
  mkdirSync(logDir, { recursive: true })
  const logFd = openSync(join(logDir, `pull-${cacheDirOfRepo(point.repo)}.log`), 'a')
  const launch = io.spawnImpl ?? spawn
  const { command, args } = engineCommand(io.entry ?? engineEntry())
  let child: ChildProcess
  try {
    child = launch(command, [...args, 'pull', point.repo], { env: { ...(io.env === undefined ? subprocessEnv() : io.env), ...(io.cacheRoot !== undefined ? { HF_HUB_CACHE: io.cacheRoot } : {}) }, stdio: ['ignore', logFd, logFd], windowsHide: true })
  } finally {
    closeSync(logFd)
  }
  pulls.set(repo, child)
  const abort = (): void => {
    child.kill('SIGTERM')
  }
  io.signal?.addEventListener('abort', abort, { once: true })
  const unregister = registerCleanup(async () => abort())
  const report = (): void => onProgress({ repo, bytes: cacheBytesOf(root, point.repo), totalBytes: point.downloadBytes })
  report()
  const poll = startInterval(report, io.pollMs ?? 500)
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
      child.once('error', () => resolve({ code: null, signal: null }))
      child.once('exit', (code, signal) => resolve({ code, signal }))
    })
    report()
    if (exit.signal !== null || io.signal?.aborted) throw new EnginePullError('the download stopped · it resumes next time', repo, true)
    if (exit.code !== 0) throw new EnginePullError(`the pull exited ${exit.code ?? 'without a code'}`, repo, false)
  } finally {
    stopInterval(poll)
    unregister()
    io.signal?.removeEventListener('abort', abort)
    if (pulls.get(repo) === child) pulls.delete(repo)
  }
}

export type PullPace = { bytesPerSecond?: number; secondsLeft?: number }

export function pullPace(samples: readonly { at: number; bytes: number }[], totalBytes: number | undefined): PullPace {
  const first = samples[0]
  const last = samples[samples.length - 1]
  if (first === undefined || last === undefined) return {}
  const seconds = (last.at - first.at) / 1000
  if (seconds <= 0 || last.bytes <= first.bytes) return {}
  const bytesPerSecond = (last.bytes - first.bytes) / seconds
  return { bytesPerSecond, ...(totalBytes !== undefined && totalBytes > last.bytes ? { secondsLeft: (totalBytes - last.bytes) / bytesPerSecond } : {}) }
}

export function pullPercent(bytes: number, totalBytes: number | undefined): number | undefined {
  if (totalBytes === undefined || totalBytes <= 0) return undefined
  return Math.max(0, Math.min(99, Math.floor((bytes / totalBytes) * 100)))
}
