import type { FoldStatusV1 } from '../compaction/foldStatus.js'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { daemonDir } from '../../daemon/control/controlSocket.js'
import { daemonHomeStands, ensureDirInDaemonHome, publishTransientInDaemonHome } from '../../daemon/control/daemonHome.js'
import type { PermissionMode, PermissionUpdate } from '../../permissions/rules/permissions.js'
import type { EffortResolution } from '../../models/effort/effort.js'
import type { RequestWaitV1 } from '../../models/roads/streamIdleBudget.js'
import type { TextPhase } from '../message-shapes/wire.js'
import type { DecisionReasonWireV1 } from '../../permissions/rules/decisionReasonWire.js'
import type { InputMode, QueuePriority } from '../../screen/composer/input-core/textInput.js'
import type {
  AdvisorFactsV1,
  EditOutcomeRowV1,
  LspFactsV1,
  McpRosterEntryV1,
  MissionCardFactV1,
  MissionRowV1,
  NoticeRowV1,
  PauseGateFactsV1,
  SampleRowV1,
  SeatIdentityV1,
  SkillsRosterEntryV1,
  UsageFactsV1,
  WorkRowV1,
  WorkspaceFactsV1,
} from './types.js'
import type { BoxReadingV1 } from '../../platform/storage/boxLock.js'
import type { OpenaiLiveModel } from '../../models/roads/openai/openaiClient.js'
import { passedOver } from '../../platform/errors/passedOver.js'


export interface QueuedFactV1 {
  uuid?: string
  value: string
  mode: InputMode
  origin?: import('../message-shapes/message.js').MessageOrigin
  priority?: QueuePriority
  isMeta?: true
}

export interface SessionFactsAnswerV1 {
  model: {
    effective: string
    setting: string | null
  }
  usage: UsageFactsV1
  identity: SeatIdentityV1
  skills: SkillsRosterEntryV1[]
  mcp: McpRosterEntryV1[]
  permissionMode: PermissionMode
  bootRefusal?: string
  effortSent?: string | null
  workspace: WorkspaceFactsV1
  queue: QueuedFactV1[]
  recoveredCommandIds?: string[]
  work?: WorkRowV1[]
  mission?: MissionRowV1[]
  missionCard?: MissionCardFactV1 | null
  samples?: SampleRowV1[]
  notices?: NoticeRowV1[]
  kit?: import('../../daemon/session-seat/sessionKit.js').SessionKitV1
  pendingScheduleEdits?: import('../../daemon/saturn/saturn.js').ScheduleOpRequestV1[]
  fileCheckpoints?: FileCheckpointFactsV1
  streamIdleTimeoutMs?: number
  spawnSwitches?: import('../../daemon/switchboard/spawnSwitches.js').SpawnSwitchFacts
  box?: BoxReadingV1
  openaiCatalogue?: OpenaiCatalogueFactV1
  pauseGate?: PauseGateFactsV1
  advisor?: AdvisorFactsV1
  swarm?: import('../../crew/board/contracts.js').BoardViewSnapshot
  editOutcomes?: EditOutcomeRowV1[]
  lsp?: LspFactsV1
  buildTree?: string | null
  transcriptStoreFailing?: string
}

export interface FileCheckpointFactsV1 {
  capture: boolean
  source?: 'interactive' | 'seat' | 'initialize' | 'setting' | 'headless'
  restorable: string[]
  files?: string[]
  undo?: string
}

export interface OpenaiCatalogueFactV1 {
  sourceKind: string
  models: OpenaiLiveModel[]
  fetchedAtMs: number
}

export interface SessionFactsV1 extends Omit<SessionFactsAnswerV1, 'permissionMode'> {
  schema: 1
  sessionId: string
  atMs: number
  permissionMode?: PermissionMode
  pendingModel: string | null
  effort?: string
  pendingSpawnSwitches?: Array<{ kind: 'subagents' | 'workflows'; on: boolean }>
  modelSettled?: { from: string; to: string; atMs: number }
  busy: boolean
  turnStartedAt?: number
  turnOpenedAt?: number
  schedules?: import('../../daemon/saturn/saturn.js').SaturnFactsRowV1[]
  heldFireCount?: number
  runnerGeneration?: number
  queueReady?: boolean
  box?: BoxReadingV1
  runner?: RunnerStateFactV1
}

export type RunnerStateFactV1 =
  | { state: 'starting'; sinceMs: number; respawns: number; maxRespawns: number }
  | { state: 'crashed'; sinceMs: number; respawns: number; maxRespawns: number; reason?: string }
  | { state: 'degraded'; sinceMs: number; respawns: number; maxRespawns: number; reason?: string }

