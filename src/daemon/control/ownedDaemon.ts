import { stampAgyGeneration } from '../../platform/environment/agyRunGeneration.js'
import { stampAgyLaunchRoots } from '../../platform/environment/agyLaunchRoots.js'
import { daemonDir } from './controlSocket.js'
import { nodeForBuild, resolveScriptPath } from './daemonBuild.js'
import { spawn } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { renameWithWin32RetrySync } from '../../platform/substrate/durablePublish.js'
import { registerCleanup } from '../../platform/processes/cleanupRegistry.js'
import { pidAlive } from '../../platform/processes/pidAlive.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { canonicalHomeSpelling, getMercuryHome } from '../../platform/environment/envUtils.js'
import { hasStoredOAuthToken } from '../../models/sign-in/credentials/auth.js'
import { subscribeSignInEpoch } from '../../models/sign-in/account-ledger/signInLedger.js'
import { STORED_TOKEN_SCRUB_VARS } from '../../platform/processes/subprocessEnv.js'
import { isProcessAlive, OWNER_FD_ENV, OWNER_PID_ENV } from './ownerWatch.js'
import { stampedTerminalPid, terminalStampsOf } from '../concourse-workers/record.js'
import { flagEnv, flagPair, flagSpellings, stampFlagOnEnv } from '../../platform/substrate/flagRegistry.js'
import { stampSpawnReceipt } from '../../platform/substrate/envStamps.js'
import type { Socket } from 'node:net'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { SESSION_VERBS } from '../runner-wire/sessionVerbs.js'
import { supportsGracefulSigterm } from '../../platform/host-os/processes.js'

const OWNER_PIPE_STDIO_INDEX = 3
const ownerPipeEnds = new Set<Socket>()

function shouldReapAutoStartedDaemon(persistEnv: string | undefined): boolean {
  return persistEnv !== '1'
}

const OWNED_SPAWN_COOLDOWN_MS = 30_000
const OWNED_SPAWN_SESSION_CAP = 5

interface OwnedSpawnHistory {
  lastAt: number
  count: number
}

function decideOwnedSpawn(
  history: OwnedSpawnHistory | undefined,
  now: number,
  cooldownMs = OWNED_SPAWN_COOLDOWN_MS,
  cap = OWNED_SPAWN_SESSION_CAP,
): 'spawn' | 'cooldown' | 'capped' {
  if (!history) return 'spawn'
  if (history.count >= cap) return 'capped'
  if (now - history.lastAt < cooldownMs) return 'cooldown'
  return 'spawn'
}

const spawnHistory = new Map<string, OwnedSpawnHistory>()

function decideDaemonReap(facts: {
  platform: NodeJS.Platform
  gracefulAsked: boolean
  stillAlive: boolean
}): 'already-down' | 'signal' | 'hard-kill' | 'asked' {
  if (!facts.stillAlive) return 'already-down'
  if (supportsGracefulSigterm(facts.platform)) return 'signal'
  return facts.gracefulAsked ? 'asked' : 'hard-kill'
}

async function shutdownOwnedDaemonGracefully(
  pid: number,
  opts?: {
    rpc?: (timeoutMs: number) => Promise<{ reply: { ok?: unknown; op?: unknown }; stayed: readonly string[] }>
    alive?: (pid: number) => boolean
    waitMs?: number
  },
): Promise<'settled' | 'unsettled' | 'asked'> {
  const alive = opts?.alive ?? pidAlive
  const waitMs = opts?.waitMs ?? DAEMON_GRACEFUL_WAIT_MS
  const rpc =
    opts?.rpc ??
    (async timeoutMs => {
      const { stopEveryDaemon } = await import('./stopDaemons.js')
      return stopEveryDaemon(timeoutMs)
    })
  try {
    const { reply, stayed } = await rpc(Math.min(waitMs, 2000))
    for (const line of stayed) console.error(`[daemon] ${line}`)
    if (reply.ok === true && reply.op === 'shutdown') return 'asked'
  } catch (error) {
    passedOver(error)
  }
  return alive(pid) ? 'unsettled' : 'settled'
}

