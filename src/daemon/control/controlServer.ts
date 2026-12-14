
import { RUNNER_ARGV_TOKEN_MAX, refuseRunnerArgv } from '../switchboard/runnerArgv.js'
import { validateUuid } from '../../platform/primitives/uuid.js'
import type net from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { readdir, rename, symlink, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { localIpcDoorKind } from '../../platform/host-os/files.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { DurablePublishError } from '../../platform/substrate/durablePublish.js'
import { durablePublishHealth } from '../../platform/substrate/fileStore.js'
import type { DaemonBreaker } from './daemonBreaker.js'
import {
  CONTROL_FRAME_CAP,
  MERCURY_DAEMON_PROTO,
  MIN_PROTO,
  encodeFrame,
  readControlFrame,
  type BoardPostRequestV1,
  type DaemonHelloFacts,
  type DaemonReply,
  type DaemonSignInViewV1,
  type LeaseClient,
  type McpToolsV1,
  type SessionRewindMode,
  type SessionRewindOutcomeV1,
  type SessionFileRestoreRequest,
} from './protocol.js'
import {
  SESSION_OP_ALIASES,
  controlSockPath,
  currentVersion,
  ownsControlPlaneSync,
  daemonStatePath,
  predecessorSockPidOf,
} from './controlSocket.js'
import { SESSION_VERBS, type DaemonOpFor, type SessionControlAction, type SessionVerbRow } from '../runner-wire/sessionVerbs.js'
import { serviceChildNamed } from '../../tools/engines/project-services/serviceManager.js'
import { gateControlRequest, isServedOp, sessionOfProcess, stampedReport, type GateNeeds } from './controlGate.js'
import type { PeerRead } from '../../platform/processes/peerProcess.js'
import { peerDoor } from '../../platform/processes/peerDoor.js'
import type { KeeperEpoch } from '../phone-door/keeperDispatch.js'
import type { PhoneDoorAnswer, PhoneDoorAsk } from '../run/phoneDoor.js'
import { isProcessAlive } from './ownerWatch.js'
import { clientPresenceKindOf, noteClientPresence } from './clientPresence.js'
import { validateSessionKit, validateSessionKitEdit, type SessionKitEditV1, type SessionKitV1 } from '../session-seat/sessionKit.js'
import { validateSaturnSubmission, SATURN_ID_PATTERN, type ScheduleOpRequestV1 } from '../saturn/saturn.js'
import { isOutsideReportOrigin, type OutsideReportOrigin } from '../../engine/message-shapes/outsideReport.js'
import { isScreenCommandOrigin, type ScreenCommandOrigin } from '../../engine/message-shapes/noticeRows.js'
import type { TaskRoster } from '../roster/roster.js'
import type { ProcessSweepEntry } from '../process-sweep/processSweep.js'
import { pollUntil, withDeadline } from '../../platform/async/deadline.js'
import { passedOver } from '../../platform/errors/passedOver.js'

type ControlOutcome = {
  outcome: 'applied' | 'noop' | 'refused' | 'draining' | 'queued'
  detail?: string
  respawned?: true
  withdrawn?: boolean
  text?: string
  reason?: 'taken' | 'unknown'
  mcpTools?: McpToolsV1
}

type ShutdownReceipt = {
  reaped: number
  workers: Array<{ short: string; kind: 'long-lived' | 'one-shot'; purpose: string; pid?: number }>
}

export interface ControlServerDeps {
  roster: TaskRoster
  breaker: DaemonBreaker
  dir: string
  startedAt: number
  maxInflight: number
  controlKey: string
  isReady: () => boolean
  whenReady?: () => Promise<void>
  startingHoldMs?: number
  onShutdown: (reapWorkers: boolean) => ShutdownReceipt | Promise<ShutdownReceipt>
  hello?: () => DaemonHelloFacts
  restartWhenIdle?: (by: string) => { state: 'restarting' | 'armed' | 'refused'; live: number; detail?: string }
  signIns?: (opts: { refresh: boolean; forwarded: boolean; readOnly: boolean }) => DaemonSignInViewV1
  phoneDoor?: (request: PhoneDoorAsk) => Promise<PhoneDoorAnswer>
  phoneDoorStandby?: () => Promise<void>
  extensionsChanged?: (forwarded: boolean) => Promise<number>
  processSweep?: (request: { action: 'facts' | 'end'; expected?: ProcessSweepEntry }) => Promise<Extract<DaemonReply, { op: DaemonOpFor<'processSweep'> }>>
  handover?: {
    roadOf: (op: string, raw: Record<string, unknown>) => 'here' | 'predecessor'
    gatedHostOf: (raw: Record<string, unknown>) => number | null
    forward: (line: string) => Promise<DaemonReply>
  }
  concourseAdmit?: (req: {
    agyGeneration?: string
    effort?: string
    workspaceDir: string
    isolation?: 'exclusive' | 'shared' | 'worktree-isolated' | 'read-only'
    modelKey?: string
    title?: string
    kit?: SessionKitV1
    kitPreset?: string
    vacatingSessionId?: string
    birthKey?: string
    by?: string
  }) => Promise<
    | {
        ok: true
        runnerId: string
        sessionId: string
        workspaceId: string
        pid?: number
        branchName?: string
        mainHolderTitle?: string
        modelId?: string
        modelDisplayName?: string
        effort?: string
        note?: string
        kitSource?: 'carried' | 'derived' | 'preset'
        liveHop?: true
        presetName?: string
        presetNote?: string
      }
    | { ok: false; error: string; code: string; moves?: ReadonlyArray<{ verb: string; label: string }> }
  >
  concourseDispatch?: (req: {
    clientMessageId: string
    prompt: string
    workspaceDir: string
    isolation?: 'exclusive' | 'worktree-isolated' | 'read-only'
    modelKey?: string
    effort?: string
    title?: string
    agentName?: string
    seatsMax?: 1 | 2
    resumeSessionId?: string
    targetSessionId?: string
    mode?: 'prompt' | 'bash' | 'task-notification'
    agentId?: string
    priority?: 'now' | 'next' | 'later'
    content?: unknown[]
    origin?: OutsideReportOrigin | ScreenCommandOrigin
    by?: string
    kitPreset?: string
  }, phone?: KeeperEpoch) => Promise<{
    ok: boolean
    clientMessageId: string
    state: string
    stateRevision: number
    runnerId?: string
    sessionId?: string
    error?: string
    unconfirmed?: true
    confirmation?: Promise<import('../concourse-workers/concourseDispatch.js').ConcourseDispatchResult>
    replay?: string
    heldReason?: string
    heldByTitle?: string
    moves?: Array<{ verb: string; label: string }>
    branchName?: string
    mainHolderTitle?: string
    modelId?: string
    modelDisplayName?: string
    effort?: string
    kitSource?: 'carried' | 'derived' | 'preset'
    presetName?: string
    presetNote?: string
  }>
  concourseList?: () => ReadonlyArray<Record<string, unknown>>
  concourseWithdraw?: (clientMessageId: string) => Promise<boolean>
  concourseRelease?: (runnerId: string) => { settled: boolean; killed: boolean }
  concourseWarm?: (req: { workspaceDir: string; retiring?: string; bootCarriesRunnerOptions?: boolean; kit?: SessionKitV1; bypassConsent?: true }) => Promise<{
    state: 'warmed' | 'kept' | 'refused'
    detail?: string
  }>
  warmRunnerCount?: () => number
  concourseControl?: (req: {
    action: SessionControlAction
    sessionId: string
    by: string
    reason?: string
    paused?: boolean
    companion?: { took: number[] }
    boardPost?: BoardPostRequestV1
    hard?: boolean
    turnId?: string
    clientMessageId?: string
    requestId?: string
    allow?: boolean
    answer?: { updatedInput?: Record<string, unknown>; permissionUpdates?: unknown[]; feedback?: string; interrupt?: boolean }
    model?: string
    words?: string
    replacedDefault?: string
    effort?: string
    mode?: string
    title?: string
    titleSource?: 'operator' | 'minted'
    kitEdit?: SessionKitEditV1
    mcpAction?: { name: string; action: 'authenticate' | 'reconnect' | 'cancel-auth' }
    mcpServer?: string
    scheduleEdit?: ScheduleOpRequestV1
    spawnSwitch?: { kind: 'subagents' | 'workflows'; on: boolean }
    terminalApplication?: { identity: string; name: string; windowId?: string | null; tty?: string | null } | null
    agentId?: string
    note?: string
    mintedAtMs?: number
    clientOpId?: string
  }) => ControlOutcome | Promise<ControlOutcome>
  sessionRewind?: (req: {
    sessionId: string
    by: string
    mode: SessionRewindMode
    userMessageId: string
    dryRun?: boolean
  }) => Promise<SessionRewindOutcomeV1>
  sessionFileRestore?: (req: SessionFileRestoreRequest & { sessionId: string; by: string }) => Promise<SessionRewindOutcomeV1>
}

export interface ControlServerHandle {
  close(): Promise<void>
  rebind(): Promise<void>
  leaseCount(): number
}

function answer(sock: net.Socket, payload: DaemonReply): void {
  if (sock.destroyed) return
  sock.end(encodeFrame(payload))
}

type Unlisted<R, K extends PropertyKey> = Exclude<keyof R, K>
type Whole<R, K extends PropertyKey> = [Unlisted<R, K>] extends [never] ? true : { unlisted: Unlisted<R, K> }

function pickDefined<R extends object, K extends keyof R>(r: R, keys: readonly K[]): Pick<R, K> {
  const out: Partial<Pick<R, K>> = {}
  for (const k of keys) if (r[k] !== undefined) out[k] = r[k]
  return out as Pick<R, K>
}

function requestedModel(raw: Record<string, unknown>): { model?: string; conflict?: string } {
  const model = typeof raw.model === 'string' && raw.model !== '' ? raw.model : undefined
  const alias = typeof raw.modelKey === 'string' && raw.modelKey !== '' ? raw.modelKey : undefined
  if (model !== undefined && alias !== undefined && model !== alias) {
    return { conflict: `\`model\` (${model}) and \`modelKey\` (${alias}) name different models — spell it once, in \`model\`` }
  }
  return { model: model ?? alias }
}

function isBirthKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value)
}

