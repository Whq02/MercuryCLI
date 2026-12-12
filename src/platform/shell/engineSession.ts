import { formatTimeLimit } from '../text/format.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { flagEnv } from '../substrate/flagRegistry.js'
import { spawnOwnedShell } from './parentGuard.js'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getOriginalCwd } from '../../boot/process-state/processState.js'
import { createAndSaveSnapshot, loginExports } from './bash/shellSnapshot.js'
import { quote } from './bash/shellQuote.js'
import { quoteShellCommand } from './bash/shellQuoting.js'
import { getGlobPreambleCommand } from './globPreamble.js'
import type { ShellProvider } from './shellProvider.js'
import { getCwd } from '../files/cwd.js'
import { logForDebugging } from '../logs/debugLog.js'
import { errorMessage } from '../errors/errors.js'
import { endProcessTree } from '../processes/processGroup.js'
import { getPlatform } from '../environment/platform.js'
import { rememberedPlatform } from '../host-os/host.js'
import { nativeCwdFromRecordedShell } from '../host-os/paths.js'
import { childGetsOwnProcessGroup } from '../host-os/processes.js'
import { systemBashLabel } from '../host-os/words.js'
import { getSessionEnvironmentScript } from '../environment/sessionEnvironment.js'
import { getSessionEnvVars } from '../environment/sessionEnvVars.js'
import { toolShellEnv, subprocessEnv, withLoginExports } from '../processes/subprocessEnv.js'
import { scrubSessionEnvStamps } from '../substrate/envStamps.js'
import { TaskOutput } from '../../engine/task-framework/taskOutput.js'
import { evictTaskOutput } from '../../engine/task-framework/diskOutput.js'
import { generateTaskId } from '../../engine/tasks/taskBase.js'
import { getFsImplementation } from '../files/fsOperations.js'
import { resolveBrushPackDir, type BrushPackResolution } from './brushPack.js'
import { shellEngineArmWords, shellEngineRequest, type ShellEngineArm } from './shellEngineArm.js'
import { windowsBashAbsent, withGitPrograms, withoutWhatTheEngineRefuses } from './windowsShellRoad.js'
import { registerCleanup } from '../processes/cleanupRegistry.js'
import type { ExecResult, ShellCommand } from './shellProcess.js'
import { passedOver, passedOverAs } from '../errors/passedOver.js'
import { startImmediate, startTimeout, stopTimeout } from '../async/timers.js'
import { withDeadline } from '../async/deadline.js'

const SOH = String.fromCharCode(1)
const STX = String.fromCharCode(2)
const ETX = String.fromCharCode(3)
const ENGINE_FLAGS = ['--norc', '--noprofile', '--no-config', '--disable-color'] as const
const CLEAR_OLD_FOLDER = 'unset OLDPWD CDPATH 2>/dev/null || :; dirs -c 2>/dev/null || :'

const PARSE_GUARD_TIMEOUT_MS = 5_000

export const ENGINE_SESSION_CEILING_DEFAULT = 8

