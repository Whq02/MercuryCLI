import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { daemonHomeStands, publishInDaemonHome } from '../control/daemonHome.js'
import { join } from 'node:path'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { noteSessionAsking } from './sessionStateHooks.js'
import { armInactivityDeadline, formatLimit, type InactivityDeadline } from '../../platform/async/deadline.js'
import { askExpiredCause, askLimitMs, isAskExpiredCause, unansweredAskRefusal } from '../../permissions/rules/askClock.js'
import { askBoardQuestion } from '../../permissions/rules/askWords.js'
import { recordSettledObligation, resolveObligationByRef, upsertObligation } from '../../crew/crewmates/obligations.js'
import {
  publishSessionAsks,
  readSessionAsks,
  sessionAsksDir,
  type SessionAskProjectionV1,
  type SessionAskSettlementV1,
  type SessionCloudSeatAskProjectionV1,
} from '../../engine/connector/seatProjections.js'
import { CLOUD_SEAT_NO_SCREEN_REFUSAL } from '../../commands/cloud/seatAsk.js'
import type { PermissionUpdate } from '../../permissions/rules/permissions.js'
import type { CloudSeatAskParams, CloudSeatAskResult, PermissionAnswer, PermissionRequestParams } from '../runner-wire/methods.js'
import { ASK_LEFT_BY_NOBODY, ASK_LEFT_BY_TIMEOUT } from '../runner-wire/sessionVerbs.js'
import { UUID_REGEX } from '../../platform/primitives/uuid.js'
import type { HeldAsk } from '../runner-link/runnerConnection.js'
import {
  DENIAL_WORKAROUND_GUIDANCE,
  REJECT_MESSAGE,
  REJECT_MESSAGE_WITH_REASON_PREFIX,
  UNANSWERED_ASK_REJECT_MESSAGE,
} from '../../engine/message-shapes/rejectionText.js'
import {
  decodeDecisionReasonFromWire,
  type DecisionReasonWireV1,
} from '../../permissions/rules/decisionReasonWire.js'
import { clientPresenceVerdict, whenClientPresenceIsKnown } from '../control/clientPresence.js'
import { daemonDir, daemonStatePath } from '../control/controlSocket.js'
import { nextLiveCockpitOwner, readSessionWorkers } from '../concourse-workers/concourseWorkers.js'
import { heldByThePhone } from '../concourse-workers/windowHold.js'
import { initGitRepository } from '../concourse-workers/concourseWorktrees.js'
import { isProcessAlive } from '../control/ownerWatch.js'
import { countEntriesBounded, entryCountWords, gitInitRefusal, type GitInitRefusal } from '../../platform/files/projectBoundary.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import type { HolderThatLeft } from '../../engine/message-shapes/turnCut.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'

function gitInitAsksPath(): string {
  return join(daemonDir(), 'git-init-asks.json')
}

function readGitInitAsksToRewrite(): Record<string, string> | null {
  try {
    readFileSync(gitInitAsksPath())
  } catch (error) {
    if (!isENOENT(error)) {
      logForDebugging(`[daemon] the git-init asks at ${gitInitAsksPath()} could not be read (${errorMessage(error)}), so they are not written over`)
      return null
    }
  }
  return readGitInitAsks()
}

function readGitInitAsks(): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(gitInitAsksPath(), 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string' && k.startsWith('git-init:')) out[k] = v
    }
    return out
  } catch (error) {
    passedOver(error)
    return {}
  }
}

function writeGitInitAsks(map: Record<string, string>): void {
  try {
    if (!daemonHomeStands('the git-init asks')) return
    publishInDaemonHome('the git-init asks', gitInitAsksPath(), JSON.stringify(map))
  } catch (err) {
    logForDebugging(`[daemon] git-init ask sidecar write failed: ${err}`)
  }
}

function findGitInitFolderByRef(requestId: string): string | undefined {
  return readGitInitAsks()[requestId]
}

function expiredAskDenialMessage(toolName: string, limitMs: number, cause: 'expired' | 'evicted'): string {
  if (cause === 'expired') return unansweredAskRefusal(toolName, limitMs)
  return `Permission to use ${toolName} has been denied: the permission ask was dropped unanswered because the switchboard's parked-ask table was full. ${DENIAL_WORKAROUND_GUIDANCE}`
}