type AdmitOk = Extract<Awaited<ReturnType<NonNullable<ControlServerDeps['concourseAdmit']>>>, { ok: true }>
const ADMIT_WIRE_KEYS = [
  'runnerId', 'sessionId', 'workspaceId', 'pid',
  'branchName', 'mainHolderTitle', 'modelId', 'modelDisplayName', 'effort', 'note',
  'kitSource', 'liveHop', 'presetName', 'presetNote',
] as const satisfies readonly (keyof AdmitOk)[]
const admitWhole: Whole<Omit<AdmitOk, 'ok'>, (typeof ADMIT_WIRE_KEYS)[number]> = true
type AdmitRefused = Extract<Awaited<ReturnType<NonNullable<ControlServerDeps['concourseAdmit']>>>, { ok: false }>
const ADMIT_REFUSAL_WIRE_KEYS = ['moves'] as const satisfies readonly (keyof AdmitRefused)[]
const admitRefusalWhole: Whole<Omit<AdmitRefused, 'ok' | 'error' | 'code'>, (typeof ADMIT_REFUSAL_WIRE_KEYS)[number]> = true

type DispatchResult = Awaited<ReturnType<NonNullable<ControlServerDeps['concourseDispatch']>>>
const DISPATCH_WIRE_KEYS = [
  'clientMessageId', 'state', 'stateRevision', 'runnerId', 'sessionId', 'replay',
  'branchName', 'mainHolderTitle', 'modelId', 'modelDisplayName', 'effort',
  'kitSource', 'presetName', 'presetNote',
] as const satisfies readonly (keyof DispatchResult)[]
const DISPATCH_REFUSAL_WIRE_KEYS = ['state', 'stateRevision', 'heldReason', 'heldByTitle', 'moves'] as const satisfies readonly (keyof DispatchResult)[]
const dispatchWhole: Whole<
  Omit<DispatchResult, 'ok' | 'error' | 'unconfirmed' | 'confirmation'>,
  (typeof DISPATCH_WIRE_KEYS)[number] | (typeof DISPATCH_REFUSAL_WIRE_KEYS)[number]
> = true

type ControlResult = ControlOutcome
const CONTROL_WIRE_KEYS = ['outcome', 'detail', 'respawned', 'withdrawn', 'text', 'reason', 'mcpTools'] as const satisfies readonly (keyof ControlResult)[]
const controlWhole: Whole<ControlResult, (typeof CONTROL_WIRE_KEYS)[number]> = true

type WarmResult = Awaited<ReturnType<NonNullable<ControlServerDeps['concourseWarm']>>>
const WARM_WIRE_KEYS = ['state', 'detail'] as const satisfies readonly (keyof WarmResult)[]
const warmWhole: Whole<WarmResult, (typeof WARM_WIRE_KEYS)[number]> = true

type ReleaseResult = ReturnType<NonNullable<ControlServerDeps['concourseRelease']>>
const RELEASE_WIRE_KEYS = ['settled', 'killed'] as const satisfies readonly (keyof ReleaseResult)[]
const releaseWhole: Whole<ReleaseResult, (typeof RELEASE_WIRE_KEYS)[number]> = true

type ReconfigureResult = ReturnType<TaskRoster['reconfigureLongLived']>
const RECONFIGURE_WIRE_KEYS = ['respawned', 'pending', 'note'] as const satisfies readonly (keyof ReconfigureResult)[]
const reconfigureWhole: Whole<Omit<ReconfigureResult, 'ok' | 'error'>, (typeof RECONFIGURE_WIRE_KEYS)[number]> = true

type WorkerDispatchResult = Awaited<ReturnType<TaskRoster['dispatch']>>
const WORKER_DISPATCH_WIRE_KEYS = ['short', 'pid', 'via'] as const satisfies readonly (keyof WorkerDispatchResult)[]
const workerDispatchWhole: Whole<Omit<WorkerDispatchResult, 'ok' | 'code' | 'error'>, (typeof WORKER_DISPATCH_WIRE_KEYS)[number]> = true

void [admitWhole, admitRefusalWhole, dispatchWhole, controlWhole, warmWhole, releaseWhole, reconfigureWhole, workerDispatchWhole]

function removeStaleSocket(sockPath: string): Promise<void> {
  if (localIpcDoorKind() === 'named-pipe') return Promise.resolve()
  return unlink(sockPath).catch(passedOver)
}

function planeTakeRefusal(): string | null {
  try {
    const raw = JSON.parse(readFileSync(daemonStatePath(), 'utf8')) as { pid?: number }
    return typeof raw?.pid === 'number' && raw.pid !== process.pid && isProcessAlive(raw.pid) ? 'a live foreign pid owns the plane' : null
  } catch (err) {
    if (isENOENT(err)) return null
    return `the daemon record ${daemonStatePath()} could not be read (${err instanceof SyntaxError ? 'it is not valid JSON' : errorMessage(err)}), so a live owner of the plane cannot be ruled out`
  }
}

const finalReplies = new WeakSet<net.Socket>()
let answering = 0

export async function startControlServer(
  deps: ControlServerDeps,
  opts: { socketPath?: string } = {},
): Promise<ControlServerHandle> {
  const planePath = controlSockPath()
  const sockPath = opts.socketPath ?? planePath
  const publishSocket = async (): Promise<void> => {
    if (sockPath === planePath) return
    const pending = `${planePath}.${process.pid}.next`
    await removeStaleSocket(pending)
    await symlink(basename(sockPath), pending)
    try {
      await rename(pending, planePath)
    } finally {
      await removeStaleSocket(pending)
    }
  }
  const sweepDeadPidSockets = async (): Promise<void> => {
    if (sockPath === planePath) return
    const dir = dirname(planePath)
    const names = await readdir(dir).catch((error) => { passedOver(error); return [] as string[] })
    for (const name of names) {
      const pid = predecessorSockPidOf(name, planePath)
      if (pid === null || pid === process.pid || isProcessAlive(pid)) continue
      await removeStaleSocket(join(dir, name))
    }
  }
  await removeStaleSocket(sockPath)
  await sweepDeadPidSockets()

  const conns = new Set<net.Socket>()
  const leases = new Map<net.Socket, LeaseClient>()

  const door = peerDoor(sockPath, (sock, peer) => {
    sock.on('error', () => sock.destroy())
    sock.setTimeout(30_000, () => sock.destroy())
    conns.add(sock)
    sock.once('close', () => {
      conns.delete(sock)
      leases.delete(sock)
    })

    readControlFrame(
      sock,
      line => {
        sock.setTimeout(0)
        answering++
        void routeControlRequest(deps, leases, sock, peer, line)
          .catch(err => {
            if (err instanceof DurablePublishError) logForDebugging(`[daemon] the save behind a control request failed: ${err.message}`, { level: 'warn' })
            answer(sock, {
              ok: false,
              code: 'EUNKNOWN',
              error: err instanceof DurablePublishError ? 'the daemon could not save its records — try again' : `daemon error — ${err instanceof Error ? err.message : String(err)}`,
            })
          })
          .finally(() => {
            answering--
          })
      },
      () => {
        answer(sock, {
          ok: false,
          code: 'ETOOLARGE',
          error: `request exceeds ${CONTROL_FRAME_CAP >> 20}MB — shorten the prompt or send in parts`,
        })
      },
    )
  })

  await door.open()
  logForDebugging(`[daemon] control server listening at ${sockPath}`)

  await publishSocket()

  return {
    close: async () => {
      for (const c of conns) {
        if (finalReplies.has(c) && !c.writableFinished) c.once('finish', () => c.destroy())
        else c.destroy()
      }
      await door.shut()
      if (ownsControlPlaneSync()) void removeStaleSocket(planePath)
    },
    rebind: async () => {
      if (sockPath !== planePath && existsSync(sockPath) && ownsControlPlaneSync()) return publishSocket()
      for (const c of conns) c.destroy()
      await door.shut()
      const refusal = ownsControlPlaneSync() ? null : planeTakeRefusal()
      if (refusal !== null && sockPath === planePath) {
        logForDebugging(`[daemon] rebind aborted — ${refusal}`)
        return
      }
      await removeStaleSocket(sockPath)
      try {
        await door.open()
      } catch (err) {
        logForDebugging(`[daemon] rebind listen failed (next beat retries): ${err}`)
        return
      }
      logForDebugging(`[daemon] control server re-bound at ${sockPath} (self-heal)`)
      if (refusal === null) await publishSocket().catch(error => logForDebugging(`[daemon] control socket publication failed: ${error}`))
    },
    leaseCount: () => leases.size,
  }
}