function pinnedEngineSessionCeiling(): number | null {
  const text = flagEnv('MERCURY_SHELL_ENGINE_SESSIONS')
  if (text === undefined || !/^\d+$/.test(text.trim())) return null
  const value = Number(text.trim())
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

export function resolveEngineSessionCeiling(setting?: number): number {
  const pinned = pinnedEngineSessionCeiling()
  if (pinned !== null) return pinned
  if (setting !== undefined && Number.isSafeInteger(setting) && setting >= 1) return setting
  return ENGINE_SESSION_CEILING_DEFAULT
}

export function engineSessionCeilingPinned(): boolean {
  return pinnedEngineSessionCeiling() !== null
}

export type ShellEngineResolution =
  | { engine: 'brush'; binaryPath: string; version: string; platform: string; source: 'vendored' | 'workspace'; arm: ShellEngineArm }
  | { engine: 'system'; requested: 'system' | 'brush'; arm: ShellEngineArm | 'default'; reason: string }

function servingShellWords(): string {
  const record = (require('./shellRecord.js') as typeof import('./shellRecord.js')).settledSystemShell()
  if (record === null) return 'a bash'
  if (record.origin === 'shipped') return 'the shipped bash'
  if (record.origin === 'engine') return 'the bundled engine'
  return systemBashLabel()
}

export function resolveShellEngine(setting?: 'system' | 'brush'): ShellEngineResolution {
  const request = shellEngineRequest(flagEnv('MERCURY_SHELL_ENGINE'), setting, windowsBashAbsent())
  if (request.requested !== 'brush') {
    return { engine: 'system', requested: 'system', arm: request.arm, reason: `${servingShellWords()} is selected (${shellEngineArmWords(request.arm)})` }
  }
  const pack = resolvedPack()
  if (pack.state !== 'ok') {
    return {
      engine: 'system',
      requested: 'brush',
      arm: request.arm,
      reason:
        request.arm === 'no-bash'
          ? `the bundled shell engine is unavailable — ${pack.note}`
          : `the shell engine is unavailable, so ${servingShellWords()} serves instead — ${pack.note}`,
    }
  }
  return {
    engine: 'brush',
    binaryPath: pack.binaryPath,
    version: pack.manifest.version,
    platform: pack.manifest.platform,
    source: pack.source,
    arm: request.arm,
  }
}

export function recordedCwdToNative(reported: string, platform: string = getPlatform()): string | null {
  const native = nativeCwdFromRecordedShell(reported, false, platform)
  if (native.refused !== undefined) {
    logForDebugging(`engine cwd record refused — the session directory stays put: ${native.refused}`)
    return null
  }
  return native.path
}

let packResolution: BrushPackResolution | null = null
function resolvedPack(): BrushPackResolution {
  packResolution ??= resolveBrushPackDir()
  return packResolution
}

export function resetShellEngineResolution(): void {
  packResolution = null
}

export function perCommandEngineBinary(setting?: 'system' | 'brush'): string | null {
  if (!windowsBashAbsent()) return null
  const resolution = resolveShellEngine(setting)
  return resolution.engine === 'brush' ? resolution.binaryPath : null
}

export function createEngineCommandProvider(binaryPath: string): ShellProvider {
  return {
    type: 'bash',
    shellPath: binaryPath,
    origin: 'engine',
    detached: childGetsOwnProcessGroup(rememberedPlatform()),
    async buildExecCommand(command, options) {
      const record = join(tmpdir(), `mercury-cwd-${options.id}`)
      const target = quote([record])
      const seeds: string[] = []
      const snapshot = await getSnapshot(binaryPath)
      if (snapshot) seeds.push(`source ${quote([snapshot])}`)
      const sessionScript = await getSessionEnvironmentScript()
      if (sessionScript) seeds.push(sessionScript)
      const preamble = getGlobPreambleCommand('engine')
      if (preamble) seeds.push(preamble)
      const lines = seeds.length === 0 ? [CLEAR_OLD_FOLDER] : [`{\n${seeds.join('\n')}\n} >| ${target} 2>&1 || :`, `: >| ${target}`, CLEAR_OLD_FOLDER]
      lines.push(`eval ${quoteShellCommand(command, false)} && { __mercury_cwd=$(pwd -P 2>&1) && printf '%s' "$__mercury_cwd" >| ${target} || :; }`)
      return { commandString: lines.join('\n'), cwdFilePath: record }
    },
    getSpawnArgs: commandString => [...ENGINE_FLAGS, '-c', commandString],
    getEnvironmentOverrides: async () => envOverrides(),
  }
}


type LiveSession = {
  child: ChildProcess
  nonce: string
  binaryPath: string
  buffer: Buffer
  reader: (() => void) | null
  onExit: ((code: number | null) => void) | null
  exited: boolean
  stderrBuf: Buffer
  scrubbedSessionEnv: readonly string[]
}

type OwnerSession = {
  owner: string
  live: LiveSession | null
  queue: Promise<unknown>
  pendingResetNote: string | null
  reserved: boolean
}
const MAIN_OWNER = 'main conversation'
const sessions = new Map<string, OwnerSession>()
function sessionFor(owner: string): OwnerSession {
  let owned = sessions.get(owner)
  if (owned === undefined) {
    owned = { owner, live: null, queue: Promise.resolve(), pendingResetNote: null, reserved: false }
    sessions.set(owner, owned)
  }
  return owned
}

function liveCrewmateSessions(): number {
  let count = 0
  for (const owned of sessions.values()) {
    if (owned.owner === MAIN_OWNER) continue
    if (owned.reserved || (owned.live !== null && !owned.live.exited)) count++
  }
  return count
}

const waitingOwners = new Set<string>()
let releaseWakes: Array<() => void> = []
function nextRelease(): Promise<void> {
  return new Promise(resolve => releaseWakes.push(resolve))
}
function announceRelease(): void {
  const wakes = releaseWakes
  releaseWakes = []
  for (const wake of wakes) wake()
}

const CEILING_WORDS = 'the shell.sessions setting, or the MERCURY_SHELL_ENGINE_SESSIONS pin'

async function admitCrewmateSession(
  owned: OwnerSession,
  ceiling: number,
  taskOutput: TaskOutput,
  options: EngineExecOptions,
): Promise<'admitted' | 'aborted' | { refused: string }> {
  const share = ceiling - 1
  if (share <= 0) {
    return {
      refused: `no shell engine session is free for a crewmate: the ceiling is ${ceiling} (${CEILING_WORDS}), the main conversation's own session; raise the ceiling, or run this call with run_in_background (its own ${windowsBashAbsent() ? 'engine process' : 'system shell'})`,
    }
  }
  if (liveCrewmateSessions() < share) {
    owned.reserved = true
    return 'admitted'
  }
  const rowNote = (): string =>
    `waiting for a free shell engine session: ${liveCrewmateSessions()} of ${share} crewmate sessions are in use (the ceiling is ${ceiling}; a session frees when a crewmate ends)`
  waitingOwners.add(owned.owner)
  taskOutput.setLiveNotice(rowNote())
  taskOutput.emitLiveView()
  const deadline = Date.now() + options.timeout
  try {
    for (;;) {
      if (options.signal.aborted) return 'aborted'
      const left = deadline - Date.now()
      const woke = left <= 0
        ? 'timed out'
        : await withDeadline(nextRelease().then(() => 'released' as const), left, () => 'timed out' as const, { signal: options.signal, onAbort: () => 'aborted' as const })
      if (woke === 'aborted') return 'aborted'
      if (woke === 'timed out') {
        return {
          refused: `no shell engine session was free within ${formatTimeLimit(options.timeout)}: ${liveCrewmateSessions()} of ${share} crewmate sessions stayed in use (the ceiling is ${ceiling}, ${CEILING_WORDS}); the command did not run`,
        }
      }
      if (liveCrewmateSessions() < share) {
        owned.reserved = true
        return 'admitted'
      }
      taskOutput.setLiveNotice(rowNote())
      taskOutput.emitLiveView()
    }
  } finally {
    waitingOwners.delete(owned.owner)
    taskOutput.setLiveNotice(null)
  }
}
let snapshotPromise: Promise<string | undefined> | null = null

export function loopScript(): string {
  return [
    'IFS= read -r __brush_nonce',
    '__brush_run() { eval "$__brush_cmd"; }',
    'while IFS= read -r __brush_esc; do',
    '  __brush_probe=$(pwd -P 2>&1) || cd / 2>&1 || :',
    '  __brush_cmd=$(printf %b "$__brush_esc")',
    '  __brush_st=0',
    "  __brush_run <<'__BRUSH_STDIN__' 2>&1 || __brush_st=$?",
    '__BRUSH_STDIN__',
    "  __brush_cwd=$(pwd -P 2>&1) || __brush_cwd=''",
    `  printf '${SOH}%s %d${STX}%s${ETX}' "$__brush_nonce" "$__brush_st" "$__brush_cwd"`,
    'done',
  ].join('\n')
}

function encodeFrame(payload: string): string {
  let out = ''
  for (const byte of Buffer.from(payload, 'utf8')) {
    if (byte === 0x5c) out += '\\\\'
    else if (byte >= 0x20 && byte <= 0x7e) out += String.fromCharCode(byte)
    else out += `\\x${byte.toString(16).padStart(2, '0')}`
  }
  return out + '\n'
}

function nextEvent(live: LiveSession): Promise<void> {
  return new Promise(resolve => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      if (live.reader === onData) live.reader = null
      if (live.onExit === onExit) live.onExit = null
      resolve()
    }
    const onData = (): void => finish()
    const onExit = (): void => finish()
    live.reader = onData
    live.onExit = onExit
  })
}