const NO_CLIENT_ATTACHED_CAUSE = 'no operator client is attached to the switchboard'

export type OperatorClientPresence = 'attached' | 'absent' | 'unknown'

function operatorClientPresence(dir?: string, now: number = Date.now()): OperatorClientPresence {
  const beat = clientPresenceVerdict(now)
  if (beat === 'attached') return 'attached'
  let record: { ownerPid?: unknown } | null
  try {
    record = JSON.parse(readFileSync(daemonStatePath(), 'utf8')) as { ownerPid?: unknown } | null
  } catch (error) {
    passedOver(error)
    return 'unknown'
  }
  if (record === null || typeof record !== 'object') return 'unknown'
  if (typeof record.ownerPid === 'number' && isProcessAlive(record.ownerPid)) return 'attached'
  if (nextLiveCockpitOwner(null, dir) !== undefined) return 'attached'
  return beat
}

function unattendedAskDenialMessage(toolName: string): string {
  return UNANSWERED_ASK_REJECT_MESSAGE(toolName, NO_CLIENT_ATTACHED_CAUSE)
}

interface PendingAsk {
  workerId: string
  sessionId: string
  workspaceId: string
  toolName: string
  input: Record<string, unknown>
  toolUseId?: string
  agentId?: string
  suggestions?: PermissionUpdate[]
  blockedPath?: string
  cwd?: string
  decisionReason?: string
  decisionReasonDetail?: DecisionReasonWireV1
  description?: string
  obligationId?: string
  obligationLanded?: Promise<string | undefined>
  askedAt?: number
  limitMs?: number
  deadline?: InactivityDeadline
  settle?: (answer: PermissionAnswer) => void
  local?: 'git-init'
  heldUnknown?: true
  named?: true
  virtual?: true
}

interface PendingCloudSeatAsk {
  workerId: string
  sessionId: string
  askedAt: number
  card: CloudSeatAskParams['card']
  resolve: (result: CloudSeatAskResult) => void
  cleanup: () => void
  heldUnknown?: true
}

const pending = new Map<string, PendingAsk>()
const pendingCloudSeat = new Map<string, PendingCloudSeatAsk>()
const retired = new Map<string, string>()
const gitOfferGeneration = new Map<string, number>()
const gitOfferSettlements = new Map<string, Promise<void>>()

function generationOfGitOffer(requestId: string): number {
  return gitOfferGeneration.get(requestId) ?? 0
}

function holdGitOffer(requestId: string, ask: PendingAsk): void {
  gitOfferGeneration.set(requestId, generationOfGitOffer(requestId) + 1)
  pending.set(requestId, ask)
}
const MAX_RETIRED = 200
const SETTLEMENTS_KEPT = 16

export const RUNNER_RESTARTED_ASK_CAUSE = "the session's runner restarted before this ask was answered — nothing was run"

export function holderLeftAskCause(left: HolderThatLeft): string {
  return `${left.words} before this ask was answered — nothing was run`
}

function rememberRetired(requestId: string, cause: string): void {
  retired.delete(requestId)
  retired.set(requestId, cause)
  while (retired.size > MAX_RETIRED) {
    const oldest = retired.keys().next().value
    if (oldest === undefined) break
    retired.delete(oldest)
  }
}