const CONTROL_OP = SESSION_VERBS.sessionControl.daemon.op

const SESSION_CONTROL_ACTIONS: ReadonlySet<SessionControlAction> = new Set(
  (Object.values(SESSION_VERBS) as readonly SessionVerbRow[])
    .filter(
      (row): row is SessionVerbRow & { daemon: { op: string; action: SessionControlAction } } =>
        row.daemon?.op === CONTROL_OP && row.daemon.action !== undefined,
    )
    .map(row => row.daemon.action),
)

function isSessionControlAction(value: unknown): value is SessionControlAction {
  return typeof value === 'string' && SESSION_CONTROL_ACTIONS.has(value as SessionControlAction)
}

const BASE_ADVERTISED_CONTROL_ROWS = [
  SESSION_VERBS.pause,
  SESSION_VERBS.resume,
  SESSION_VERBS.interrupt,
  SESSION_VERBS.attach,
  SESSION_VERBS.detach,
  SESSION_VERBS.grantWorkflows,
  SESSION_VERBS.revokeWorkflows,
  SESSION_VERBS.answerAsk,
  SESSION_VERBS.answerCloudSeatAsk,
  SESSION_VERBS.stop,
  SESSION_VERBS.setModel,
  SESSION_VERBS.setPermissionMode,
  SESSION_VERBS.sessionFacts,
  SESSION_VERBS.setTitle,
  SESSION_VERBS.focus,
  SESSION_VERBS.blur,
  SESSION_VERBS.park,
  SESSION_VERBS.parkAll,
  SESSION_VERBS.windowLeaves,
  SESSION_VERBS.setEffort,
  SESSION_VERBS.setKit,
  SESSION_VERBS.setSchedule,
  SESSION_VERBS.setSpawnSwitch,
  SESSION_VERBS.stopAgent,
  SESSION_VERBS.resumeAgent,
  SESSION_VERBS.withdrawSend,
  SESSION_VERBS.backgroundShell,
  SESSION_VERBS.pauseGate,
  SESSION_VERBS.screenCompanion,
  SESSION_VERBS.sendNow,
  SESSION_VERBS.postBoard,
] as const

const BASE_UNADVERTISED_CONTROL_ACTIONS: ReadonlySet<string> = new Set([
  SESSION_VERBS.mcpAction.daemon.action,
  SESSION_VERBS.mcpTools.daemon.action,
])

const UNKNOWN_CONTROL_ACTION_ERROR = (() => {
  const advertised: string[] = []
  const seen = new Set<string>()
  for (const row of BASE_ADVERTISED_CONTROL_ROWS) {
    const action = row.daemon.action
    if (SESSION_CONTROL_ACTIONS.has(action) && !seen.has(action)) {
      advertised.push(action)
      seen.add(action)
    }
  }
  for (const action of SESSION_CONTROL_ACTIONS) {
    if (!seen.has(action) && !BASE_UNADVERTISED_CONTROL_ACTIONS.has(action)) {
      advertised.push(action)
      seen.add(action)
    }
  }
  return `${CONTROL_OP} requires { action: ${advertised.join('|')}, sessionId, by }`
})()

function echoAliasedOp<O extends string, L extends string>(
  requestedOp: string | undefined,
  spec: { readonly op: O; readonly legacyOp: L },
): O | L {
  return requestedOp === spec.legacyOp ? spec.legacyOp : spec.op
}

const ESTARTING_HOLD_MS = 4_000
const PROMPT_WHILE_STARTING = new Set([SESSION_VERBS.sessionList.daemon.op, 'list', 'has', 'status'])

async function awaitReadiness(deps: ControlServerDeps, holdMs: number): Promise<boolean> {
  if (deps.isReady()) return true
  if (deps.whenReady) {
    await withDeadline(deps.whenReady(), holdMs, () => undefined)
    return deps.isReady()
  }
  return pollUntil(() => (deps.isReady() ? true : undefined), 25, holdMs, () => deps.isReady())
}