async function spawnSession(binaryPath: string): Promise<LiveSession> {
  registerEngineCleanup()
  const nonce = randomBytes(16).toString('hex')
  const script = loopScript()

  const snapshot = await getSnapshot(binaryPath)
  const base = scrubSessionEnvStamps(subprocessEnv())
  const live: LiveSession = {
    child: await spawnOwnedShell(binaryPath, [...ENGINE_FLAGS, '-c', script], {
      cwd: cwdThatResolves(),
      env: withoutWhatTheEngineRefuses(withGitPrograms(withLoginExports(toolShellEnv(base.env, { SHELL: binaryPath, ...envOverrides() }), loginExports(binaryPath), base.scrubbed))),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: childGetsOwnProcessGroup(rememberedPlatform()),
      windowsHide: true,
    }),
    nonce,
    binaryPath,
    buffer: Buffer.alloc(0),
    reader: null,
    onExit: null,
    exited: false,
    stderrBuf: Buffer.alloc(0),
    scrubbedSessionEnv: base.scrubbed,
  }

  live.child.stdout?.on('data', (chunk: Buffer) => {
    live.buffer = live.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([live.buffer, chunk])
    live.reader?.()
  })
  live.child.stderr?.on('data', (chunk: Buffer) => {
    live.stderrBuf = live.stderrBuf.length === 0 ? Buffer.from(chunk) : Buffer.concat([live.stderrBuf, chunk])
    live.reader?.()
  })
  live.child.stdin?.on('error', error => {
    logForDebugging(`engine stdin closed: ${errorMessage(error)}`)
  })
  live.child.once('exit', code => {
    live.exited = true
    live.onExit?.(code)
    announceRelease()
  })
  live.child.once('error', () => {
    live.exited = true
    live.onExit?.(1)
    announceRelease()
  })

  live.child.stdin?.write(nonce + '\n')
  const seeds: string[] = []
  if (snapshot) seeds.push(`source ${quote([snapshot])} 2>&1 || :`)
  const sessionScript = await getSessionEnvironmentScript()
  if (sessionScript) seeds.push(sessionScript)
  const preamble = getGlobPreambleCommand('engine')
  if (preamble) seeds.push(preamble)
  if (seeds.length > 0) {
    live.stderrBuf = Buffer.alloc(0)
    live.child.stdin?.write(encodeFrame(seeds.join('\n')))
    await drainOneFrame(live)
  }
  if (live.exited) throw new Error('the shell engine ended during its start')

  return live
}

