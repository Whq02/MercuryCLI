import { stampAgyGeneration } from '../../platform/environment/agyRunGeneration.js'
import { stampAgyLaunchRoots } from '../../platform/environment/agyLaunchRoots.js'

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { killProcessGroup } from '../../platform/processes/processGroup.js'
import { getProjectDir } from '../../sessions/transcripts/sessionStoragePortable.js'
import {
  assertSpawnCwd,
  recordSpawn,
  recordSpawnExit,
  spawnedByStamp,
  SPAWNED_BY_ENV,
} from '../roster/spawnLedger.js'
import { WORKER_PARENT_PID_ENV } from '../concourse-workers/workerParentWatch.js'
import { selfScriptPath } from '../control/daemonBuild.js'
import type { Capabilities } from '../runner-wire/methods.js'
import { flagEnv, flagPair, flagSpellings, stampFlagOnEnv } from '../../platform/substrate/flagRegistry.js'
import { stampSpawnReceipt } from '../../platform/substrate/envStamps.js'
import { LIVE_ROLE_ENV_VARS, RETIRED_SEAT_ENV_VARS } from '../concourse-workers/workerRole.js'
import { hostEnv } from '../../platform/environment/hostEnv.js'
import { startTimeout, stopTimeout } from '../../platform/async/timers.js'
import { isOneOf } from '../../platform/primitives/isOneOf.js'

export { ALL_ROLE_ENV_VARS } from '../concourse-workers/workerRole.js'
function sweptRoleSpellings(): string[] {
  return [...LIVE_ROLE_ENV_VARS.flatMap(flagSpellings), ...RETIRED_SEAT_ENV_VARS]
}

export function scrubDaemonRoleEnv(env: NodeJS.ProcessEnv = hostEnv()): string[] {
  const removed: string[] = []
  for (const v of sweptRoleSpellings()) {
    if (env[v] !== undefined) {
      delete env[v]
      removed.push(v)
    }
  }
  return removed
}

export const RUN_TIMEOUT_MS = 30 * 60 * 1000

export function getRunTimeoutMs(): number {
  const raw = flagEnv('MERCURY_DAEMON_RUN_TIMEOUT_MS')
  const parsed = raw ? parseInt(raw, 10) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : RUN_TIMEOUT_MS
}

export const RUN_KILL_GRACE_MS = 5_000

export function getRunKillGraceMs(): number {
  const raw = flagEnv('MERCURY_DAEMON_KILL_GRACE_MS')
  const parsed = raw ? parseInt(raw, 10) : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : RUN_KILL_GRACE_MS
}

export const RUN_MAXBUF_BYTES = 1024 * 1024

export function getRunMaxBufBytes(): number {
  const raw = flagEnv('MERCURY_DAEMON_RUN_MAXBUF')
  const parsed = raw ? parseInt(raw, 10) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : RUN_MAXBUF_BYTES
}


export const HEADLESS_PERMISSION_MODE_DEFAULT = 'default'

export const HEADLESS_PERMISSION_MODES = [
  'default',
  'implement',
  'flow',
  'dontAsk',
  'sovereign',
] as const
export type HeadlessPermissionMode = (typeof HEADLESS_PERMISSION_MODES)[number]

export type SeatPermissionMode = HeadlessPermissionMode | 'apollo'

export function getHeadlessPermissionMode(
  specDefault?: SeatPermissionMode,
): SeatPermissionMode {
  const fallback = specDefault ?? HEADLESS_PERMISSION_MODE_DEFAULT
  const raw = (flagEnv('MERCURY_DAEMON_PERMISSION_MODE') ?? '').trim()
  if (!raw) return fallback
  if (isOneOf(HEADLESS_PERMISSION_MODES, raw)) {
    return raw
  }
  logForDebugging(
    `[daemon] MERCURY_DAEMON_PERMISSION_MODE=${raw} is not one of ${HEADLESS_PERMISSION_MODES.join('|')} — using ${fallback}`,
  )
  return fallback
}

export function headlessPermissionArgv(
  mode: SeatPermissionMode = getHeadlessPermissionMode(),
  allowBypass = false,
  typed = false,
): string[] {
  if (mode === 'sovereign') return ['--sovereign']
  const words = mode === 'default' && !typed ? [] : ['--mode', mode]
  return allowBypass ? [...words, '--allow-sovereign'] : words
}