async function routeControlRequest(
  deps: ControlServerDeps,
  leases: Map<net.Socket, LeaseClient>,
  sock: net.Socket,
  peer: PeerRead,
  line: string,
): Promise<void> {
  let raw: { op?: string; [k: string]: unknown }
  try {
    raw = JSON.parse(line)
  } catch {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'bad json' })
  }
  if (!raw || typeof raw !== 'object') {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'bad json' })
  }
  const requestedOp = raw.op
  const op = requestedOp !== undefined && Object.hasOwn(SESSION_OP_ALIASES, requestedOp) ? SESSION_OP_ALIASES[requestedOp] : requestedOp
  if (typeof op !== 'string' || !isServedOp(op)) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: `unknown op: ${String(op)}` })
  }

  if (op === 'ping') {
    return answer(sock, {
      ok: true,
      op: 'ping',
      version: currentVersion(),
      proto: MERCURY_DAEMON_PROTO,
      working: Math.max(0, answering - 1),
    })
  }
  if (op === SESSION_VERBS.hello.daemon.op) {
    const facts = deps.hello?.()
    logForDebugging(
      `[daemon] hello from client v${typeof raw.clientVersion === 'string' ? raw.clientVersion : '?'} proto ${
        typeof raw.proto === 'number' ? raw.proto : '?'
      } (this daemon v${currentVersion()} proto ${MERCURY_DAEMON_PROTO})`,
    )
    return answer(sock, {
      ok: true,
      op: SESSION_VERBS.hello.daemon.op,
      proto: MERCURY_DAEMON_PROTO,
      minProto: MIN_PROTO,
      ready: deps.isReady(),
      version: facts?.version ?? currentVersion(),
      buildTree: facts?.buildTree ?? null,
      pid: process.pid,
      startedAt: facts?.startedAt ?? deps.startedAt,
      ownerPid: facts?.ownerPid ?? null,
      foreground: facts?.foreground ?? false,
      live: facts?.live ?? 0,
      liveSessions: facts?.liveSessions ?? 0,
      warm: facts?.warm ?? 0,
      restartArmed: facts?.restartArmed ?? false,
      predecessorPid: facts?.predecessorPid ?? null,
      predecessorPids: facts?.predecessorPids ?? [],
    })
  }
  if (op === 'nudge') {
    return answer(sock, {
      ok: true,
      op: 'nudge',
      restarting: false,
      version: currentVersion(),
    })
  }
  if (op === 'leases') {
    return answer(sock, { ok: true, op: 'leases', clients: Array.from(leases.values()) })
  }
  const proto = raw.proto
  if (
    typeof proto !== 'number' ||
    !Number.isInteger(proto) ||
    proto < MIN_PROTO ||
    proto > MERCURY_DAEMON_PROTO
  ) {
    return answer(sock, {
      ok: false,
      code: 'EPROTO',
      error: `proto mismatch (server=${MERCURY_DAEMON_PROTO}, client=${
        typeof proto === 'number' ? proto : -1
      }) — daemon and CLI versions differ; restart Mercury`,
      serverProto: MERCURY_DAEMON_PROTO,
      serverVersion: currentVersion(),
    })
  }

  const gateNeeds: GateNeeds = {
    startedAt: deps.startedAt,
    controlKey: deps.controlKey,
    runnerOf: pid => {
      const short = deps.roster.runnerOf(pid)
      return short === undefined ? undefined : { short, session: deps.roster.sessionOfRunner(short) }
    },
    holdsSession: id => deps.roster.holdsSession(id),
    serviceOf: serviceChildNamed,
    gatedHostOf: raw => deps.handover?.gatedHostOf(raw) ?? null,
  }
  const verdict = await gateControlRequest(gateNeeds, peer, op, raw)
  if (!verdict.admit) return answer(sock, { ok: false, code: verdict.code, error: verdict.error, ...(verdict.code === 'EREDIRECT' ? { host: verdict.host } : {}) })
  if (op === SESSION_VERBS.sendWords.daemon.op && isOutsideReportOrigin(raw.origin)) {
    raw.origin = await stampedReport(raw.origin, verdict.passage)
    line = JSON.stringify(raw)
  }
  if (op === 'shutdown') {
    const reapWorkers = raw.reapWorkers !== false
    const { reaped, workers } = await deps.onShutdown(reapWorkers)
    return answer(sock, { ok: true, op: 'shutdown', reaped, workers })
  }

  if (!deps.isReady()) {
    const holdMs = !PROMPT_WHILE_STARTING.has(op) ? (deps.startingHoldMs ?? ESTARTING_HOLD_MS) : 0
    if (holdMs <= 0 || !(await awaitReadiness(deps, holdMs))) {
      return answer(sock, {
        ok: false,
        code: 'ESTARTING',
        error:
          holdMs > 0
            ? `daemon starting (adoption / lock acquisition in progress) — held ${holdMs}ms for readiness; retry`
            : 'daemon starting (adoption / lock acquisition in progress)',
      })
    }
  }

  if (deps.handover !== undefined && deps.handover.roadOf(op, raw) === 'predecessor') {
    return answer(sock, await deps.handover.forward(line))
  }

  switch (op) {
    case 'list': {
      const { warmRunnerShorts } = await import('../runner-link/warmRunner.js')
      const warm = new Set(warmRunnerShorts())
      return answer(sock, { ok: true, op: 'list', jobs: deps.roster.list().map(row => warm.has(row.short) ? { ...row, warm: true } : row) })
    }

    case 'has': {
      const short = String(raw.short ?? '')
      const h = deps.roster.has(short)
      return answer(sock, { ok: true, op: 'has', ...h })
    }

    case 'status': {
      return answerStatus(deps, leases, sock)
    }

    case 'dispatch': {
      const read = readDispatch(deps, sock, raw)
      if (read === undefined) return
      return await answerDispatch(deps, sock, read)
    }

    case 'reply': {
      const read = readReply(deps, sock, raw)
      if (read === undefined) return
      return await answerReply(deps, sock, read)
    }

    case 'kill': {
      return answerKill(deps, sock, raw)
    }

    case 'reconfigure': {
      const short = String(raw.short ?? '')
      const model = typeof raw.model === 'string' ? raw.model : undefined
      const effort = typeof raw.effort === 'string' ? raw.effort : undefined
      if (!deps.roster.has(short).present) {
        return answer(sock, {
          ok: false,
          code: 'ENOJOB',
          error:
            'not a long-lived worker — reconfigure only retargets a supervised seat',
        })
      }
      let seatModel: string | undefined
      if (model !== undefined && model.trim() !== '') {
        const { validateWorkerModelChoice } = await import('../../screen/concourse-model/workerModels.js')
        const validated = await validateWorkerModelChoice(model.trim(), 'session')
        if (!validated.ok) {
          const { modelRefusalWords } = await import('../concourse-workers/admitModel.js')
          return answer(sock, {
            ok: false,
            code: 'EUNKNOWN',
            error: `${modelRefusalWords(validated)} (got ${JSON.stringify(model)})`,
          })
        }
        seatModel = validated.entry.modelId
      }
      const r = deps.roster.reconfigureLongLived(short, { model: seatModel, effort })
      if (!r.ok) {
        return answer(sock, {
          ok: false,
          code: 'ENOJOB',
          error: r.error ?? 'not a long-lived worker — reconfigure only retargets a supervised seat',
        })
      }
      return answer(sock, { ok: true, op: 'reconfigure', ...pickDefined(r, RECONFIGURE_WIRE_KEYS) })
    }

    case SESSION_VERBS.sessionAdmit.daemon.op: {
      const read = readSessionAdmit(deps, sock, raw)
      if (read === undefined) return
      return await answerSessionAdmit(deps as DepsWith<'concourseAdmit'>, sock, requestedOp, read)
    }

    case SESSION_VERBS.concourseWithdraw.daemon.op: {
      const read = readConcourseWithdraw(deps, sock, raw)
      if (read === undefined) return
      return await answerConcourseWithdraw(deps as DepsWith<'concourseWithdraw'>, sock, read)
    }

    case SESSION_VERBS.concourseWarm.daemon.op: {
      const read = readConcourseWarm(deps, sock, raw)
      if (read === undefined) return
      return await answerConcourseWarm(deps as DepsWith<'concourseWarm'>, sock, raw, read)
    }
    case SESSION_VERBS.sendWords.daemon.op: {
      const read = readSessionDispatch(deps, sock, raw)
      if (read === undefined) return
      return await answerSessionDispatch(deps as DepsWith<'concourseDispatch'>, sock, raw, requestedOp, read, verdict.phone)
    }

    case SESSION_VERBS.sessionControl.daemon.op: {
      const read = readSessionControl(deps, sock, raw)
      if (read === undefined) return
      return await answerSessionControl(deps as DepsWith<'concourseControl'>, sock, raw, requestedOp, read)
    }

    case SESSION_VERBS.fileRestore.daemon.op: {
      if (!deps.sessionFileRestore) return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not support single-file restore or undo' })
      if (typeof raw.sessionId !== 'string' || !raw.sessionId || typeof raw.by !== 'string' || !raw.by || typeof raw.userMessageId !== 'string' || !raw.userMessageId ||
          (raw.action !== 'restore' && raw.action !== 'undo') || (raw.action === 'restore' && (typeof raw.filePath !== 'string' || !raw.filePath))) {
        return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'sessionFileRestore requires a session, checkpoint and restore file or undo action' })
      }
      const request: SessionFileRestoreRequest = {
        userMessageId: raw.userMessageId,
        ...(raw.action === 'restore' ? { action: 'restore', filePath: raw.filePath as string } : { action: 'undo' }),
        ...(raw.dryRun === true ? { dryRun: true } : {}),
      }
      const receipt = await deps.sessionFileRestore({ ...request, sessionId: raw.sessionId, by: raw.by })
      return answer(sock, { ok: true, op: SESSION_VERBS.fileRestore.daemon.op, ...receipt })
    }
    case SESSION_VERBS.rewind.daemon.op: {
      const read = readSessionRewind(deps, sock, raw)
      if (read === undefined) return
      return await answerSessionRewind(deps as DepsWith<'sessionRewind'>, sock, raw, read)
    }

    case SESSION_VERBS.sessionList.daemon.op: {
      if (!deps.concourseList) {
        return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
      }
      return answer(sock, { ok: true, op: echoAliasedOp(requestedOp, SESSION_VERBS.sessionList.daemon), workers: deps.concourseList() })
    }

    case SESSION_VERBS.sessionRelease.daemon.op: {
      return answerSessionRelease(deps, sock, raw, requestedOp)
    }

    case SESSION_VERBS.restartWhenIdle.daemon.op: {
      return answerRestartWhenIdle(deps, sock, raw)
    }

    case SESSION_VERBS.signIns.daemon.op: {
      if (!deps.signIns) {
        return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon has no sign-in view' })
      }
      return answer(sock, { ok: true, op: SESSION_VERBS.signIns.daemon.op, view: deps.signIns({ refresh: raw.refresh === true, forwarded: raw.forwarded === true, readOnly: raw.readOnly === true }) })
    }

    case SESSION_VERBS.extensionsChanged.daemon.op: {
      if (!deps.extensionsChanged) {
        return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon relays no extensions change' })
      }
      return answer(sock, { ok: true, op: SESSION_VERBS.extensionsChanged.daemon.op, told: await deps.extensionsChanged(raw.forwarded === true) })
    }

    case SESSION_VERBS.screenPresence.daemon.op: {
      const kind = clientPresenceKindOf(raw.clientKind)
      const pid = verdict.passage?.pid
      if (kind === undefined || pid === undefined) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'screen-presence needs clientKind screen or client' })
      noteClientPresence(pid, kind)
      return answer(sock, { ok: true, op: SESSION_VERBS.screenPresence.daemon.op })
    }

    case SESSION_VERBS.phoneDoor.daemon.op: {
      if (!deps.phoneDoor) return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon has no door for the phone' })
      const asked: PhoneDoorAsk | null =
        raw.do === 'open'
          ? { do: 'open', agreed: raw.agreed === true, ...(typeof raw.app === 'string' ? { app: raw.app } : {}), ...(Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536 ? { port: raw.port as number } : {}) }
          : raw.do === 'state'
            ? { do: 'state', look: raw.look === true }
            : raw.do === 'close' || raw.do === 'pair'
              ? { do: raw.do }
              : raw.do === 'unpair' && typeof raw.device === 'string'
                ? { do: 'unpair', device: raw.device }
                : raw.do === 'act' && typeof raw.name === 'string'
                  ? { do: 'act', name: raw.name, params: typeof raw.params === 'object' && raw.params !== null && !Array.isArray(raw.params) ? (raw.params as Record<string, unknown>) : {} }
                  : null
      if (asked === null) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'phone-door needs do: open, close, state, pair, unpair with a device, or act with a name' })
      if (asked.do === 'close' || asked.do === 'unpair' || (asked.do === 'act' && asked.name === 'unpair')) finalReplies.add(sock)
      const done = await deps.phoneDoor(asked)
      return answer(sock, 'refused' in done ? { ok: false, code: 'elsewhere' in done ? 'EELSEWHERE' : 'EREFUSED', error: done.refused } : { ok: true, op: SESSION_VERBS.phoneDoor.daemon.op, door: done.door, ...(done.result === undefined ? {} : { result: done.result }) })
    }

    case SESSION_VERBS.phoneDoorStandby.daemon.op: {
      if (!deps.phoneDoorStandby) return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon has no door for the phone' })
      await deps.phoneDoorStandby()
      return answer(sock, { ok: true, op: SESSION_VERBS.phoneDoorStandby.daemon.op, ended: true })
    }

    case SESSION_VERBS.processSession.daemon.op: {
      if (!Number.isInteger(raw.pid) || typeof raw.startedAtMs !== 'number') return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'process-session needs the pid and start time of the process to place' })
      return answer(sock, { ok: true, op: SESSION_VERBS.processSession.daemon.op, session: await sessionOfProcess(gateNeeds, { pid: raw.pid as number, startedAtMs: raw.startedAtMs }) })
    }

    case SESSION_VERBS.processSweep.daemon.op: {
      if (!deps.processSweep) {
        return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon has no process sweep' })
      }
      const action = raw.action === 'end' ? 'end' : raw.action === 'facts' ? 'facts' : null
      if (action === null) {
        return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'processSweep needs action facts or end' })
      }
      const expected = raw.expected !== null && typeof raw.expected === 'object' ? (raw.expected as ProcessSweepEntry) : undefined
      return answer(sock, await deps.processSweep({ action, ...(expected === undefined ? {} : { expected }) }))
    }

    default: {
      const unserved: never = op
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: `unknown op: ${String(unserved)}` })
    }
  }
}