function envOverrides(): Record<string, string> {
  const overrides: Record<string, string> = {}
  for (const [key, value] of getSessionEnvVars()) overrides[key] = value
  return overrides
}

function getSnapshot(binaryPath: string): Promise<string | undefined> {
  if (snapshotPromise === null) {
    snapshotPromise = createAndSaveSnapshot({ path: binaryPath, origin: 'engine' })
      .then(snapshot => readBack(binaryPath, snapshot))
      .catch(passedOverAs(undefined))
  }
  return snapshotPromise
}

async function readBack(binaryPath: string, snapshot: string | undefined): Promise<string | undefined> {
  if (snapshot === undefined) return undefined
  const read = await parseCheck(binaryPath, `source ${quote([snapshot])} || :`, [])
  if (read.ok) return snapshot
  logForDebugging(`the engine could not read its login snapshot back and starts without it: ${read.message}`)
  return undefined
}

function cwdThatResolves(preferred?: string): string {
  const fs = getFsImplementation()
  const cwd = preferred ?? getCwd()
  try {
    fs.realpathSync(cwd)
    return cwd
  } catch {
    return getOriginalCwd()
  }
}

async function drainOneFrame(live: LiveSession): Promise<void> {
  const marker = Buffer.from(SOH + live.nonce + ' ', 'utf8')
  const etx = ETX.charCodeAt(0)
  for (;;) {
    const start = live.buffer.indexOf(marker)
    if (start !== -1) {
      const end = live.buffer.indexOf(etx, start + marker.length)
      if (end !== -1) {
        live.buffer = live.buffer.subarray(end + 1)
        return
      }
    }
    if (live.exited) return
    await nextEvent(live)
  }
}