export function runnerStateFactOf(
  entry: { state?: string; outcome?: string; ready?: boolean; respawns?: number; maxRespawns?: number; spawnedAt?: number; crashedAt?: number; lastError?: string } | undefined,
  nowMs: number,
): RunnerStateFactV1 | undefined {
  if (entry === undefined) return undefined
  const respawns = entry.respawns ?? 0
  const maxRespawns = entry.maxRespawns ?? respawns
  const reason = entry.lastError !== undefined && entry.lastError !== '' ? { reason: entry.lastError } : {}
  if (entry.outcome === 'degraded') return { state: 'degraded', sinceMs: entry.crashedAt ?? nowMs, respawns, maxRespawns, ...reason }
  if (entry.outcome !== undefined) return undefined
  if (entry.state === 'spawning' && entry.crashedAt !== undefined) return { state: 'crashed', sinceMs: entry.crashedAt, respawns, maxRespawns, ...reason }
  if (entry.state === 'spawning' || (entry.state === 'running' && entry.ready === false)) {
    return { state: 'starting', sinceMs: entry.spawnedAt !== undefined && entry.spawnedAt > 0 ? entry.spawnedAt : nowMs, respawns, maxRespawns }
  }
  return undefined
}


export interface SessionAskProjectionV1 {
  requestId: string
  toolUseId: string
  toolName: string
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  blockedPath?: string
  cwd?: string
  decisionReason?: string
  decisionReasonDetail?: DecisionReasonWireV1
  description?: string
  agentId?: string
  askedAt: number
  limitMs?: number
  named?: true
  virtual?: true
}

export interface SessionCloudSeatAskProjectionV1 {
  requestId: string
  askedAt: number
  card: {
    title: string
    subtitle: string
    lines: string[]
    yesLabel: string
    cancelLabel: string
    legend: string
  }
}

export interface SessionAskSettlementV1 {
  requestId: string
  how: 'answered' | 'expired' | 'withdrawn'
  at: number
  by?: string
  allow?: boolean
  message?: string
}

export interface SessionAsksV1 {
  schema: 1
  sessionId: string
  asks: SessionAskProjectionV1[]
  cloudSeatAsks?: SessionCloudSeatAskProjectionV1[]
  settled?: SessionAskSettlementV1[]
}

export interface SessionTailV1 {
  schema: 1
  sessionId: string
  atMs: number
  text: string | null
  turnChars?: number
  turnOutputTokens?: number
  turnThinkingChars?: number
  turnThinkingBlocks?: number
  firstByteAtMs?: number
  messageId?: string
  textBlock?: number
  textBlockAt?: number
  phase?: TextPhase
  withdrawn?: string
  stateWord?: 'compacting' | 'waiting-on-agents'
  waitingOnAgents?: number
  fold?: FoldStatusV1
  wait?: RequestWaitV1
  lastEventAtMs?: number
  streamBlock?: 'thinking' | 'text' | 'tool_use'
  blockSinceMs?: number
}

export interface SessionProgressEntryV1 {
  toolUseID: string
  dataType: string
  seq: number
  latestLine?: string
  elapsedTimeSeconds?: number
  totalLines?: number
  totalBytes?: number
  mcpProgress?: number
  mcpTotal?: number
  budgetMs?: number
}

export interface SessionProgressV1 {
  schema: 1
  sessionId: string
  atMs: number
  tools: Record<string, SessionProgressEntryV1>
  started?: Record<string, number>
}


function safeName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
}

export function sessionFactsDir(dir: string = daemonDir()): string {
  return join(dir, 'session-facts')
}

export function sessionAsksDir(dir: string = daemonDir()): string {
  return join(dir, 'session-asks')
}

export function sessionFactsPath(sessionId: string, dir?: string): string {
  return join(sessionFactsDir(dir), `${safeName(sessionId)}.json`)
}

export function sessionAsksPath(sessionId: string, dir?: string): string {
  return join(sessionAsksDir(dir), `${safeName(sessionId)}.json`)
}

export function sessionTailDir(dir: string = daemonDir()): string {
  return join(dir, 'session-tail')
}

export function sessionTailPath(sessionId: string, dir?: string): string {
  return join(sessionTailDir(dir), `${safeName(sessionId)}.json`)
}

export function sessionProgressDir(dir: string = daemonDir()): string {
  return join(dir, 'session-progress')
}

export function sessionProgressPath(sessionId: string, dir?: string): string {
  return join(sessionProgressDir(dir), `${safeName(sessionId)}.json`)
}


function readJson<T>(path: string, accept: (raw: unknown) => raw is T): T | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return accept(raw) ? raw : null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function isFacts(raw: unknown): raw is SessionFactsV1 {
  const r = raw as Partial<SessionFactsV1> | null
  return (
    !!r &&
    typeof r === 'object' &&
    r.schema === 1 &&
    typeof r.sessionId === 'string' &&
    !!r.model &&
    typeof r.model.effective === 'string' &&
    !!r.usage &&
    Array.isArray(r.queue)
  )
}