export function headlessPermissionModeTyped(spec: Pick<RunnerChildSpec, 'permissionMode' | 'permissionModeTyped'>): boolean {
  return spec.permissionModeTyped === true && getHeadlessPermissionMode(spec.permissionMode) === spec.permissionMode
}

export function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  killProcessGroup(child, signal)
}

function cloneEnvWithoutRoles(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...hostEnv() }
  for (const v of sweptRoleSpellings()) {
    delete env[v]
  }
  return env
}

export interface HeadlessResult {
  stdout: string
  code: number | null
  pid?: number
  timedOut?: boolean
}

export interface HeadlessSpec {
  id: string
  prompt: string
  permissionMode?: HeadlessPermissionMode
  allowedTools?: readonly string[]
  resumeSessionId?: string
}

export function buildHeadlessPrompt(task: {
  prompt: string
  workflow?: string
}): string {
  const wf = (task.workflow ?? '').trim()
  if (!wf) return task.prompt
  const cmd = wf.startsWith('/') ? wf : `/${wf}`
  const args = (task.prompt ?? '').trim()
  return args ? `${cmd} ${args}` : cmd
}

export function getSelfInvocation(): { node: string; script: string } {
  return { node: process.execPath, script: selfScriptPath() }
}

const DEFAULT_HEAP_CEILING_MB = 4096
const LARGEST_HEAP_CEILING_MB = 16384

export function runnerHeapArgv(
  nodeOptions: string | undefined,
  totalBytes: number = totalmem(),
  onNode: boolean = process.versions.bun === undefined,
): string[] {
  if (!onNode || /(^|\s)--max[-_]old[-_]space[-_]size\b/.test(nodeOptions ?? '')) return []
  const ceiling = Math.min(LARGEST_HEAP_CEILING_MB, Math.floor(totalBytes / 4 / (1024 * 1024)))
  return ceiling > DEFAULT_HEAP_CEILING_MB ? [`--max-old-space-size=${ceiling}`] : []
}


export interface RunnerChildSpec {
  agyGeneration?: string
  model: string
  modelSignOuts?: number
  keyless?: true
  effort: string
  appendSystemPrompt: string
  role: 'MERCURY_CONCOURSE_WORKER'
  agentName: string
  agentId: string
  cwd?: string
  extraEnv?: Readonly<Record<string, string>>
  permissionMode?: SeatPermissionMode
  permissionModeTyped?: true
  allowBypass?: true
  allowedTools?: readonly string[]
  extraArgv?: readonly string[]
  respawnExtraArgv?: readonly string[]
  stripEnv?: readonly string[]
  sessionPin?: { sessionId: string; cwd: string }
  partialRows?: true
}

export function daemonCapabilities(spec: Pick<RunnerChildSpec, 'partialRows'>): Capabilities {
  return { holds_asks: true, elicitation: false, partial_rows: spec.partialRows === true }
}

export function sessionPinTranscriptPath(pin: { sessionId: string; cwd: string }): string {
  return join(getProjectDir(pin.cwd), `${pin.sessionId}.jsonl`)
}

export function sessionPinArgv(pin: { sessionId: string; cwd: string } | undefined): string[] {
  if (pin === undefined) return []
  return existsSync(sessionPinTranscriptPath(pin)) ? ['--resume', pin.sessionId] : ['--session-id', pin.sessionId]
}

export function runnerSessionHome(spec: Pick<RunnerChildSpec, 'cwd' | 'extraEnv'>): string {
  const pinned = flagEnv('MERCURY_SESSION_HOME', spec.extraEnv ?? {})
  return typeof pinned === 'string' && pinned !== '' ? pinned : getProjectDir(spec.cwd ?? process.cwd())
}

export function identityArgvOf(spec: Pick<RunnerChildSpec, 'cwd' | 'extraEnv'>, argv: readonly string[], transcriptExists: (path: string) => boolean = existsSync): readonly string[] {
  const at = argv.indexOf('--resume')
  if (at === -1 || at + 1 >= argv.length) return argv
  const sessionId = argv[at + 1]!
  if (transcriptExists(join(runnerSessionHome(spec), `${sessionId}.jsonl`))) return argv
  return [...argv.slice(0, at), '--session-id', sessionId, ...argv.slice(at + 2)]
}