type EngineExecOptions = {
  timeout: number
  signal: AbortSignal
  onCwd?: (cwd: string) => void
  cwd?: string
  requireCwd?: boolean
  onProgress?: (recentLines: string, allLines: string, lineCount: number, byteCount: number, isIncomplete: boolean) => void
  owner?: string
  sessionCeiling?: number
}

export function runEngineCommand(binaryPath: string, command: string, options: EngineExecOptions): ShellCommand {
  const owned = sessionFor(options.owner ?? MAIN_OWNER)
  const taskId = generateTaskId('local_bash')
  const taskOutput = new TaskOutput(taskId, options.onProgress ?? null, false)
  taskOutput.mirrorToDisk()

  let resolveResult!: (result: ExecResult) => void
  const result = new Promise<ExecResult>(resolve => {
    resolveResult = resolve
  })
  let status: ShellCommand['status'] = 'running'
  let settled = false
  let scrubbedSessionEnv: readonly string[] = []
  let releaseInFlight: (() => void) | null = null

  const settle = (execResult: ExecResult): void => {
    if (settled) return
    settled = true
    void evictTaskOutput(taskId)
    if (status === 'running') status = 'completed'
    resolveResult(execResult)
  }

  owned.queue = owned.queue.then(() => execute()).catch(error => {
    logForDebugging(`engine command failed unexpectedly: ${errorMessage(error)}`)
    settle({ stdout: '', stderr: `shell engine error: ${errorMessage(error)}`, code: 1, interrupted: false })
  })

  async function execute(): Promise<void> {
    if (options.signal.aborted) {
      settle({ stdout: '', stderr: 'Command was aborted before execution', code: 145, interrupted: true })
      return
    }
    if (settled) return
    if (owned.live !== null && owned.live.exited) {
      owned.live = null
      owned.pendingResetNote ??=
        'the shell engine session ended between commands and was restarted; variables, functions and shell options set earlier in this session were lost (the working directory is preserved).'
    }
    const inheritedNote = owned.pendingResetNote
    owned.pendingResetNote = null
    const withInherited = (stderr: string, interrupted: boolean): string =>
      inheritedNote !== null && !interrupted ? (stderr ? `${inheritedNote} ${stderr}` : inheritedNote) : stderr

    const parse = await parseCheck(binaryPath, command)
    if (!parse.ok) {
      settle({ stdout: '', stderr: withInherited(parse.message, false), code: 2, interrupted: false })
      return
    }

    if (owned.owner !== MAIN_OWNER && (owned.live === null || owned.live.exited)) {
      const ceiling = options.sessionCeiling ?? resolveEngineSessionCeiling()
      const admission = await admitCrewmateSession(owned, ceiling, taskOutput, options)
      if (admission === 'aborted') {
        settle({ stdout: '', stderr: 'Command was aborted before execution', code: 145, interrupted: true })
        return
      }
      if (admission !== 'admitted') {
        settle({ stdout: '', stderr: withInherited(admission.refused, false), code: 1, interrupted: false, preSpawnError: admission.refused })
        return
      }
    }

    let live: LiveSession
    try {
      live = await ensureSession(owned, binaryPath)
    } catch (error) {
      settle({ stdout: '', stderr: withInherited(`shell engine failed to start: ${errorMessage(error)}`, false), code: 1, interrupted: false, preSpawnError: errorMessage(error) })
      return
    }
    if (settled) return
    if (options.signal.aborted) {
      settle({ stdout: '', stderr: 'Command was aborted before execution', code: 145, interrupted: true })
      return
    }
    scrubbedSessionEnv = live.scrubbedSessionEnv

    const payload = options.requireCwd && options.cwd !== undefined
      ? `cd -- ${quote([options.cwd])} && {\n${CLEAR_OLD_FOLDER}\n${command}\n}`
      : `cd -- ${quote([cwdThatResolves(options.cwd)])} || :\n${CLEAR_OLD_FOLDER}\n${command}`

    const marker = Buffer.from(SOH + live.nonce + ' ', 'utf8')
    const etx = ETX.charCodeAt(0)
    let flushed = 0

    const flushUpTo = (limit: number): void => {
      if (limit <= flushed) return
      const slice = live.buffer.subarray(flushed, limit)
      if (slice.length > 0) taskOutput.writeStdout(slice.toString('utf8'))
      flushed = limit
    }

    const frameFromBuffer = (): { code: number; cwd: string } | null => {
      const start = live.buffer.indexOf(marker)
      if (start === -1) {
        const lastSoh = live.buffer.lastIndexOf(SOH.charCodeAt(0))
        const tail = lastSoh === -1 ? null : live.buffer.subarray(lastSoh)
        const couldBeMarker = tail !== null && tail.length < marker.length && marker.subarray(0, tail.length).equals(tail)
        flushUpTo(couldBeMarker ? lastSoh : live.buffer.length)
        return null
      }
      const end = live.buffer.indexOf(etx, start + marker.length)
      if (end === -1) {
        flushUpTo(start)
        return null
      }
      flushUpTo(start)
      const frame = live.buffer.subarray(start + marker.length, end).toString('utf8')
      const sep = frame.indexOf(STX)
      const parsedCode = sep === -1 ? 1 : parseInt(frame.slice(0, sep), 10)
      const cwd = sep === -1 ? getCwd() : frame.slice(sep + 1)
      live.buffer = live.buffer.subarray(end + 1)
      flushed = 0
      return { code: Number.isNaN(parsedCode) ? 1 : parsedCode, cwd }
    }

    await new Promise<void>(resolveExecute => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined

      let finished = false
      const done = async (partial: { stderr: string; code: number; interrupted: boolean }): Promise<void> => {
        if (finished) return
        finished = true
        if (timer !== undefined) stopTimeout(timer)
        if (onAbort) options.signal.removeEventListener('abort', onAbort)
        live.reader = null
        live.onExit = null
        await new Promise<void>(r => startImmediate(r))
        if (settled) {
          releaseInFlight = null
          resolveExecute()
          return
        }
        const externalStderr = live.stderrBuf.toString('utf8')
        live.stderrBuf = Buffer.alloc(0)
        if (externalStderr.length > 0) taskOutput.writeStdout(externalStderr)
        await evictTaskOutput(taskId)
        const stdout = await taskOutput.getStdout()
        if (!taskOutput.isOverflowed) await taskOutput.deleteOutputFile()
        settle({ stdout, stderr: withInherited(partial.stderr, partial.interrupted), code: partial.code, interrupted: partial.interrupted })
        releaseInFlight = null
        resolveExecute()
      }

      const tryComplete = (): void => {
        const frame = frameFromBuffer()
        if (live.stderrBuf.length > 0) {
          taskOutput.writeStdout(live.stderrBuf.toString('utf8'))
          live.stderrBuf = Buffer.alloc(0)
        }
        if (frame === null) return
        if (frame.cwd !== '') {
          const native = recordedCwdToNative(frame.cwd)
          if (native !== null) options.onCwd?.(native)
        }
        void done({ stderr: '', code: frame.code, interrupted: false })
      }

      live.reader = () => tryComplete()
      live.onExit = code => {
        flushUpTo(live.buffer.length)
        owned.live = null
        owned.pendingResetNote =
          'the shell session was reset after that command ended it; variables, functions and shell options set earlier in this session were lost (the working directory is preserved).'
        void done({ stderr: '', code: code ?? 1, interrupted: false })
      }

      timer = startTimeout(() => {
        status = 'killed'
        flushUpTo(live.buffer.length)
        void killSession(live)
        owned.live = null
        owned.pendingResetNote =
          'the shell engine session was reset after the command hit its timeout; earlier variables, functions and options were lost (the working directory is preserved).'
        void done({ stderr: `Command timed out after ${formatTimeLimit(options.timeout)}.`, code: 143, interrupted: false })
      }, options.timeout)

      onAbort = () => {
        status = 'killed'
        flushUpTo(live.buffer.length)
        void killSession(live)
        owned.live = null
        owned.pendingResetNote =
          'the shell engine session was reset after the command was interrupted; earlier variables, functions and options were lost (the working directory is preserved).'
        void done({ stderr: '', code: 137, interrupted: true })
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
      releaseInFlight = () => {
        if (finished) return
        finished = true
        releaseInFlight = null
        if (timer !== undefined) stopTimeout(timer)
        if (onAbort) options.signal.removeEventListener('abort', onAbort)
        resolveExecute()
      }

      live.stderrBuf = Buffer.alloc(0)
      try {
        live.child.stdin?.write(encodeFrame(payload))
      } catch (error) {
        void done({ stderr: `shell engine write failed: ${errorMessage(error)}`, code: 1, interrupted: false })
        return
      }
      tryComplete()
    })
  }

  const kill = (): void => {
    if (settled) return
    status = 'killed'
    if (owned.live) {
      void killSession(owned.live)
      owned.live = null
      owned.pendingResetNote =
        'the shell engine session was reset after the command was stopped; earlier variables, functions and options were lost (the working directory is preserved).'
    }
    taskOutput.clear()
    void evictTaskOutput(taskId).then(() => taskOutput.deleteOutputFile())
    settle({ stdout: '', stderr: '', code: 137, interrupted: true })
    releaseInFlight?.()
  }

  return {
    background: () => false,
    result,
    kill,
    get status() {
      return status
    },
    get scrubbedSessionEnv() {
      return scrubbedSessionEnv
    },
    cleanup: () => {
      taskOutput.clear()
    },
    taskOutput,
  }
}