const DAEMON_GRACEFUL_WAIT_MS = 1_500

function anotherLiveCockpitHoldsDaemon(
  exceptPid: number,
  workersPath: string = join(daemonDir(), 'concourse-workers.json'),
): boolean {
  let parsed: { workers?: Record<string, { endedAt?: number; parkedAt?: number; focusedBy?: string; attachedBy?: string; focusedAlso?: Array<{ by: string }> }> }
  try {
    parsed = JSON.parse(readFileSync(workersPath, 'utf8'))
  } catch (err) {
    if (isENOENT(err)) return false
    logForDebugging(`[daemon] ${workersPath} could not be read (${err instanceof SyntaxError ? 'it is not valid JSON' : errorMessage(err)}), so the daemon is left running for any other window that may still use it`)
    return true
  }
  for (const rec of Object.values(parsed.workers ?? {})) {
    if (rec.endedAt !== undefined || rec.parkedAt !== undefined) continue
    for (const by of terminalStampsOf(rec)) {
      const pid = stampedTerminalPid(by)
      if (pid !== undefined && pid !== exceptPid && isProcessAlive(pid)) return true
    }
  }
  return false
}

let noteLeftToDaemon = false

export function leaveNoteToDaemon(): boolean {
  if (!supportsGracefulSigterm()) return false
  noteLeftToDaemon = true
  return true
}

const reapedPids = new Set<number>()
function reapDaemonOnSessionExit(pid: number): void {
  if (reapedPids.has(pid)) return
  reapedPids.add(pid)
  let daemonLeftAlone = true
  let gracefulAsked = false
  let answered = false
  let leaving: Promise<void> | null = null
  const reap = (): void => {
    if (daemonLeftAlone || noteLeftToDaemon || anotherLiveCockpitHoldsDaemon(process.pid)) return
    const verdict = decideDaemonReap({
      platform: process.platform,
      gracefulAsked: gracefulAsked && answered,
      stillAlive: pidAlive(pid),
    })
    if (verdict === 'already-down' || verdict === 'asked') return
    try {
      process.kill(pid, 'SIGTERM')
    } catch (error) {
      passedOver(error)
    }
  }
  const leave = (): Promise<void> => {
    leaving ??= (async () => {
      if (!pidAlive(pid)) return
      const { tellDaemonTheWindowLeaves } = await import('../switchboard/windowLeaves.js')
      if ((await tellDaemonTheWindowLeaves()) === 'daemon-decides') return
      daemonLeftAlone = false
      if (supportsGracefulSigterm() || anotherLiveCockpitHoldsDaemon(process.pid)) return
      gracefulAsked = true
      const outcome = await shutdownOwnedDaemonGracefully(pid)
      logForDebugging(`[daemon] the owned daemon (pid ${pid}) was asked to shut down: ${outcome}`)
      answered = outcome === 'asked'
      if (outcome === 'unsettled') reap()
    })()
    return leaving
  }
  registerCleanup(leave)
  process.once('SIGHUP', () => void leave().then(reap))
  process.once('exit', reap)
}

export function adoptOwnedDaemonPid(pid: number): void {
  if (!shouldReapAutoStartedDaemon(flagEnv('MERCURY_DAEMON_PERSIST'))) return
  reapDaemonOnSessionExit(pid)
}

let ownedSpawnLabelThisProcess: string | null = null
const livingSpawned = new Set<number>()

export const spawnedDaemonLives = (pid: number): boolean => livingSpawned.has(pid)

let envKeptAuthAtSpawn = false
let freshSigninRestartAsked = false