export function respawnArgvOf(spec: Pick<RunnerChildSpec, 'cwd' | 'extraEnv' | 'extraArgv' | 'respawnExtraArgv'>, transcriptExists: (path: string) => boolean = existsSync): readonly string[] {
  return identityArgvOf(spec, spec.respawnExtraArgv ?? spec.extraArgv ?? [], transcriptExists)
}

export function buildRunnerInvocation(
  spec: RunnerChildSpec,
  opts?: { respawn?: boolean },
): {
  node: string
  script: string
  argv: string[]
  env: NodeJS.ProcessEnv
  capabilities: Capabilities
} {
  const { node, script } = getSelfInvocation()
  const model = spec.model
  const argv = [
    script,
    'runner',
    ...headlessPermissionArgv(getHeadlessPermissionMode(spec.permissionMode), spec.allowBypass === true, headlessPermissionModeTyped(spec)),
    ...(spec.allowedTools && spec.allowedTools.length > 0
      ? ['--allowed-tools', ...spec.allowedTools]
      : []),
    ...(spec.keyless ? [] : ['--model', model]),
    ...(spec.effort ? ['--effort', spec.effort] : []),
    '--host-brief-add',
    spec.appendSystemPrompt,
    ...(opts?.respawn ? respawnArgvOf(spec) : identityArgvOf(spec, spec.extraArgv ?? [])),
    ...sessionPinArgv(spec.sessionPin),
  ]
  const inherited: NodeJS.ProcessEnv = { ...hostEnv() }
  for (const v of spec.stripEnv ?? []) {
    delete inherited[v]
  }
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    ...(spec.extraEnv ?? {}),
    ...flagPair('MERCURY_MODEL', model),
    ...(spec.modelSignOuts !== undefined ? flagPair('MERCURY_MODEL_SIGN_OUTS', String(spec.modelSignOuts)) : {}),
    ...flagPair('MERCURY_EFFORT_LEVEL', spec.effort),
  }
  for (const v of sweptRoleSpellings()) {
    delete env[v]
  }
  stampAgyGeneration(env, spec.agyGeneration)
  stampAgyLaunchRoots(env)
  stampFlagOnEnv(env, spec.role, '1')
  stampSpawnReceipt(env, [
    ...Object.keys(spec.extraEnv ?? {}),
    'MERCURY_MODEL',
    'MERCURY_EFFORT_LEVEL',
    ...flagSpellings(spec.role),
  ])
  return { node, script, argv, env, capabilities: daemonCapabilities(spec) }
}

export function spawnRunnerChild(
  spec: RunnerChildSpec,
  opts?: { respawn?: boolean },
): {
  child: ChildProcess
  argv: string[]
  env: NodeJS.ProcessEnv
  capabilities: Capabilities
} {
  const { node, script, argv, env, capabilities } = buildRunnerInvocation(spec, opts)
  if (!script) {
    logForDebugging('[daemon] cannot resolve self executable; long-lived child not spawned')
  }
  stampFlagOnEnv(env, WORKER_PARENT_PID_ENV, String(process.pid))
  stampFlagOnEnv(env, SPAWNED_BY_ENV, spawnedByStamp(`daemon-${spec.role.toLowerCase()}`, spec.agentId))
  stampSpawnReceipt(env, [WORKER_PARENT_PID_ENV, SPAWNED_BY_ENV])
  recordSpawn({
    kind: 'long-lived',
    id: spec.agentId,
    cwd: spec.cwd ?? process.cwd(),
    role: spec.role,
  })
  const heapArgv = runnerHeapArgv(env.NODE_OPTIONS)
  logForDebugging(
    `[daemon] spawning long-lived child role=${spec.role} model=${spec.model} effort=${spec.effort} heap=${heapArgv[0] ?? 'default'}`,
  )
  const child = spawn(node, [...heapArgv, ...argv], {
    cwd: spec.cwd ?? process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  })
  return { child, argv, env, capabilities }
}