async function ensureSession(owned: OwnerSession, binaryPath: string): Promise<LiveSession> {
  if (owned.live !== null && !owned.live.exited) {
    owned.reserved = false
    return owned.live
  }
  try {
    owned.live = await spawnSession(binaryPath)
  } catch (error) {
    owned.reserved = false
    announceRelease()
    throw error
  }
  owned.reserved = false
  return owned.live
}

async function killSession(live: LiveSession): Promise<void> {
  live.reader = null
  live.onExit = null
  if (live.child.pid) {
    try {
      await endProcessTree(live.child, 'SIGKILL')
    } catch (error) {
      passedOver(error)
    }
  }
  try {
    live.child.stdin?.end()
  } catch (error) {
    passedOver(error)
  }
}

function parseCheck(binaryPath: string, command: string, flags: readonly string[] = ['-n']): Promise<{ ok: boolean; message: string }> {
  return new Promise(resolve => {
    let settledGuard = false
    const finish = (ok: boolean, message: string): void => {
      if (settledGuard) return
      settledGuard = true
      resolve({ ok, message })
    }
    let child: ChildProcess
    try {
      child = spawn(binaryPath, [...ENGINE_FLAGS, ...flags, '-c', command], {
        env: withoutWhatTheEngineRefuses(subprocessEnv()),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      finish(true, errorMessage(error))
      return
    }
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 8192) stderr += chunk.toString('utf8')
    })
    const timer = startTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch (error) {
        passedOver(error)
      }
      finish(true, '')
    }, PARSE_GUARD_TIMEOUT_MS)
    timer.unref?.()
    child.once('exit', code => {
      stopTimeout(timer)
      if (code === 0) finish(true, '')
      else finish(false, stderr.trim() || `shell parse error (exit ${String(code)})`)
    })
    child.once('error', error => {
      stopTimeout(timer)
      finish(true, errorMessage(error))
    })
  })
}

export async function endEngineSessionFor(owner: string): Promise<void> {
  const owned = sessions.get(owner)
  if (owned === undefined) return
  sessions.delete(owner)
  const live = owned.live
  owned.live = null
  owned.pendingResetNote = null
  owned.reserved = false
  announceRelease()
  if (live !== null && !live.exited) await killSession(live)
}

export async function endEngineSession(): Promise<void> {
  await Promise.all([...sessions.keys()].map(owner => endEngineSessionFor(owner)))
}

let cleanupRegistered = false
function registerEngineCleanup(): void {
  if (cleanupRegistered) return
  cleanupRegistered = true
  registerCleanup(endEngineSession)
}

export function engineChildForTest(owner: string = MAIN_OWNER): ChildProcess | null {
  return sessions.get(owner)?.live?.child ?? null
}

export function engineWaitingOwnersForTest(): string[] {
  return [...waitingOwners]
}

export function resetEngineSessionForTest(): void {
  for (const owned of sessions.values()) {
    if (owned.live) void killSession(owned.live)
  }
  sessions.clear()
  announceRelease()
  snapshotPromise = null
  packResolution = null
}