type ControlRequestRaw = { op?: string; [k: string]: unknown }

type DepsWith<K extends keyof ControlServerDeps> = ControlServerDeps & Required<Pick<ControlServerDeps, K>>

function answerStatus(deps: ControlServerDeps, leases: Map<net.Socket, LeaseClient>, sock: net.Socket): void {
  const now = Date.now()
  const sup = deps.roster.getRespawnState()
  return answer(sock, {
    ok: true,
    op: 'status',
    status: {
      pid: process.pid,
      version: currentVersion(),
      startedAt: deps.startedAt,
      uptimeSec: Math.floor((now - deps.startedAt) / 1000),
      dir: deps.dir,
      workersLive: Math.max(
        0,
        deps.roster.liveCount() - (deps.warmRunnerCount !== undefined ? deps.warmRunnerCount() : 0),
      ),
      workersTotal: Math.max(
        0,
        deps.roster.totalCount() - (deps.warmRunnerCount !== undefined ? deps.warmRunnerCount() : 0),
      ),
      maxInflight: deps.maxInflight,
      breakerOpen: deps.breaker.shouldSuppressFire(),
      leaseCount: leases.size,
      proto: MERCURY_DAEMON_PROTO,
      degraded: sup.degraded,
      degradedReason: sup.degraded ? sup.reason : undefined,
      ...(deps.warmRunnerCount !== undefined ? { warmRunners: deps.warmRunnerCount() } : {}),
      publishHealth: durablePublishHealth(),
    },
  })
}

function readDispatch(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  const body = raw.d
  if (!body || typeof body !== 'object' || typeof (body as { prompt?: unknown }).prompt !== 'string') {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'dispatch requires { d: { prompt } }' })
  }
  return { body }
}

async function answerDispatch(deps: ControlServerDeps, sock: net.Socket, { body }: Exclude<ReturnType<typeof readDispatch>, void>): Promise<void> {
  const out = await deps.roster.dispatch(body as Parameters<TaskRoster['dispatch']>[0])
  if (!out.ok) {
    return answer(sock, {
      ok: false,
      code: out.code ?? 'EUNKNOWN',
      error: out.error ?? 'dispatch failed',
    })
  }
  return answer(sock, { ok: true, op: 'dispatch', ...pickDefined(out, WORKER_DISPATCH_WIRE_KEYS) })
}

function readReply(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  const short = String(raw.short ?? '')
  const text = String(raw.text ?? '')
  const h = deps.roster.has(short)
  if (!h.present) {
    return answer(sock, { ok: false, code: 'ENOJOB', error: 'job not found — it may have already exited' })
  }
  return { short, text }
}

async function answerReply(deps: ControlServerDeps, sock: net.Socket, { short, text }: Exclude<ReturnType<typeof readReply>, void>): Promise<void> {
  const reply = await deps.roster.reply(short, { type: 'prompt', content: text })
  if (!reply.accepted) {
    return answer(sock, {
      ok: false,
      code: 'ENOREPLY',
      error: reply.reason,
    })
  }
  return answer(sock, { ok: true, op: 'reply' })
}

function answerKill(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw): void {
  const short = String(raw.short ?? '')
  const signal = (typeof raw.signal === 'string' ? raw.signal : 'SIGTERM') as NodeJS.Signals
  const killed = deps.roster.kill(short, signal)
  if (!killed) {
    return answer(sock, { ok: false, code: 'ENOJOB', error: 'job not found — it may have already exited' })
  }
  return answer(sock, { ok: true, op: 'kill' })
}