export async function restartOwnedDaemonForFreshSignin(opts?: {
  rpc?: (req: { op: 'restart-when-idle'; proto: number; by: string }, o: { timeoutMs: number }) => Promise<unknown>
}): Promise<'asked' | 'not-applicable'> {
  if (!envKeptAuthAtSpawn || freshSigninRestartAsked) return 'not-applicable'
  if (ownedSpawnLabelThisProcess === null) return 'not-applicable'
  if (!hasStoredOAuthToken()) return 'not-applicable'
  freshSigninRestartAsked = true
  const rpc =
    opts?.rpc ??
    (async (req, o) => {
      const { daemonControlRpc } = await import('./controlSocket.js')
      return daemonControlRpc(req, o)
    })
  const { MERCURY_DAEMON_PROTO } = await import('./protocol.js')
  try {
    const reply = (await rpc(
      {
        op: 'restart-when-idle',
        proto: MERCURY_DAEMON_PROTO,
        by: 'fresh sign-in after an env-kept spawn — the successor re-runs the credential scrub',
      },
      { timeoutMs: 3000 },
    )) as { ok?: unknown } | null | undefined
    if (reply?.ok === false) freshSigninRestartAsked = false
  } catch (error) {
    freshSigninRestartAsked = false
    logForDebugging(`[daemon] the restart after a fresh sign-in was not asked (the next sign-in asks again): ${errorMessage(error)}`)
  }
  return 'asked'
}

type DaemonPoke = { op: 'signIns'; refresh: true } | { op: typeof SESSION_VERBS.extensionsChanged.daemon.op }
type PokeRoad = { rpc?: (req: DaemonPoke, o: { timeoutMs: number }) => Promise<unknown> }

function pokeDaemon(req: DaemonPoke, opts?: PokeRoad): Promise<void> {
  const rpc =
    opts?.rpc ??
    (async (asked, o) => {
      const { daemonControlRpc } = await import('./controlSocket.js')
      return daemonControlRpc(asked, o)
    })
  return rpc(req, { timeoutMs: 3000 }).then(
    () => undefined,
    passedOverAs(undefined),
  )
}

let signInPokeArmed = false

export function armDaemonSignInPoke(opts?: PokeRoad): void {
  if (signInPokeArmed) return
  signInPokeArmed = true
  subscribeSignInEpoch(() => {
    void pokeDaemon({ op: 'signIns', refresh: true }, opts)
  })
}

let extensionsPokeArmed = false

export function armDaemonExtensionsPoke(opts?: PokeRoad): void {
  if (extensionsPokeArmed) return
  extensionsPokeArmed = true
  void import('../../integrations/extensions/boot.js').then(boot => {
    boot.onExtensionsReloaded(() => {
      void pokeDaemon({ op: SESSION_VERBS.extensionsChanged.daemon.op }, opts)
    })
  }, passedOver)
}


const hostEntry: string | undefined = (globalThis as { Bun?: { main?: string } }).Bun?.main ?? process.argv[1]

function isMercuryEntry(script: string): boolean {
  const normalized = script.replace(/\\/g, '/')
  const name = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (/^mercury(?:\.m?js|\.cjs)?$/.test(name)) return true
  if (name === 'main.tsx' && /\/src\/main\.tsx$/.test(normalized)) return true
  return /\/src\/entrypoints\/[^/]+\.(?:m?[jt]sx?|cjs)$/.test(normalized)
}

export interface DaemonSpawnExit {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly error?: string
}

export interface SpawnedDaemonHandle {
  readonly pid: number
  readonly logPath: string
  readonly logOffset: number
  readonly exited: Promise<DaemonSpawnExit>
  readonly exitNow: () => DaemonSpawnExit | null
  readonly terminate: (signal?: NodeJS.Signals) => void
}

export type SpawnOwnedDaemonResult =
  | { readonly ok: true; readonly handle: SpawnedDaemonHandle }
  | {
      readonly ok: false
      readonly refusal: 'no-script' | 'not-mercury-entry' | 'cooldown' | 'capped' | 'spawn-error'
      readonly detail: string
      readonly logPath?: string
    }

const LOG_TAIL_MAX_BYTES = 8_192
const LOG_TAIL_MAX_LINES = 3
const LOG_TAIL_MAX_CHARS = 240