function isAsks(raw: unknown): raw is SessionAsksV1 {
  const r = raw as Partial<SessionAsksV1> | null
  return !!r && typeof r === 'object' && r.schema === 1 && typeof r.sessionId === 'string' && Array.isArray(r.asks)
}

export function readSessionFacts(sessionId: string, dir?: string): SessionFactsV1 | null {
  return readJson(sessionFactsPath(sessionId, dir), isFacts)
}

export function readSessionAsks(sessionId: string, dir?: string): SessionAsksV1 | null {
  return readJson(sessionAsksPath(sessionId, dir), isAsks)
}

function isTail(raw: unknown): raw is SessionTailV1 {
  const r = raw as Partial<SessionTailV1> | null
  return !!r && typeof r === 'object' && r.schema === 1 && typeof r.sessionId === 'string' && typeof r.atMs === 'number' && (r.text === null || typeof r.text === 'string')
}

export function readSessionTail(sessionId: string, dir?: string): SessionTailV1 | null {
  return readJson(sessionTailPath(sessionId, dir), isTail)
}

function isProgress(raw: unknown): raw is SessionProgressV1 {
  const r = raw as Partial<SessionProgressV1> | null
  return (
    !!r &&
    typeof r === 'object' &&
    r.schema === 1 &&
    typeof r.sessionId === 'string' &&
    typeof r.atMs === 'number' &&
    !!r.tools &&
    typeof r.tools === 'object' &&
    !Array.isArray(r.tools) &&
    (r.started === undefined || (!!r.started && typeof r.started === 'object' && !Array.isArray(r.started)))
  )
}

export function readSessionProgress(sessionId: string, dir?: string): SessionProgressV1 | null {
  return readJson(sessionProgressPath(sessionId, dir), isProgress)
}

export function progressStarts(progress: SessionProgressV1 | null): ReadonlyMap<string, number> | null {
  return progress?.started === undefined ? null : new Map(Object.entries(progress.started))
}


export function publishSessionFacts(facts: SessionFactsV1, dir?: string): void {
  if (!daemonHomeStands('the session facts', dir)) return
  if (!ensureDirInDaemonHome('the session facts', sessionFactsDir(dir), dir)) return
  publishTransientInDaemonHome('the session facts', sessionFactsPath(facts.sessionId, dir), `${JSON.stringify(facts)}\n`, dir)
}

export function publishSessionAsks(asks: SessionAsksV1, dir?: string): void {
  if (!daemonHomeStands('the session asks', dir)) return
  if (!ensureDirInDaemonHome('the session asks', sessionAsksDir(dir), dir)) return
  publishTransientInDaemonHome('the session asks', sessionAsksPath(asks.sessionId, dir), `${JSON.stringify(asks)}\n`, dir)
}

export function publishSessionTail(tail: SessionTailV1, dir?: string): void {
  if (!daemonHomeStands('the session tail', dir)) return
  if (!ensureDirInDaemonHome('the session tail', sessionTailDir(dir), dir)) return
  publishTransientInDaemonHome('the session tail', sessionTailPath(tail.sessionId, dir), `${JSON.stringify(tail)}\n`, dir)
}

export function publishSessionProgress(progress: SessionProgressV1, dir?: string): void {
  if (!daemonHomeStands('the session progress', dir)) return
  if (!ensureDirInDaemonHome('the session progress', sessionProgressDir(dir), dir)) return
  publishTransientInDaemonHome('the session progress', sessionProgressPath(progress.sessionId, dir), `${JSON.stringify(progress)}\n`, dir)
}

export function resetSeatProjections(dir?: string): void {
  for (const d of [sessionFactsDir(dir), sessionAsksDir(dir), sessionTailDir(dir), sessionProgressDir(dir)]) {
    try {
      for (const f of readdirSync(d)) rmSync(join(d, f), { force: true })
    } catch (error) {
      passedOver(error)
    }
  }
}

export function retireSeatProjections(sessionId: string, dir?: string): void {
  for (const p of [sessionFactsPath(sessionId, dir), sessionAsksPath(sessionId, dir), sessionTailPath(sessionId, dir), sessionProgressPath(sessionId, dir)]) {
    rmSync(p, { force: true })
  }
}

export function effortSentOf(truth: Pick<EffortResolution, 'supportsEffort' | 'wire' | 'catalogue'>): string | null | undefined {
  if (!truth.supportsEffort) return null
  if (truth.catalogue === 'gpt-unstated') return undefined
  return truth.wire ?? null
}