function readSessionAdmit(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.concourseAdmit) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  if (raw.resumeSessionId !== undefined && validateUuid(raw.resumeSessionId) === null) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'no live session record owns this id' })
  }
  const workspaceDir = String(raw.workspaceDir ?? '')
  if (!workspaceDir) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'sessionAdmit requires { workspaceDir }' })
  }
  const isolation =
    raw.isolation === 'exclusive' || raw.isolation === 'shared' || raw.isolation === 'worktree-isolated' || raw.isolation === 'read-only'
      ? raw.isolation
      : undefined
  if (raw.runnerArgv !== undefined) {
    const refusal = refuseRunnerArgv(raw.runnerArgv)
    if (refusal !== null) return answer(sock, { ok: false, code: 'EUNKNOWN', error: `runnerArgv refused — ${refusal}` })
  }
  let kit: SessionKitV1 | undefined
  if (raw.kit !== undefined) {
    const verdict = validateSessionKit(raw.kit)
    if (!verdict.ok) return answer(sock, { ok: false, code: 'EUNKNOWN', error: `kit refused — ${verdict.reason}` })
    kit = verdict.kit
  }
  if (raw.kitPreset !== undefined && (typeof raw.kitPreset !== 'string' || raw.kitPreset === '')) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'kitPreset must be a saved preset name (a non-empty string)' })
  }
  const named = requestedModel(raw)
  if (named.conflict !== undefined) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: `${named.conflict}; nothing was admitted` })
  }
  if (raw.birthKey !== undefined && !isBirthKey(raw.birthKey)) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'birthKey refused — a birth names itself with one key of 8 to 64 letters, digits or dashes; nothing was admitted' })
  }
  const waitForSeatMs = typeof raw.waitForSeatMs === 'number' && Number.isFinite(raw.waitForSeatMs) ? Math.max(0, Math.min(raw.waitForSeatMs, 120_000)) : 0
  const admitRequest: Parameters<NonNullable<ControlServerDeps['concourseAdmit']>>[0] = {
    workspaceDir,
    ...(typeof raw.agyGeneration === 'string' ? { agyGeneration: raw.agyGeneration } : {}),
    ...(typeof raw.birthKey === 'string' ? { birthKey: raw.birthKey } : {}),
    ...(isolation !== undefined ? { isolation } : {}),
    ...(named.model !== undefined ? { modelKey: named.model } : {}),
    ...(typeof raw.effort === 'string' && raw.effort ? { effort: raw.effort } : {}),
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title } : {}),
    ...(typeof raw.agentName === 'string' && raw.agentName ? { agentName: raw.agentName } : {}),
    ...(raw.seatsMax === 1 || raw.seatsMax === 2 ? { seatsMax: raw.seatsMax } : {}),
    ...(typeof raw.resumeSessionId === 'string' && raw.resumeSessionId ? { resumeSessionId: raw.resumeSessionId } : {}),
    ...(typeof raw.permissionMode === 'string' && raw.permissionMode ? { permissionMode: raw.permissionMode } : {}),
    ...(raw.permissionModeTyped === true && typeof raw.permissionMode === 'string' && raw.permissionMode ? { permissionModeTyped: true } : {}),
    ...(Array.isArray(raw.runnerArgv) && raw.runnerArgv.length > 0 ? { runnerArgv: raw.runnerArgv as string[] } : {}),
    ...(raw.bypassConsent === true ? { bypassConsent: true } : {}),
    ...(raw.bornBlank === true ? { bornBlank: true } : {}),
    ...(typeof raw.resumeSessionId === 'string' && raw.resumeSessionId && raw.bornBlank !== true ? { resumedAtRest: true as const } : {}),
    ...(typeof raw.by === 'string' && raw.by ? { by: raw.by } : {}),
    ...(kit !== undefined ? { kit } : {}),
    ...(typeof raw.kitPreset === 'string' && raw.kitPreset !== '' ? { kitPreset: raw.kitPreset } : {}),
    ...(typeof raw.vacatingSessionId === 'string' && raw.vacatingSessionId !== '' ? { vacatingSessionId: raw.vacatingSessionId } : {}),
    ...(raw.restartReason === 'update' ? { restartReason: 'update' as const } : {}),
  }
  return { admitRequest, waitForSeatMs }
}

async function answerSessionAdmit(deps: DepsWith<'concourseAdmit'>, sock: net.Socket, requestedOp: string | undefined, { admitRequest, waitForSeatMs }: Exclude<ReturnType<typeof readSessionAdmit>, void>): Promise<void> {
  type AdmitResult = Awaited<ReturnType<DepsWith<'concourseAdmit'>['concourseAdmit']>>
  let last: AdmitResult | undefined
  const r: AdmitResult = await pollUntil(
    async () => {
      const next = await deps.concourseAdmit(admitRequest)
      last = next
      if (next.ok || next.code !== 'runtime-ceiling' || waitForSeatMs <= 0 || sock.destroyed) return next
      return undefined
    },
    left => Math.min(1000, Math.max(50, left)),
    waitForSeatMs,
    () => last!,
  )
  if (!r.ok) {
    const waited = waitForSeatMs > 0 && r.code === 'runtime-ceiling' ? ` — no seat freed in ${Math.round(waitForSeatMs / 1000)} s` : ''
    const refusal = pickDefined(r, ADMIT_REFUSAL_WIRE_KEYS)
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: `${r.error}${waited}`, refusal: r.code, ...(refusal.moves !== undefined ? { moves: [...refusal.moves] } : {}) })
  }
  return answer(sock, {
    ok: true,
    op: echoAliasedOp(requestedOp, SESSION_VERBS.sessionAdmit.daemon),
    workerId: r.runnerId,
    ...pickDefined(r, ADMIT_WIRE_KEYS),
  })
}

function readConcourseWithdraw(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.concourseWithdraw) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const clientMessageId = String(raw.clientMessageId ?? '')
  if (!clientMessageId) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'concourseWithdraw requires { clientMessageId }' })
  }
  return { clientMessageId }
}

async function answerConcourseWithdraw(deps: DepsWith<'concourseWithdraw'>, sock: net.Socket, { clientMessageId }: Exclude<ReturnType<typeof readConcourseWithdraw>, void>): Promise<void> {
  const withdrawn = await deps.concourseWithdraw(clientMessageId)
  return answer(sock, { ok: true, op: SESSION_VERBS.concourseWithdraw.daemon.op, withdrawn })
}

function readConcourseWarm(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.concourseWarm) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const warmWorkspaceDir = String(raw.workspaceDir ?? '')
  if (!warmWorkspaceDir) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'concourseWarm requires { workspaceDir }' })
  }
  let warmKit: SessionKitV1 | undefined
  if (raw.kit !== undefined) {
    const verdict = validateSessionKit(raw.kit)
    if (!verdict.ok) return answer(sock, { ok: false, code: 'EUNKNOWN', error: `kit refused — ${verdict.reason}` })
    warmKit = verdict.kit
  }
  return { warmWorkspaceDir, warmKit }
}

async function answerConcourseWarm(deps: DepsWith<'concourseWarm'>, sock: net.Socket, raw: ControlRequestRaw, { warmWorkspaceDir, warmKit }: Exclude<ReturnType<typeof readConcourseWarm>, void>): Promise<void> {
  const warm = await deps.concourseWarm({
    workspaceDir: warmWorkspaceDir,
    ...(typeof raw.retiring === 'string' && raw.retiring !== '' ? { retiring: raw.retiring } : {}),
    ...(raw.runnerOptionsPresent === true ? { bootCarriesRunnerOptions: true } : {}),
    ...(warmKit !== undefined ? { kit: warmKit } : {}),
    ...(raw.bypassConsent === true ? { bypassConsent: true } : {}),
  })
  return answer(sock, { ok: true, op: SESSION_VERBS.concourseWarm.daemon.op, ...pickDefined(warm, WARM_WIRE_KEYS) })
}

function readSessionDispatch(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.concourseDispatch) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const clientMessageId = String(raw.clientMessageId ?? '')
  const prompt = String(raw.prompt ?? '')
  const workspaceDir = String(raw.workspaceDir ?? '')
  const targetSessionId = typeof raw.targetSessionId === 'string' && raw.targetSessionId ? raw.targetSessionId : undefined
  if (raw.origin !== undefined && isScreenCommandOrigin(raw.origin) && targetSessionId === undefined) {
    return answer(sock, { ok: false, code: 'EREFUSED', error: 'A screen command\'s meta row requires an existing target session' })
  }
  if (raw.origin !== undefined && !isScreenCommandOrigin(raw.origin) && (!isOutsideReportOrigin(raw.origin) || targetSessionId === undefined)) {
    return answer(sock, { ok: false, code: 'EREFUSED', error: 'An outside report requires a sender and an existing target session' })
  }
  if (!clientMessageId || !prompt || (!workspaceDir && targetSessionId === undefined)) {
    return answer(sock, { ok: false, code: 'EREFUSED', error: 'sessionDispatch requires { clientMessageId, prompt, workspaceDir } (workspaceDir optional with targetSessionId)' })
  }
  const isolation =
    raw.isolation === 'exclusive' || raw.isolation === 'worktree-isolated' || raw.isolation === 'read-only'
      ? raw.isolation
      : undefined
  if (raw.isolation !== undefined && isolation === undefined) {
    return answer(sock, {
      ok: false,
      code: 'EREFUSED',
      error: `unknown isolation '${String(raw.isolation)}' — the closed vocabulary is exclusive | worktree-isolated | read-only`,
    })
  }
  if (raw.runnerArgv !== undefined) {
    const refusal = refuseRunnerArgv(raw.runnerArgv)
    if (refusal !== null) return answer(sock, { ok: false, code: 'EREFUSED', error: `runnerArgv refused — ${refusal}` })
  }
  if (raw.kitPreset !== undefined && (typeof raw.kitPreset !== 'string' || raw.kitPreset === '')) {
    return answer(sock, { ok: false, code: 'EREFUSED', error: 'kitPreset must be a saved preset name (a non-empty string)' })
  }
  const named = requestedModel(raw)
  if (named.conflict !== undefined) {
    return answer(sock, { ok: false, code: 'EREFUSED', error: `${named.conflict}; nothing was dispatched` })
  }
  return { clientMessageId, prompt, workspaceDir, targetSessionId, isolation, named } as const
}