export function readDaemonLogTail(logPath: string, offset = 0): string {
  let fd: number | null = null
  try {
    fd = openSync(logPath, 'r')
    const size = fstatSync(fd).size
    if (size <= 0) return ''
    const start = offset > 0 && offset <= size ? Math.max(offset, size - LOG_TAIL_MAX_BYTES) : Math.max(0, size - LOG_TAIL_MAX_BYTES)
    const length = size - start
    if (length <= 0) return ''
    const buf = Buffer.alloc(length)
    const read = readSync(fd, buf, 0, length, start)
    const lines = buf
      .subarray(0, read)
      .toString('utf8')
      .split(/\r?\n/)
      .map(line => line.replace(/^\d{4}-\d{2}-\d{2}T\S+\s+/, '').trim())
      .filter(line => line.length > 0)
    if (lines.length === 0) return ''
    const joined = lines.slice(-LOG_TAIL_MAX_LINES).join(' · ')
    return joined.length > LOG_TAIL_MAX_CHARS ? `…${joined.slice(-(LOG_TAIL_MAX_CHARS - 1))}` : joined
  } catch (error) {
    passedOver(error)
    return ''
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch (error) {
        passedOver(error)
      }
    }
  }
}

export interface SpawnOwnedDaemonOptions {
  label?: string
  extraEnv?: Record<string, string | undefined>
  persist?: boolean
  script?: string
  node?: string
  ownerPipe?: boolean
  allowRetry?: boolean
}