export function retireWorkerAsks(short: string, cause: string, dir?: string): string[] {
  const retiredIds: string[] = []
  const sessions = new Map<string, SessionAskSettlementV1[]>()
  const leftOf = (sessionId: string): SessionAskSettlementV1[] => {
    const left = sessions.get(sessionId) ?? []
    sessions.set(sessionId, left)
    return left
  }
  for (const [requestId, ask] of pending) {
    if (ask.local !== undefined || ask.workerId !== short) continue
    pending.delete(requestId)
    ask.deadline?.cancel()
    rememberRetired(requestId, cause)
    leftOf(ask.sessionId).push({ requestId, how: 'withdrawn', at: Date.now() })
    retiredIds.push(requestId)
    console.error(`[daemon] permission ask ${requestId} (${ask.toolName} for ${short}) withdrawn — ${cause}`)
    void settleAskObligation(ask, { kind: 'withdrawn', by: `daemon: ${cause}` })
  }
  for (const [requestId, ask] of pendingCloudSeat) {
    if (ask.workerId !== short) continue
    pendingCloudSeat.delete(requestId)
    ask.cleanup()
    leftOf(ask.sessionId)
    ask.resolve({ outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
  }
  for (const [sessionId, left] of sessions) publishAsksFor(sessionId, dir, left)
  return retiredIds
}

function settleAskObligation(ask: PendingAsk, outcome: { kind: 'withdrawn' | 'answered'; by: string }, stillDue?: () => boolean): Promise<void> {
  const landed = ask.obligationLanded ?? Promise.resolve(ask.obligationId)
  return landed
    .then(async obligationId => {
      if (obligationId === undefined) return
      const o = await import('../../crew/crewmates/obligations.js')
      await o.resolveObligation(obligationId, { ...outcome, scope: 'switchboard', ...(stillDue !== undefined ? { stillDue } : {}) } as Parameters<typeof o.resolveObligation>[1])
    })
    .catch(err => logForDebugging(`[daemon] permission-ask obligation settle failed: ${err}`))
}
const MAX_PENDING = 200

export function sessionsWithNamedAsks(): Set<string> {
  const sessions = new Set<string>()
  for (const ask of pending.values()) if (ask.named) sessions.add(ask.sessionId)
  return sessions
}

export function withdrawAsksNoRunnerHolds(heldByAnEarlierDaemon: (sessionId: string) => boolean, dir?: string): string[] {
  const named: string[] = []
  let names: string[]
  try {
    names = readdirSync(sessionAsksDir(dir))
  } catch (error) {
    passedOver(error)
    return named
  }
  for (const name of names) {
    const shown = readSessionAsks(name.replace(/\.json$/, ''), dir)
    if (shown === null || shown.asks.length + (shown.cloudSeatAsks?.length ?? 0) === 0 || heldByAnEarlierDaemon(shown.sessionId)) continue
    if (shown.asks.some(ask => ask.named)) named.push(shown.sessionId)
    publishAsksFor(shown.sessionId, dir)
  }
  return named
}

function publishAsksFor(sessionId: string, dir?: string, left: readonly SessionAskSettlementV1[] = []): void {
  if (sessionId.startsWith('folder:')) return
  const asks: SessionAskProjectionV1[] = []
  for (const [requestId, a] of pending) {
    if (a.local !== undefined || a.sessionId !== sessionId) continue
    asks.push({
      requestId,
      toolUseId: a.toolUseId ?? requestId,
      toolName: a.toolName,
      input: a.input,
      ...(a.suggestions !== undefined ? { suggestions: a.suggestions } : {}),
      ...(a.blockedPath !== undefined ? { blockedPath: a.blockedPath } : {}),
      ...(a.cwd !== undefined ? { cwd: a.cwd } : {}),
      ...(a.decisionReason !== undefined ? { decisionReason: a.decisionReason } : {}),
      ...(a.decisionReasonDetail !== undefined ? { decisionReasonDetail: a.decisionReasonDetail } : {}),
      ...(a.description !== undefined ? { description: a.description } : {}),
      ...(a.agentId !== undefined ? { agentId: a.agentId } : {}),
      askedAt: a.askedAt ?? Date.now(),
      ...(a.agentId !== undefined && a.limitMs !== undefined && a.limitMs > 0 ? { limitMs: a.limitMs } : {}),
      ...(a.named === true ? { named: true as const } : {}),
      ...(a.virtual === true ? { virtual: true as const } : {}),
    })
  }
  const cloudSeatAsks: SessionCloudSeatAskProjectionV1[] = []
  for (const [requestId, ask] of pendingCloudSeat) {
    if (ask.sessionId !== sessionId) continue
    cloudSeatAsks.push({
      requestId,
      askedAt: ask.askedAt,
      card: {
        title: ask.card.title,
        subtitle: ask.card.subtitle,
        lines: [...ask.card.lines],
        yesLabel: ask.card.yesLabel,
        cancelLabel: ask.card.cancelLabel,
        legend: ask.card.legend,
      },
    })
  }
  const settled = [...(readSessionAsks(sessionId, dir)?.settled ?? []), ...left].slice(-SETTLEMENTS_KEPT)
  try {
    publishSessionAsks({ schema: 1, sessionId, asks, ...(cloudSeatAsks.length > 0 ? { cloudSeatAsks } : {}), ...(settled.length > 0 ? { settled } : {}) }, dir)
  } catch (err) {
    logForDebugging(`[daemon] session asks publish failed for ${sessionId}: ${err}`)
  }
  noteSessionAsking(sessionId, asks.length > 0 || cloudSeatAsks.length > 0, readSessionWorkers(dir))
}

export interface SeatAskAnswerV1 {
  updatedInput?: Record<string, unknown>
  permissionUpdates?: PermissionUpdate[]
  feedback?: string
  interrupt?: boolean
}

function settleUnanswered(
  requestId: string,
  ask: PendingAsk,
  cause: 'expired' | 'evicted',
  limitMs: number,
): void {
  pending.delete(requestId)
  ask.deadline?.cancel()
  publishAsksFor(ask.sessionId, undefined, [{ requestId, how: 'expired', at: Date.now() }])
  ask.settle?.({ outcome: 'deny', message: expiredAskDenialMessage(ask.toolName, limitMs, cause), by: cause === 'expired' ? ASK_LEFT_BY_TIMEOUT : ASK_LEFT_BY_NOBODY })
  const waited = ask.askedAt !== undefined ? formatLimit(Date.now() - ask.askedAt) : 'an unknown time'
  console.error(`[daemon] permission ask ${requestId} (${ask.toolName} for ${ask.workerId}) ${cause} after ${waited} — the runner was told`)
  void settleAskObligation(ask, {
    kind: 'withdrawn',
    by: cause === 'expired' ? `daemon: ${askExpiredCause(limitMs)}` : 'daemon: dropped unanswered (parked-ask table full)',
  })
}

function denyUnattended(
  requestId: string,
  short: string,
  rec: { sessionId: string; workspaceId: string; title?: string },
  toolName: string,
): PermissionAnswer {
  console.error(`[daemon] permission ask ${requestId} (${toolName} for ${short}) denied at once — ${NO_CLIENT_ATTACHED_CAUSE}`)
  void recordSettledObligation({
    ref: `permission:${requestId}`,
    sessionId: rec.sessionId,
    question: `"${rec.title ?? short}" asked to run ${toolName} — denied at once: ${NO_CLIENT_ATTACHED_CAUSE}`,
    owner: 'operator',
    scope: 'switchboard',
    settlement: { kind: 'withdrawn', by: `daemon: denied at once — ${NO_CLIENT_ATTACHED_CAUSE}` },
  }).catch(err => {
    logForDebugging(`[daemon] unattended-ask receipt write failed: ${err}`)
  })
  return { outcome: 'deny', message: unattendedAskDenialMessage(toolName), by: ASK_LEFT_BY_NOBODY }
}

function judgeAsksHeldUnknown(verdict: OperatorClientPresence, dir?: string): boolean {
  if (verdict === 'unknown') return false
  const workers = readSessionWorkers(dir)
  const sessions = new Map<string, SessionAskSettlementV1[]>()
  const leftOf = (sessionId: string): SessionAskSettlementV1[] => {
    const left = sessions.get(sessionId) ?? []
    sessions.set(sessionId, left)
    return left
  }
  for (const [requestId, ask] of pending) {
    if (ask.heldUnknown !== true) continue
    delete ask.heldUnknown
    const rec = workers[ask.workerId]
    if (verdict === 'attached' || (rec !== undefined && heldByThePhone(rec))) continue
    pending.delete(requestId)
    ask.deadline?.cancel()
    console.error(`[daemon] permission ask ${requestId} (${ask.toolName} for ${ask.workerId}) denied — ${NO_CLIENT_ATTACHED_CAUSE}, known only after it was asked`)
    ask.settle?.({ outcome: 'deny', message: unattendedAskDenialMessage(ask.toolName), by: ASK_LEFT_BY_NOBODY })
    void settleAskObligation(ask, { kind: 'withdrawn', by: `daemon: denied — ${NO_CLIENT_ATTACHED_CAUSE}` })
    leftOf(ask.sessionId).push({ requestId, how: 'withdrawn', at: Date.now() })
  }
  for (const [requestId, ask] of pendingCloudSeat) {
    if (ask.heldUnknown !== true) continue
    delete ask.heldUnknown
    if (verdict === 'attached') continue
    pendingCloudSeat.delete(requestId)
    ask.cleanup()
    leftOf(ask.sessionId)
    ask.resolve({ outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
  }
  for (const [sessionId, left] of sessions) publishAsksFor(sessionId, dir, left)
  return true
}

const NO_SEAT_OWNER_CAUSE = 'no operator holds this seat'

const answered = (answer: PermissionAnswer): HeldAsk => ({ answer: Promise.resolve(answer), withdraw: () => {} })

export function holdWorkerAsk(
  short: string,
  params: PermissionRequestParams,
  dir?: string,
  expiryMs?: number,
  presence: (dir?: string, now?: number) => OperatorClientPresence = operatorClientPresence,
): HeldAsk {
  const toolName = params.tool_name
  if (!short.startsWith('concourse-w')) {
    console.error(`[daemon] permission ask (${toolName} for ${short}) denied at once — ${NO_SEAT_OWNER_CAUSE}`)
    return answered({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(toolName, NO_SEAT_OWNER_CAUSE), by: ASK_LEFT_BY_NOBODY })
  }
  const rec = readSessionWorkers(dir)[short]
  if (!rec || rec.endedAt !== undefined) {
    return answered({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(toolName, 'the session this seat served has ended'), by: ASK_LEFT_BY_NOBODY })
  }
  const named = params.request_id
  if (named !== undefined && (!UUID_REGEX.test(named) || pending.has(named))) {
    const cause = pending.has(named) ? `another ask already stands under the id ${named}` : `its id ${named.slice(0, 40)} is not an ask id`
    console.error(`[daemon] permission ask (${toolName} for ${short}) refused at once — ${cause}`)
    return answered({ outcome: 'deny', message: UNANSWERED_ASK_REJECT_MESSAGE(toolName, cause), by: ASK_LEFT_BY_NOBODY })
  }
  const requestId = named ?? randomUUID()
  const stood = heldByThePhone(rec) ? 'held' : presence(dir)
  if (stood === 'absent') return answered(denyUnattended(requestId, short, rec, toolName))
  if (pending.size >= MAX_PENDING) {
    for (const [oldestId, oldest] of pending) {
      if (oldest.local !== undefined) continue
      settleUnanswered(oldestId, oldest, 'evicted', oldest.limitMs ?? 0)
      break
    }
  }
  const askMode = params.mode !== undefined ? params.mode : rec.permissionMode
  const limitMs = expiryMs ?? askLimitMs({ mode: askMode, crewmate: true, kind: rec.kind ?? 'headless' })
  const input = params.input
  const suggestions = params.suggestions as PermissionUpdate[] | undefined
  const ask: PendingAsk = {
    workerId: short,
    sessionId: rec.sessionId,
    workspaceId: rec.workspaceId,
    toolName,
    input,
    toolUseId: params.tool_use_id,
    ...(params.agent_id !== undefined && params.agent_id !== '' ? { agentId: params.agent_id } : {}),
    ...(suggestions !== undefined && suggestions.length > 0 ? { suggestions } : {}),
    ...(params.blocked_path !== undefined ? { blockedPath: params.blocked_path } : {}),
    ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
    ...(params.reason !== undefined ? { decisionReason: params.reason } : {}),
    ...(decodeDecisionReasonFromWire(params.reason_detail) !== undefined
      ? { decisionReasonDetail: params.reason_detail as DecisionReasonWireV1 }
      : {}),
    ...(params.description !== undefined ? { description: params.description } : {}),
    askedAt: Date.now(),
    limitMs,
    ...(stood === 'unknown' ? { heldUnknown: true as const } : {}),
    ...(named !== undefined ? { named: true as const } : {}),
    ...(params.virtual === true ? { virtual: true as const } : {}),
  }
  const answer = new Promise<PermissionAnswer>(resolve => {
    ask.settle = resolve
  })
  pending.set(requestId, ask)
  publishAsksFor(rec.sessionId, dir)
  if (ask.agentId !== undefined) {
    ask.deadline = armInactivityDeadline({
      seam: `permission ask ${requestId} (${toolName} for ${short})`,
      limitMs,
      onExpire: () => {
        if (pending.get(requestId) !== ask) return
        settleUnanswered(requestId, ask, 'expired', limitMs)
      },
    })
  }
  ask.obligationLanded = upsertObligation({
    ref: `permission:${requestId}`,
    sessionId: rec.sessionId,
    question: askBoardQuestion(rec.title ?? short, toolName),
    owner: 'operator',
    scope: 'switchboard',
  })
    .then(res => {
      ask.obligationId = res.obligationId
      return res.obligationId
    })
    .catch(err => {
      logForDebugging(`[daemon] permission-ask obligation write failed: ${err}`)
      return undefined
    })
  if (stood === 'unknown') whenClientPresenceIsKnown(now => judgeAsksHeldUnknown(presence(dir, now), dir))
  return { answer, withdraw: cause => onWorkerAskWithdrawn(requestId, dir, cause) }
}

export function mintGitInitAsk(folder: string): { requestId: string } | { refused: GitInitRefusal } {
  const refusal = gitInitRefusal(folder)
  if (refusal !== null) {
    logForDebugging(`[daemon] git-init ask not minted for ${folder}: ${refusal.words}`)
    return { refused: refusal }
  }
  for (const [id, a] of pending) {
    if (a.local === 'git-init' && a.workspaceId === folder) return { requestId: id }
  }
  const requestId = `git-init:${createHash('sha1').update(folder).digest('hex').slice(0, 12)}`
  const held = readGitInitAsksToRewrite()
  if (held !== null) writeGitInitAsks({ ...held, [requestId]: folder })
  if (pending.size >= MAX_PENDING) {
    for (const [oldestId, oldest] of pending) {
      if (oldest.local !== undefined) continue
      settleUnanswered(oldestId, oldest, 'evicted', oldest.limitMs ?? 0)
      break
    }
  }
  const ask: PendingAsk = {
    workerId: '',
    sessionId: `folder:${folder}`,
    workspaceId: folder,
    toolName: 'git init',
    input: {},
    local: 'git-init',
  }
  holdGitOffer(requestId, ask)
  const entries = entryCountWords(countEntriesBounded(folder))
  ask.obligationLanded = upsertObligation({
    ref: `permission:${requestId}`,
    sessionId: ask.sessionId,
    question: `this folder has no git — start one in ${folder} (${entries}) so sessions can fork it?`,
    owner: 'operator',
    scope: 'switchboard',
  })
    .then(res => {
      ask.obligationId = res.obligationId
      return res.obligationId
    })
    .catch(err => {
      logForDebugging(`[daemon] git-init ask obligation write failed: ${err}`)
      return undefined
    })
  return { requestId }
}

export function mintGitRefusedReceipt(clientMessageId: string, folder: string, refusal: GitInitRefusal): void {
  void upsertObligation({
    ref: `git-refused:${clientMessageId}`,
    sessionId: `dispatch:${clientMessageId}`,
    question: `no git offer for ${folder} — ${refusal.words} · kept without git: the launch waits until the folder frees`,
    owner: 'operator',
    scope: 'switchboard',
  }).catch(err => logForDebugging(`[daemon] git-refused receipt write failed: ${err}`))
}

function settleGitOffer(requestId: string, outcome: { kind: 'withdrawn' | 'answered'; by: string }, ask?: PendingAsk): void {
  const generation = generationOfGitOffer(requestId)
  const stillDue = (): boolean => generationOfGitOffer(requestId) === generation
  const settle = (): Promise<unknown> =>
    ask?.obligationLanded !== undefined
      ? settleAskObligation(ask, outcome, stillDue)
      : resolveObligationByRef(`permission:${requestId}`, { ...outcome, scope: 'switchboard', stillDue })
  const settled = (gitOfferSettlements.get(requestId) ?? Promise.resolve()).then(settle).then(
    () => undefined,
    err => logForDebugging(`[daemon] git offer ${requestId} obligation settle failed: ${err}`),
  )
  gitOfferSettlements.set(requestId, settled)
  void settled.then(() => {
    if (gitOfferSettlements.get(requestId) === settled) gitOfferSettlements.delete(requestId)
  })
}

function onWorkerAskWithdrawn(requestId: string, dir?: string, cause?: string): void {
  const ask = pending.get(requestId)
  if (!ask || ask.local !== undefined) return
  pending.delete(requestId)
  ask.deadline?.cancel()
  const expired = cause !== undefined && isAskExpiredCause(cause)
  publishAsksFor(ask.sessionId, dir, [{ requestId, how: expired ? 'expired' : 'withdrawn', at: Date.now() }])
  if (expired) {
    const waited = ask.askedAt !== undefined ? formatLimit(Date.now() - ask.askedAt) : 'an unknown time'
    console.error(`[daemon] permission ask ${requestId} (${ask.toolName} for ${ask.workerId}) ${cause} (after ${waited}) — the runner refused it`)
  }
  void settleAskObligation(ask, { kind: 'withdrawn', by: expired ? `the session: ${cause}` : 'daemon: the session moved on (its ask was cancelled)' })
}

export function answerPermissionAsk(
  requestId: string,
  sessionId: string,
  allow: boolean,
  by: string,
  hooks?: {
    onGitReady?: (folder: string) => ReadonlyArray<{ clientMessageId: string; title?: string }>
    onDenyProceed?: (folder: string) => ReadonlyArray<{ clientMessageId: string; title?: string }>
  },
  answer?: SeatAskAnswerV1,
): { outcome: 'applied' | 'refused'; detail?: string } {
  let ask = pending.get(requestId)
  if (!ask && requestId.startsWith('git-init:')) {
    const folder = findGitInitFolderByRef(requestId)
    if (folder !== undefined) {
      ask = {
        workerId: '',
        sessionId: `folder:${folder}`,
        workspaceId: folder,
        toolName: 'git init',
        input: {},
        local: 'git-init',
      }
      holdGitOffer(requestId, ask)
    }
  }
  if (!ask) {
    if (requestId.startsWith('git-init:')) settleGitOffer(requestId, { kind: 'withdrawn', by: 'daemon: no git offer is held under this reference' })
    return { outcome: 'refused', detail: retired.get(requestId) ?? 'unknown or already-answered permission request' }
  }
  if (ask.local === 'git-init') {
    const settleObligation = (): void => settleGitOffer(requestId, { kind: 'answered', by }, ask)
    const dropSidecar = (): void => {
      const map = readGitInitAsksToRewrite()
      if (map !== null && map[requestId] !== undefined) {
        delete map[requestId]
        writeGitInitAsks(map)
      }
    }
    if (!allow) {
      pending.delete(requestId)
      dropSidecar()
      settleObligation()
      const starting = hooks?.onDenyProceed?.(ask.workspaceId) ?? []
      const names = starting
        .map(s => s.title ?? s.clientMessageId)
        .filter(n => n.length > 0)
        .slice(0, 4)
      return {
        outcome: 'applied',
        detail:
          names.length > 0
            ? `kept without git — starting in the folder as it is, alone: ${names.join(', ')}`
            : 'kept without git — the launch stays queued until the folder frees or git lands',
      }
    }
    const r = initGitRepository(ask.workspaceId)
    pending.delete(requestId)
    dropSidecar()
    settleObligation()
    if (!r.ok) return { outcome: 'refused', detail: r.error ?? 'git init failed' }
    const starting = hooks?.onGitReady?.(ask.workspaceId) ?? []
    const names = starting
      .map(s => s.title ?? s.clientMessageId)
      .filter(n => n.length > 0)
      .slice(0, 4)
    return {
      outcome: 'applied',
      detail:
        names.length > 0
          ? `git ready in ${ask.workspaceId} — starting: ${names.join(', ')}`
          : `git ready in ${ask.workspaceId} — the queued launch starts on its own`,
    }
  }
  if (ask.sessionId !== sessionId) return { outcome: 'refused', detail: `permission request ${requestId} belongs to another session, so it was not answered` }
  const updatedInput = answer?.updatedInput
  const updatedPermissions = answer?.permissionUpdates !== undefined && answer.permissionUpdates.length > 0 ? answer.permissionUpdates : undefined
  const feedback = answer?.feedback?.trim()
  const denial = feedback ? REJECT_MESSAGE_WITH_REASON_PREFIX + feedback : REJECT_MESSAGE
  if (ask.settle === undefined) return { outcome: 'refused', detail: 'the ask has no runner to answer' }
  pending.delete(requestId)
  ask.deadline?.cancel()
  ask.settle(
    allow
      ? { outcome: 'allow', ...(updatedInput !== undefined ? { input: updatedInput } : {}), ...(updatedPermissions !== undefined ? { rules: updatedPermissions } : {}), by }
      : { outcome: 'deny', message: denial, ...(answer?.interrupt === true ? { stop: true } : {}), by },
  )
  publishAsksFor(ask.sessionId, undefined, [{ requestId, how: 'answered', at: Date.now(), by, allow, ...(feedback ? { message: feedback } : {}) }])
  void settleAskObligation(ask, { kind: 'answered', by })
  return {
    outcome: 'applied',
    detail: `${allow ? 'allowed' : 'denied'} ${ask.toolName} for ${ask.workerId}`,
  }
}

export function holdCloudSeatAsk(
  short: string,
  params: CloudSeatAskParams,
  signal: AbortSignal,
  dir?: string,
  presence: (dir?: string, now?: number) => OperatorClientPresence = operatorClientPresence,
): Promise<CloudSeatAskResult> {
  const worker = readSessionWorkers(dir)[short]
  const sessionId = worker?.sessionId
  if (!sessionId) return Promise.resolve({ outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
  const stood = presence(dir)
  if (stood === 'absent') {
    return Promise.resolve({ outcome: 'no-screen', reason: CLOUD_SEAT_NO_SCREEN_REFUSAL })
  }
  if (signal.aborted) {
    return Promise.resolve({ outcome: 'declined', reason: 'Cloud crewmate launch was cancelled before confirmation.' })
  }
  if (pendingCloudSeat.size >= MAX_PENDING) {
    return Promise.resolve({ outcome: 'declined', reason: 'Too many cloud crewmate confirmations are waiting at once; try again after answering one.' })
  }
  const requestId = `cloud-seat:${randomUUID()}`
  return new Promise<CloudSeatAskResult>(resolve => {
    const onAbort = (): void => {
      if (!pendingCloudSeat.delete(requestId)) return
      publishAsksFor(sessionId, dir)
      resolve({ outcome: 'declined', reason: 'Cloud crewmate launch was cancelled before confirmation.' })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    pendingCloudSeat.set(requestId, {
      workerId: short,
      sessionId,
      askedAt: Date.now(),
      card: params.card,
      resolve,
      cleanup: () => signal.removeEventListener('abort', onAbort),
      ...(stood === 'unknown' ? { heldUnknown: true as const } : {}),
    })
    publishAsksFor(sessionId, dir)
    if (stood === 'unknown') whenClientPresenceIsKnown(now => judgeAsksHeldUnknown(presence(dir, now), dir))
  })
}

export function answerCloudSeatAsk(
  requestId: string,
  allow: boolean,
  by: string,
  sessionId?: string,
  dir?: string,
): { outcome: 'applied' | 'noop' | 'refused'; detail?: string } {
  const ask = pendingCloudSeat.get(requestId)
  if (ask === undefined) {
    return { outcome: 'noop', detail: `cloud-seat ask ${requestId} is no longer pending` }
  }
  if (sessionId !== undefined && ask.sessionId !== sessionId) {
    return { outcome: 'refused', detail: `cloud-seat ask ${requestId} belongs to another session` }
  }
  pendingCloudSeat.delete(requestId)
  ask.cleanup()
  publishAsksFor(ask.sessionId, dir)
  ask.resolve(
    allow
      ? { outcome: 'approved' }
      : { outcome: 'declined', reason: 'You declined to start this cloud crewmate, so nothing was started.' },
  )
  logForDebugging(`[daemon] cloud-seat ask ${requestId} answered ${allow ? 'approved' : 'declined'} by ${by}`)
  return {
    outcome: 'applied',
    detail: `${allow ? 'approved' : 'declined'} cloud-seat ask for ${ask.workerId}`,
  }
}