async function answerSessionDispatch(deps: DepsWith<'concourseDispatch'>, sock: net.Socket, raw: ControlRequestRaw, requestedOp: string | undefined, { clientMessageId, prompt, workspaceDir, targetSessionId, isolation, named }: Exclude<ReturnType<typeof readSessionDispatch>, void>, phone?: KeeperEpoch): Promise<void> {
  const attempt = await deps.concourseDispatch({
    clientMessageId,
    prompt,
    workspaceDir,
    ...(isolation !== undefined ? { isolation } : {}),
    ...(named.model !== undefined ? { modelKey: named.model } : {}),
    ...(typeof raw.effort === 'string' && raw.effort ? { effort: raw.effort } : {}),
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title } : {}),
    ...(typeof raw.agentName === 'string' && raw.agentName ? { agentName: raw.agentName } : {}),
    ...(raw.seatsMax === 1 || raw.seatsMax === 2 ? { seatsMax: raw.seatsMax } : {}),
    ...(typeof raw.resumeSessionId === 'string' && raw.resumeSessionId ? { resumeSessionId: raw.resumeSessionId } : {}),
    ...(typeof raw.by === 'string' && raw.by ? { by: raw.by } : {}),
    ...(typeof raw.permissionMode === 'string' && raw.permissionMode ? { permissionMode: raw.permissionMode } : {}),
    ...(Array.isArray(raw.runnerArgv) && raw.runnerArgv.length > 0 ? { runnerArgv: raw.runnerArgv as string[] } : {}),
    ...(targetSessionId !== undefined ? { targetSessionId } : {}),
    ...(isOutsideReportOrigin(raw.origin) || isScreenCommandOrigin(raw.origin) ? { origin: raw.origin } : {}),
    ...(raw.mode === 'bash' || raw.mode === 'prompt' || raw.mode === 'task-notification' ? { mode: raw.mode } : {}),
    ...(raw.mode === 'task-notification' && typeof raw.agentId === 'string' && raw.agentId !== '' ? { agentId: raw.agentId } : {}),
    ...(raw.priority === 'now' || raw.priority === 'next' || raw.priority === 'later' ? { priority: raw.priority } : {}),
    ...(Array.isArray(raw.content) && raw.content.length > 0 ? { content: raw.content } : {}),
    ...(typeof raw.sentAt === 'string' && Number.isFinite(Date.parse(raw.sentAt)) ? { sentAt: raw.sentAt } : {}),
    ...(typeof raw.kitPreset === 'string' && raw.kitPreset !== '' ? { kitPreset: raw.kitPreset } : {}),
  }, phone)
  const r = await (attempt.confirmation ?? attempt)
  if (!r.ok) {
    return answer(sock, {
      ok: false,
      code: r.unconfirmed ? 'EUNCONFIRMED' : 'EREFUSED',
      error: r.error ?? 'dispatch refused',
      refusal: r.replay,
      ...pickDefined(r, DISPATCH_REFUSAL_WIRE_KEYS),
    })
  }
  return answer(sock, {
    ok: true,
    op: echoAliasedOp(requestedOp, SESSION_VERBS.sendWords.daemon),
    workerId: r.runnerId,
    ...pickDefined(r, DISPATCH_WIRE_KEYS),
  })
}

function readSessionControl(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.concourseControl) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const action = isSessionControlAction(raw.action) ? raw.action : undefined
  const sessionId = String(raw.sessionId ?? '')
  const by = String(raw.by ?? '')
  if (action === undefined || !sessionId || !by) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: UNKNOWN_CONTROL_ACTION_ERROR })
  }
  for (const [value, named] of [[raw.model, 'the model id'], [raw.words, 'the typed model'], [raw.replacedDefault, 'the replaced default']] as const) {
    if (typeof value === 'string' && value.length > RUNNER_ARGV_TOKEN_MAX) {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: `${named} is ${value.length} characters, longer than the ${RUNNER_ARGV_TOKEN_MAX} a model id may be` })
    }
  }
  let boardPost: BoardPostRequestV1 | undefined
  if (action === SESSION_VERBS.postBoard.daemon.action) {
    const p = raw.boardPost && typeof raw.boardPost === 'object' && !Array.isArray(raw.boardPost) ? (raw.boardPost as Record<string, unknown>) : undefined
    const channel = p?.channel === 'general' || p?.channel === 'team' || p?.channel === 'whisper' ? p.channel : undefined
    if (channel === undefined || typeof p?.clientOpId !== 'string' || p.clientOpId.length === 0 || p.clientOpId.length > 160 || typeof p.text !== 'string' || p.text.length === 0 || (p.target !== undefined && typeof p.target !== 'string')) {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'board-post requires { boardPost: { clientOpId, channel, target?, text } }' })
    }
    boardPost = { clientOpId: p.clientOpId, channel, ...(typeof p.target === 'string' ? { target: p.target.slice(0, 200) } : {}), text: p.text }
  }
  let companion: { took: number[] } | undefined
  if (action === SESSION_VERBS.screenCompanion.daemon.action) {
    const c = raw.companion && typeof raw.companion === 'object' && !Array.isArray(raw.companion) ? (raw.companion as Record<string, unknown>) : undefined
    const took = c?.took
    if (!Array.isArray(took) || took.length < 1 || took.length > 64 || !took.every(at => typeof at === 'number' && Number.isFinite(at))) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'screen-companion requires { companion: { took: [1 to 64 times] } }' })
    companion = { took: took as number[] }
  }
  let spawnSwitch: { kind: 'subagents' | 'workflows'; on: boolean } | undefined
  if (raw.spawnSwitch !== undefined) {
    const rawSwitch =
      raw.spawnSwitch && typeof raw.spawnSwitch === 'object' && !Array.isArray(raw.spawnSwitch)
        ? (raw.spawnSwitch as Record<string, unknown>)
        : undefined
    const kind = rawSwitch?.kind === 'subagents' || rawSwitch?.kind === 'workflows' ? rawSwitch.kind : undefined
    if (kind === undefined || typeof rawSwitch?.on !== 'boolean') {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'spawnSwitch refused — { kind: subagents|workflows, on: boolean }' })
    }
    spawnSwitch = { kind, on: rawSwitch.on }
  }
  const rawAnswer = raw.answer && typeof raw.answer === 'object' && !Array.isArray(raw.answer) ? (raw.answer as Record<string, unknown>) : undefined
  const answerPayload =
    rawAnswer !== undefined
      ? {
          ...(rawAnswer.updatedInput && typeof rawAnswer.updatedInput === 'object' && !Array.isArray(rawAnswer.updatedInput)
            ? { updatedInput: rawAnswer.updatedInput as Record<string, unknown> }
            : {}),
          ...(Array.isArray(rawAnswer.permissionUpdates) ? { permissionUpdates: rawAnswer.permissionUpdates } : {}),
          ...(typeof rawAnswer.feedback === 'string' ? { feedback: rawAnswer.feedback.slice(0, 4000) } : {}),
          ...(rawAnswer.interrupt === true ? { interrupt: true } : {}),
        }
      : undefined
  let mcpAction: { name: string; action: 'authenticate' | 'reconnect' | 'cancel-auth' } | undefined
  if (action === SESSION_VERBS.mcpAction.daemon.action) {
    const m = raw.mcpAction as Record<string, unknown> | undefined
    if (!m || typeof m.name !== 'string' || m.name.length === 0 || m.name.length > 200 || !['authenticate', 'reconnect', 'cancel-auth'].includes(String(m.action))) {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'mcp-action requires { name, action: authenticate|reconnect|cancel-auth }' })
    }
    mcpAction = { name: m.name, action: m.action as 'authenticate' | 'reconnect' | 'cancel-auth' }
  }
  let mcpServer: string | undefined
  if (action === SESSION_VERBS.mcpTools.daemon.action) {
    if (typeof raw.mcpServer !== 'string' || raw.mcpServer.length === 0 || raw.mcpServer.length > 200) {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'mcp-tools requires { mcpServer }' })
    }
    mcpServer = raw.mcpServer
  }
  let kitEdit: SessionKitEditV1 | undefined
  if (raw.kitEdit !== undefined) {
    const verdict = validateSessionKitEdit(raw.kitEdit)
    if (!verdict.ok) return answer(sock, { ok: false, code: 'EUNKNOWN', error: `kitEdit refused — ${verdict.reason}` })
    kitEdit = verdict.edit
  }
  let scheduleEdit: ScheduleOpRequestV1 | undefined
  if (raw.scheduleEdit !== undefined) {
    const rawSchedule =
      raw.scheduleEdit && typeof raw.scheduleEdit === 'object' && !Array.isArray(raw.scheduleEdit)
        ? (raw.scheduleEdit as Record<string, unknown>)
        : undefined
    const op =
      rawSchedule?.op === 'add' || rawSchedule?.op === 'remove' || rawSchedule?.op === 'pause' || rawSchedule?.op === 'resume'
        ? rawSchedule.op
        : undefined
    if (rawSchedule === undefined || op === undefined) {
      return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'scheduleEdit refused — op must be add|remove|pause|resume' })
    }
    if (op === 'add') {
      const verdict = validateSaturnSubmission(rawSchedule.schedule)
      if (!verdict.ok) return answer(sock, { ok: false, code: 'EUNKNOWN', error: `scheduleEdit refused — ${verdict.reason}` })
      scheduleEdit = { op, schedule: rawSchedule.schedule }
    } else {
      const scheduleId = typeof rawSchedule.scheduleId === 'string' ? rawSchedule.scheduleId : ''
      if (!SATURN_ID_PATTERN.test(scheduleId)) {
        return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'scheduleEdit refused — scheduleId must be eight hex characters' })
      }
      scheduleEdit = { op, scheduleId }
    }
  }
  let terminalApplication: { identity: string; name: string; windowId?: string | null; tty?: string | null } | null | undefined
  if (raw.terminalApplication !== undefined) {
    if (action !== SESSION_VERBS.focus.daemon.action) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'terminalApplication belongs to focus only' })
    const candidate = raw.terminalApplication as { identity?: unknown; name?: unknown; windowId?: unknown; tty?: unknown } | null
    if (candidate === null) terminalApplication = null
    else if (typeof candidate === 'object' && !Array.isArray(candidate) && typeof candidate.identity === 'string' && candidate.identity.length > 0 && candidate.identity.length <= 512 && typeof candidate.name === 'string' && candidate.name.length > 0 && candidate.name.length <= 512) {
      if (candidate.windowId !== undefined && candidate.windowId !== null && (typeof candidate.windowId !== 'string' || candidate.windowId.length === 0 || candidate.windowId.length > 128)) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'terminalApplication.windowId requires a nonempty string of at most 128 characters or null' })
      if (candidate.tty !== undefined && candidate.tty !== null && (typeof candidate.tty !== 'string' || candidate.tty.length > 1024 || !/^\/dev\/[A-Za-z0-9/_]+$/.test(candidate.tty))) return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'terminalApplication.tty requires a terminal device path or null' })
      terminalApplication = { identity: candidate.identity, name: candidate.name, ...(candidate.windowId !== undefined ? { windowId: candidate.windowId as string | null } : {}), ...(candidate.tty !== undefined ? { tty: candidate.tty as string | null } : {}) }
    } else return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'terminalApplication requires nonempty identity and name strings' })
  }
  return { action, sessionId, by, boardPost, companion, spawnSwitch, answerPayload, mcpAction, mcpServer, kitEdit, scheduleEdit, terminalApplication } as const
}