export function spawnOwnedDaemonHandle(
  projectDir: string,
  opts?: SpawnOwnedDaemonOptions,
): SpawnOwnedDaemonResult {
  const label = opts?.label ?? 'daemon'
  const logPath = join(daemonDir(), 'daemon.log')
  const script = opts?.script ?? process.argv[1]
  if (!script) {
    logForDebugging(`[${label}] spawnOwnedDaemon: no process.argv[1]; cannot spawn daemon`)
    return { ok: false, refusal: 'no-script', detail: 'no Mercury entry script on argv; cannot start the daemon', logPath }
  }
  const node = opts?.node ?? nodeForBuild(dirname(resolveScriptPath(script)))
  if (opts?.script === undefined && script === hostEntry && !isMercuryEntry(script)) {
    logForDebugging(`[${label}] spawnOwnedDaemon: ${script} is the running script and not a Mercury entry; the daemon is not spawned from it (the script would only relaunch itself)`)
    return { ok: false, refusal: 'not-mercury-entry', detail: `${script} is not a Mercury entry script`, logPath }
  }
  const now = Date.now()
  const history = spawnHistory.get(label)
  const verdict = decideOwnedSpawn(history, now)
  if (verdict === 'capped' || (verdict === 'cooldown' && opts?.allowRetry !== true)) {
    const detail =
      verdict === 'capped'
        ? `the daemon kept exiting at boot (${OWNED_SPAWN_SESSION_CAP} tries reached; read ${logPath})`
        : `daemon start cooling down (${Math.round((now - (history?.lastAt ?? 0)) / 1000)}s since the last start)`
    logForDebugging(`[${label}] spawnOwnedDaemon: ${detail}`)
    return { ok: false, refusal: verdict, detail, logPath }
  }
  spawnHistory.set(label, { lastAt: now, count: (history?.count ?? 0) + 1 })
  try {
    const env: NodeJS.ProcessEnv = { ...hostEnv(), ...flagPair(OWNER_PID_ENV, String(process.pid)) }
    const pinnedHome = flagEnv('MERCURY_CONFIG_DIR')
    const homeStamped = !pinnedHome || canonicalHomeSpelling(pinnedHome) !== getMercuryHome()
    stampFlagOnEnv(env, 'MERCURY_CONFIG_DIR', getMercuryHome())
    const storedTokenAtSpawn = hasStoredOAuthToken()
    if (storedTokenAtSpawn) {
      for (const k of STORED_TOKEN_SCRUB_VARS) {
        delete env[k]
      }
    }
    envKeptAuthAtSpawn =
      !storedTokenAtSpawn && STORED_TOKEN_SCRUB_VARS.some(k => (env[k] ?? '').trim() !== '')
    for (const [k, v] of Object.entries(opts?.extraEnv ?? {})) {
      if (v === undefined) delete env[k]
      else env[k] = v
    }
    let outFd: number | 'ignore' = 'ignore'
    let logOffset = 0
    try {
      const logDir = daemonDir()
      mkdirSync(logDir, { recursive: true })
      try {
        if (statSync(logPath).size > 5 * 1024 * 1024) {
          renameWithWin32RetrySync(logPath, `${logPath}.1`)
        }
      } catch (error) {
        passedOver(error)
      }
      try {
        logOffset = statSync(logPath).size
      } catch (error) {
        passedOver(error)
        logOffset = 0
      }
      outFd = openSync(logPath, 'a')
    } catch {
      outFd = 'ignore'
    }
    const ownerPipe = process.platform !== 'win32' && opts?.ownerPipe !== false
    stampAgyGeneration(env)
    stampAgyLaunchRoots(env)
    if (ownerPipe) Object.assign(env, flagPair(OWNER_FD_ENV, String(OWNER_PIPE_STDIO_INDEX)))
    if (homeStamped) stampSpawnReceipt(env, ['MERCURY_CONFIG_DIR'])
    stampSpawnReceipt(env, [...flagSpellings(OWNER_PID_ENV), ...flagSpellings(OWNER_FD_ENV), ...Object.keys(opts?.extraEnv ?? {})])
    const child = spawn(node, [script, 'daemon', 'run', projectDir], {
      cwd: projectDir,
      detached: true,
      windowsHide: true,
      stdio: ownerPipe ? ['ignore', outFd, outFd, 'pipe'] : ['ignore', outFd, outFd],
      env,
    })
    let exitState: DaemonSpawnExit | null = null
    let resolveExited: (exit: DaemonSpawnExit) => void = () => {}
    const exited = new Promise<DaemonSpawnExit>(resolve => {
      resolveExited = resolve
    })
    const settleExit = (next: DaemonSpawnExit): void => {
      if (exitState !== null) return
      exitState = next
      resolveExited(next)
    }
    child.once('exit', (code, signal) => settleExit({ code, signal }))
    child.once('error', e => {
      logForDebugging(`[${label}] spawnOwnedDaemon: child error: ${e}`)
      settleExit({ code: null, signal: null, error: errorMessage(e) })
    })
    const pipeEnd = ownerPipe ? (child.stdio[OWNER_PIPE_STDIO_INDEX] as Socket | null | undefined) : undefined
    if (pipeEnd) {
      pipeEnd.on('error', () => {
      })
      pipeEnd.unref()
      ownerPipeEnds.add(pipeEnd)
      pipeEnd.once('close', () => ownerPipeEnds.delete(pipeEnd))
    }
    if (typeof outFd === 'number') {
      try {
        closeSync(outFd)
      } catch (error) {
        passedOver(error)
      }
    }
    child.unref()
    const pid = child.pid
    if (pid === undefined) {
      return { ok: false, refusal: 'spawn-error', detail: `could not start the daemon process (${node})`, logPath }
    }
    livingSpawned.add(pid)
    child.once('exit', () => livingSpawned.delete(pid))
    logForDebugging(`[${label}] spawnOwnedDaemon: spawned detached daemon (pid ${pid}) for ${projectDir}`)
    ownedSpawnLabelThisProcess = label
    if (!opts?.persist && shouldReapAutoStartedDaemon(flagEnv('MERCURY_DAEMON_PERSIST'))) {
      reapDaemonOnSessionExit(pid)
    }
    return {
      ok: true,
      handle: {
        pid,
        logPath,
        logOffset,
        exited,
        exitNow: () => exitState,
        terminate: (signal: NodeJS.Signals = 'SIGTERM') => {
          if (exitState !== null) return
          try {
            child.kill(signal)
          } catch (error) {
            passedOver(error)
          }
        },
      },
    }
  } catch (e) {
    logForDebugging(`[${label}] spawnOwnedDaemon: spawn failed: ${e}`)
    return { ok: false, refusal: 'spawn-error', detail: `could not start the daemon process (${errorMessage(e)})`, logPath }
  }
}

export function spawnOwnedDaemon(
  projectDir: string,
  opts?: SpawnOwnedDaemonOptions,
): number | undefined {
  const res = spawnOwnedDaemonHandle(projectDir, opts)
  return res.ok ? res.handle.pid : undefined
}