export function runTaskHeadless(
  spec: HeadlessSpec,
  dir: string,
  onChild?: (child: ChildProcess) => void,
  timeoutMs: number = getRunTimeoutMs(),
): Promise<HeadlessResult> {
  return new Promise(resolvePromise => {
    const { node, script } = getSelfInvocation()
    if (!script) {
      logForDebugging(
        `[daemon] cannot resolve self executable; skipping run ${spec.id}`,
      )
      resolvePromise({ stdout: '', code: 1 })
      return
    }

    logForDebugging(`[daemon] running ${spec.id} headlessly`)
    let child: ChildProcess
    try {
      const oneShotEnv = cloneEnvWithoutRoles()
      stampFlagOnEnv(oneShotEnv, WORKER_PARENT_PID_ENV, String(process.pid))
      stampFlagOnEnv(oneShotEnv, SPAWNED_BY_ENV, spawnedByStamp('daemon-fire', spec.id))
      stampSpawnReceipt(oneShotEnv, [WORKER_PARENT_PID_ENV, SPAWNED_BY_ENV])
      const cwdGate = assertSpawnCwd(dir)
      if (!cwdGate.ok) {
        recordSpawn({ kind: 'headless-refused', id: spec.id, cwd: dir, reason: cwdGate.reason })
        logForDebugging(`[daemon] REFUSED headless fire for ${spec.id}: ${cwdGate.reason}`)
        resolvePromise({ stdout: `refused: ${cwdGate.reason}`, code: 1 })
        return
      }
      recordSpawn({ kind: 'headless', id: spec.id, cwd: dir })
      child = spawn(
        node,
        [
          ...runnerHeapArgv(oneShotEnv.NODE_OPTIONS),
          script,
          'run',
          ...headlessPermissionArgv(getHeadlessPermissionMode(spec.permissionMode)),
          ...(spec.allowedTools && spec.allowedTools.length > 0
            ? ['--allowed-tools', ...spec.allowedTools]
            : []),
          ...(spec.resumeSessionId ? ['--resume', spec.resumeSessionId] : []),
          '--',
          spec.prompt,
        ],
        {
        cwd: dir,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: oneShotEnv,
      })
    } catch (e) {
      logForDebugging(`[daemon] spawn failed for ${spec.id}: ${e}`)
      recordSpawnExit({
        kind: 'headless',
        event: 'exit',
        id: spec.id,
        code: 1,
        outcome: 'spawn-failed',
        reason: String(e),
      })
      resolvePromise({ stdout: '', code: 1 })
      return
    }

    onChild?.(child)

    let stdout = ''
    const maxBuf = getRunMaxBufBytes()
    let settled = false
    let wasTimedOut = false
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      stopTimeout(timer)
      if (killTimer) stopTimeout(killTimer)
      if (killCloseBackstop) stopTimeout(killCloseBackstop)
      recordSpawnExit({
        kind: 'headless',
        event: 'exit',
        id: spec.id,
        pid: child.pid,
        code,
        outcome: wasTimedOut ? 'timeout' : code === 0 ? 'ok' : code === null ? 'killed' : 'failed',
      })
      resolvePromise({
        stdout,
        code,
        pid: child.pid,
        ...(wasTimedOut ? { timedOut: true } : {}),
      })
    }

    const KILL_CLOSE_BACKSTOP_MS = 2_000
    let killCloseBackstop: ReturnType<typeof setTimeout> | undefined
    const finishOnCloseWithBackstop = () => {
      if (settled || killCloseBackstop) return
      killCloseBackstop = startTimeout(() => finish(null), KILL_CLOSE_BACKSTOP_MS)
      killCloseBackstop.unref?.()
    }

    const timer = startTimeout(() => {
      wasTimedOut = true
      const graceMs = getRunKillGraceMs()
      logForDebugging(
        `[daemon] run ${spec.id} timed out — SIGTERM (SIGKILL in ${graceMs}ms if still alive)`,
      )
      killProcessTree(child, 'SIGTERM')
      if (graceMs <= 0) {
        killProcessTree(child, 'SIGKILL')
        finishOnCloseWithBackstop()
        return
      }
      killTimer = startTimeout(() => {
        logForDebugging(`[daemon] run ${spec.id} grace elapsed — SIGKILL`)
        killProcessTree(child, 'SIGKILL')
        finishOnCloseWithBackstop()
      }, graceMs)
      killTimer.unref?.()
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', d => {
      stdout += d
      if (stdout.length > maxBuf) stdout = stdout.slice(-maxBuf)
    })
    child.on('error', e => {
      logForDebugging(`[daemon] child error for ${spec.id}: ${e}`)
      finish(1)
    })
    child.on('close', code => finish(code))
  })
}