async function answerSessionControl(deps: DepsWith<'concourseControl'>, sock: net.Socket, raw: ControlRequestRaw, requestedOp: string | undefined, { action, sessionId, by, boardPost, companion, spawnSwitch, answerPayload, mcpAction, mcpServer, kitEdit, scheduleEdit, terminalApplication }: Exclude<ReturnType<typeof readSessionControl>, void>): Promise<void> {
  const r = await deps.concourseControl({
    action,
    sessionId,
    by,
    ...(typeof raw.agentId === 'string' && raw.agentId ? { agentId: raw.agentId.slice(0, 128) } : {}),
    ...(typeof raw.note === 'string' && raw.note ? { note: raw.note.slice(0, 4000) } : {}),
    ...(typeof raw.reason === 'string' && raw.reason ? { reason: raw.reason } : {}),
    ...(raw.hard === true ? { hard: true } : {}),
    ...(typeof raw.turnId === 'string' && raw.turnId ? { turnId: raw.turnId.slice(0, 128) } : {}),
    ...(typeof raw.requestId === 'string' && raw.requestId ? { requestId: raw.requestId.slice(0, 128) } : {}),
    ...(typeof raw.allow === 'boolean' ? { allow: raw.allow } : {}),
    ...(answerPayload !== undefined ? { answer: answerPayload } : {}),
    ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
    ...(typeof raw.words === 'string' && raw.words ? { words: raw.words } : {}),
    ...(typeof raw.replacedDefault === 'string' && raw.replacedDefault ? { replacedDefault: raw.replacedDefault } : {}),
    ...(typeof raw.effort === 'string' && raw.effort ? { effort: raw.effort.slice(0, 32) } : {}),
    ...(typeof raw.mode === 'string' && raw.mode ? { mode: raw.mode.slice(0, 64) } : {}),
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title.slice(0, 200) } : {}),
    ...(raw.titleSource === 'operator' || raw.titleSource === 'minted' ? { titleSource: raw.titleSource } : {}),
    ...(kitEdit !== undefined ? { kitEdit } : {}),
    ...(mcpAction !== undefined ? { mcpAction } : {}),
    ...(mcpServer !== undefined ? { mcpServer } : {}),
    ...(scheduleEdit !== undefined ? { scheduleEdit } : {}),
    ...(spawnSwitch !== undefined ? { spawnSwitch } : {}),
    ...(terminalApplication !== undefined ? { terminalApplication } : {}),
    ...(typeof raw.clientOpId === 'string' && raw.clientOpId ? { clientOpId: raw.clientOpId.slice(0, 128) } : {}),
    ...(typeof raw.mintedAtMs === 'number' && Number.isFinite(raw.mintedAtMs) ? { mintedAtMs: raw.mintedAtMs } : {}),
    ...(typeof raw.clientMessageId === 'string' && raw.clientMessageId ? { clientMessageId: raw.clientMessageId.slice(0, 128) } : {}),
    ...(typeof raw.paused === 'boolean' ? { paused: raw.paused } : {}),
    ...(boardPost !== undefined ? { boardPost } : {}),
    ...(companion !== undefined ? { companion } : {}),
  })
  return answer(sock, { ok: true, op: echoAliasedOp(requestedOp, SESSION_VERBS.sessionControl.daemon), ...pickDefined(r, CONTROL_WIRE_KEYS) })
}

function readSessionRewind(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw) {
  if (!deps.sessionRewind) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const sessionId = String(raw.sessionId ?? '')
  const by = String(raw.by ?? '')
  const mode = raw.mode === 'code' || raw.mode === 'conversation' || raw.mode === 'both' ? raw.mode : undefined
  const userMessageId = typeof raw.userMessageId === 'string' ? raw.userMessageId.slice(0, 128) : ''
  if (!sessionId || !by || mode === undefined || !userMessageId) {
    return answer(sock, {
      ok: false,
      code: 'EUNKNOWN',
      error: 'sessionRewind requires { sessionId, by, mode: code|conversation|both, userMessageId }',
    })
  }
  return { sessionId, by, mode, userMessageId } as const
}

async function answerSessionRewind(deps: DepsWith<'sessionRewind'>, sock: net.Socket, raw: ControlRequestRaw, { sessionId, by, mode, userMessageId }: Exclude<ReturnType<typeof readSessionRewind>, void>): Promise<void> {
  const r = await deps.sessionRewind({
    sessionId,
    by,
    mode,
    userMessageId,
    ...(raw.dryRun === true ? { dryRun: true } : {}),
  })
  return answer(sock, { ok: true, op: SESSION_VERBS.rewind.daemon.op, ...r })
}

function answerSessionRelease(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw, requestedOp: string | undefined): void {
  if (!deps.concourseRelease) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon does not host the Session Manager' })
  }
  const runnerId = String(raw.runnerId ?? raw.workerId ?? '')
  if (!runnerId) {
    return answer(sock, { ok: false, code: 'EUNKNOWN', error: 'sessionRelease requires { runnerId }' })
  }
  const r = deps.concourseRelease(runnerId)
  return answer(sock, { ok: true, op: echoAliasedOp(requestedOp, SESSION_VERBS.sessionRelease.daemon), ...pickDefined(r, RELEASE_WIRE_KEYS) })
}

function answerRestartWhenIdle(deps: ControlServerDeps, sock: net.Socket, raw: ControlRequestRaw): void {
  if (!deps.restartWhenIdle) {
    return answer(sock, { ok: false, code: 'ENOTSUP', error: 'this daemon cannot restart itself' })
  }
  const by = typeof raw.by === 'string' && raw.by !== '' ? raw.by.slice(0, 64) : 'client'
  const r = deps.restartWhenIdle(by)
  return answer(sock, {
    ok: true,
    op: SESSION_VERBS.restartWhenIdle.daemon.op,
    state: r.state,
    live: r.live,
    ...(r.detail !== undefined ? { detail: r.detail } : {}),
  })
}
