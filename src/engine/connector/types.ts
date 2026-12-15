import type { Message } from '../message-shapes/message.js'
import type { ToolUseConfirm } from '../../permissions/cards/PermissionRequest.js'
import type { PermissionMode, PermissionUpdate } from '../../permissions/rules/permissions.js'
import type { ModelSetting } from '../../models/catalogue/engineModel.js'
import type { InputMode } from '../../screen/composer/input-core/textInput.js'
import type { PastedContent } from '../../platform/config/schema.js'
import type { MCPServerConnection } from '../../integrations/mcp-shapes/mcpServerRecords.js'
import type { LspServerState } from '../../integrations/lsp/types.js'
import type { ContentBlockParam } from '../message-shapes/wire.js'
import type { CrewmateWaitV1 } from '../tasks/local-agent/crewmateWait.js'
import type { CrewmatePauseV1 } from '../tasks/local-agent/crewmatePause.js'
import type { SessionKitEditV1 } from '../../daemon/session-seat/sessionKit.js'
import type { SpawnSwitchFacts, SpawnSwitchKind } from '../../daemon/switchboard/spawnSwitches.js'
import type { BoardPostRequestV1, McpToolsV1, SessionRewindMode, SessionRewindOutcomeV1 } from '../../daemon/control/protocol.js'
import type { JevStatusKind } from '../../models/jev/jevContract.js'
import type { ContextFillView } from '../context-window/contextFill.js'
import type { SESSION_VERBS } from '../../daemon/runner-wire/sessionVerbs.js'

export type EngineCarrierKind = 'in-process' | 'daemon'


export type SendWordsOptions = {
  mode?: InputMode
  pastedContents?: Record<number, PastedContent>
  fromKeybinding?: boolean
  metaFrom?: { command: string }
  clientMessageId?: string
}

export type SendReceiptV1 =
  | { state: 'accepted'; note?: string }
  | { state: 'pending'; detail: string }
  | { state: 'refused'; detail: string }

export type RecallableSendV1 = { clientMessageId: string; text: string }

export type WithdrawReceiptV1 =
  | { withdrawn: true; text: string; mode: InputMode; pastedContents: Record<number, PastedContent> }
  | {
      withdrawn: false
      reason: 'taken' | 'unknown' | 'refused'
      detail: string
      retired?: true
    }


export type SessionAskV1 = {
  id: string
  confirm: ToolUseConfirm
  toolName: string
  agentId?: string
  askedAt: number
  limitMs?: number
}

export type AskAnswerV1 =
  | {
      kind: 'allow'
      updatedInput?: Record<string, unknown>
      permissionUpdates?: PermissionUpdate[]
      feedback?: string
      contentBlocks?: ContentBlockParam[]
    }
  | { kind: 'deny'; feedback?: string; contentBlocks?: ContentBlockParam[] }
  | { kind: 'abort' }

export type AskReceiptV1 =
  | { ok: true }
  | { ok: false; detail: string }


export type CrewmateControlReceiptV1 = {
  outcome: 'applied' | 'refused'
  detail?: string
}

export type BoardPostReceiptV1 =
  | { ok: true; eventId: string; seq: number; replay: boolean; address: string; recipients: string[] }
  | { ok: false; reason: string; candidates?: string[] }

export type PauseGateFactsV1 = {
  paused: boolean
  parked: number
}

export type AdvisorFactsV1 = {
  on: boolean
  chat: boolean
  settings: boolean
  minutes: number
  model: string | null
}


export type ModelFactsV1 = {
  effective: string
  effectiveSource?: 'live' | 'record' | 'ambient'
  main: string
  setting: ModelSetting
  sessionPin: ModelSetting | null
  effort?: string | null
  effortSent?: string | null
  pendingSwitch: { setting: ModelSetting } | null
}

export type ModelSwitchReceiptV1 =
  | { state: 'applied'; note?: string }
  | { state: 'queued' }
  | { state: 'no-op' }
  | { state: 'refused'; detail: string }


export type LimitWarningFactV1 = {
  provider: string
  text: string
  key?: string
  claim?: string
  observedAtMs?: number
}

interface ContextFactsV1 extends ContextFillView {
  model: string
}

export type UsageFactsV1 = {
  totalCostUSD: number
  totalAPIDurationMs: number
  totalDurationMs: number
  totalLinesAdded: number
  totalLinesRemoved: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadInputTokens: number
  totalCacheCreationInputTokens: number
  hasUnknownModelCost: boolean
  unpricedTurns?: number
  modelSpend?: ModelSpendRowV1[]
  context?: ContextFactsV1
  limitWarning?: LimitWarningFactV1 | null
  openaiObserved?: {
    windowsAtMs?: number
    primary?: OpenaiObservedBandV1
    secondary?: OpenaiObservedBandV1
    credits?: { hasCredits: boolean; unlimited: boolean; balance?: string; observedAtMs: number; source?: 'headers' | 'endpoint' }
  }
  anthropicWindow?: AnthropicWindowFactV1
  anthropicObserved?: AnthropicObservedUsageV1
  openaiWindow?: OpenaiWindowFactV1
  geminiWindow?: LaneWindowFactV1
  openrouterWindow?: LaneWindowFactV1
  huggingfaceWindow?: LaneWindowFactV1
  jev?: JevFactsV1
}

export type ModelSpendRowV1 = {
  model: string
  workload?: string
  sentOn?: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  costUSD: number
  unpricedTurns: number
  lastUsedAtMs?: number
}

export type EditOutcomeRowV1 = {
  model: string
  surface: string
  outcome: string
  count: number
}

export type LspServerFactV1 = {
  name: string
  state: LspServerState
  error?: string
  restarts: number
  generation: number
}

export type LspFactsV1 =
  | { manager: 'failed'; error: string }
  | { manager: 'not-started' | 'pending' | 'success'; servers: LspServerFactV1[]; startError?: string }

export type JevFactsV1 = {
  road?: 'official' | 'openrouter'
  lastCostUsd?: number | null
  lastRequestId?: string | null
  lastFailure?: { status?: number; detail: string; requestId?: string }
  spendUsd: number
  calls: number
  attempts: number
  inputTokens: number
  unconfirmedCharges: number
  holdUntilMs: number
  refusals: number
  lastAnsweredAtMs: number | null
  lastModel: string | null
  status: { kind: JevStatusKind; words: string }
}

type OpenaiObservedBandV1 = {
  source?: 'headers' | 'endpoint'
  usedPct?: number
  windowMinutes?: number
  resetsAtMs?: number
  observedAtMs: number
}

export type AnthropicWindowFactV1 = {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  observedAtMs: number
  owner: string
  resetsAtMs?: number
  claim?: string
  utilization?: number
  onExtraUsage?: boolean
  overageStatus?: 'allowed' | 'allowed_warning' | 'rejected'
}

type AnthropicObservedWindowV1 = {
  utilization: number
  resetsAt: number
  observedAtMs: number
  source?: 'headers' | 'endpoint'
}

export type AnthropicObservedUsageV1 = {
  owner: string
  windowsAtMs?: number
  fiveHour?: AnthropicObservedWindowV1
  sevenDay?: AnthropicObservedWindowV1
  sevenDayFable?: AnthropicObservedWindowV1
  sevenDayOpus?: AnthropicObservedWindowV1
  sevenDaySonnet?: AnthropicObservedWindowV1
}

export type OpenaiWindowFactV1 = {
  source: 'chatgpt-subscription' | 'api-key'
  resetsAtMs: number
  observedAtMs: number
  state?: 'clear'
}

export type LaneWindowFactV1 = {
  resetsAtMs: number
  observedAtMs: number
}

export type SeatIdentityV1 = {
  firstPartyApi: boolean
  consoleBilling: boolean
  claudeAiBilling: boolean
  accountEmail: string | null
}


export type SkillsRosterEntryV1 = {
  name: string
  description: string
  state?: 'invocable' | 'off'
}

export type SkillsRosterV1 = {
  skills: readonly SkillsRosterEntryV1[]
}

export type McpRosterEntryV1 = {
  name: string
  type: MCPServerConnection['type']
  toolCount?: number
  addedAt?: number
  signingIn?: boolean
  authorizationUrl?: string
  error?: string
}

export type McpRosterV1 = {
  clients: readonly McpRosterEntryV1[]
}

export type { BoardPostRequestV1, McpToolEntryV1, McpToolsV1 } from '../../daemon/control/protocol.js'


export type KitDialReceiptV1 = {
  outcome: 'applied' | 'queued' | 'noop' | 'refused'
  detail?: string
}


export type SpawnSwitchReceiptV1 = KitDialReceiptV1

type WorkAgentV1 = {
  index: number
  label: string
  state: string
  agentId?: string
  waiting?: 'prefill' | 'provider-backoff' | 'usage-window' | 'seat' | 'operator' | null
  pausedBy?: string | null
}

type WorkPhaseV1 = {
  title: string
  planned: boolean
  agents: WorkAgentV1[]
}

type WorkflowPulseV1 = {
  phaseTitle?: string
  running: number
  settled: number
  maxAttempt: number
  lastEventAt: number
}

export type WorkRowV1 = {
  id: string
  agentId?: string
  kind: 'workflow' | 'agent' | 'shell' | 'monitor'
  name: string
  status: string
  startTime: number
  endTime?: number
  description?: string
  exitCode?: number
  model?: string
  error?: string
  totalTokens?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  contextTokens?: number
  contextWindow?: number
  costUSD?: number
  unpricedTurns?: number
  sentOn?: string
  toolUses?: number
  activity?: string
  wait?: string
  toolUseId?: string
  workflowRunId?: string
  phases?: WorkPhaseV1[]
  agentCount?: number
  pulse?: WorkflowPulseV1
  pendingAsks?: number
  pausedBy?: string
  agentType?: string
  crew?: string
  effort?: string
  transcriptAgentId?: string
  idle?: boolean
  stopReason?: string
  phase?: CrewmateWaitV1
  paused?: CrewmatePauseV1
  unreadNotices?: number
  command?: string
  cwd?: string
  worktree?: string
  outputFile?: string
  foreground?: true
}

export type NoticeKind = 'completion' | 'message' | 'wake'

export type NoticeState = 'unread' | 'nudged' | 'consumed' | 'retired'

export type NoticeRowV1 = {
  id: string
  agentId: string
  kind: NoticeKind
  words: string
  deliveredAtMs: number
  state: NoticeState
  consumedAtMs?: number
  nudgedAtMs?: number
  retiredAtMs?: number
  retiredWhy?: string
}

export type MissionRowV1 = {
  blocks?: readonly string[]
  blockedBy?: readonly string[]
  ledger?: string
  id: string
  subject: string
  activeForm?: string
  status: 'pending' | 'in_progress' | 'completed'
}

export type MissionCardFactV1 = {
  goal: string
  state: string
  nextStep: string | null
  iterations: number
  setAt: string
  updatedAt: string
  outcome?: { reason: string; metAt: string; turns: number }
}

export type SampleRowV1 = {
  id: string
  title: string
  version: number
  state: 'open' | 'approved' | 'changes-needed'
  updatedAt: string
  glyph: string
  url?: string
}

export type WorkRosterV1 = {
  rows: readonly WorkRowV1[]
  mission: readonly MissionRowV1[]
  missionCard?: MissionCardFactV1 | null
  samples?: readonly SampleRowV1[]
  reported?: boolean
  gone?: boolean
  pauseGate?: PauseGateFactsV1
}


export type WorkspaceFactsV1 = {
  cwd: string
  originalCwd: string
  projectRoot: string
}


export type CheckpointFactsV1 = {
  capture: 'on' | 'off' | 'unknown'
  restorable: ReadonlySet<string>
  files?: readonly string[]
  undo?: string
}

export type RewindRequestV1 = {
  userMessageId: string
  mode: SessionRewindMode
  dryRun?: boolean
  filePath?: string
  undo?: boolean
}

export type RewindReceiptV1 = SessionRewindOutcomeV1


export interface PermissionModeReceiptV1 {
  outcome: 'applied' | 'refused' | 'noop'
  detail?: string
}

export type EmptyDetailControlVerbKey = {
  [K in keyof typeof SESSION_VERBS]: (typeof SESSION_VERBS)[K] extends {
    readonly daemon: { readonly op: typeof SESSION_VERBS.sessionControl.daemon.op; readonly action: string }
    readonly runner: { readonly from: 'host'; readonly kind: 'request' }
    readonly carrier: 'empty-detail'
  }
    ? K
    : never
}[keyof typeof SESSION_VERBS]

export type EmptyDetailControlMethods = {
  [K in EmptyDetailControlVerbKey]: () => Promise<CrewmateControlReceiptV1>
}

export interface EngineConnectorV1 extends EmptyDetailControlMethods {
  readonly carrier: EngineCarrierKind

  sessionId(): string

  sendWords(text: string, opts?: SendWordsOptions): Promise<SendReceiptV1>
  sendAgentNote(agentId: string, text: string): Promise<SendReceiptV1>

  records(): readonly Message[]
  sessionRows(): readonly Message[]
  subscribeRecords(listener: () => void): () => void
  turnActive(): boolean
  addDisplayRow?(row: Message): void
  transcriptFile?(): string

  asks(): readonly SessionAskV1[]
  subscribeAsks(listener: () => void): () => void
  answerAsk(askId: string, answer: AskAnswerV1): Promise<AskReceiptV1>
  settleAsk(askId: string): void

  interrupt(): boolean

  recallableSend(): RecallableSendV1 | null
  withdrawSend(clientMessageId: string): Promise<WithdrawReceiptV1>

  stopAgent(agentId: string, note?: string): Promise<CrewmateControlReceiptV1>
  resumeAgent(agentId: string, note?: string): Promise<CrewmateControlReceiptV1>
  queuedSendCount(): number
  pauseGate(paused: boolean): Promise<CrewmateControlReceiptV1>
  screenCompanion(took: readonly number[]): Promise<CrewmateControlReceiptV1>
  tookFromHere(clientMessageId: string): boolean
  tookSentLine(clientMessageId: string): boolean
  postBoard(post: BoardPostRequestV1): Promise<BoardPostReceiptV1>

  modelFacts(): ModelFactsV1
  subscribeModel(listener: () => void): () => void
  setModel(setting: ModelSetting, words?: string, replacedDefault?: string): Promise<ModelSwitchReceiptV1>
  setEffort(level: string): Promise<ModelSwitchReceiptV1>

  usage(): UsageFactsV1
  identity(): SeatIdentityV1

  skillsRoster(): SkillsRosterV1
  mcpRoster(): McpRosterV1
  mcpAction(name: string, action: 'authenticate' | 'reconnect' | 'cancel-auth'): Promise<KitDialReceiptV1>
  mcpTools(serverName: string): Promise<McpToolsV1>

  setKit(edit: SessionKitEditV1): Promise<KitDialReceiptV1>

  spawnSwitches(): SpawnSwitchFacts
  setSpawnSwitch(kind: SpawnSwitchKind, on: boolean): Promise<SpawnSwitchReceiptV1>

  checkpointFacts(): CheckpointFactsV1
  subscribeCheckpoints(listener: () => void): () => void
  rewind(req: RewindRequestV1): Promise<RewindReceiptV1>

  workRoster(): WorkRosterV1
  subscribeWork(listener: () => void): () => void

  advisorFacts(): AdvisorFactsV1 | null
  swarmBoard?(): import('../../crew/board/contracts.js').BoardViewSnapshot | null

  permissionMode(): PermissionMode | null
  subscribePermissionMode(listener: () => void): () => void
  setPermissionMode(mode: PermissionMode): Promise<PermissionModeReceiptV1>

  workspace(): WorkspaceFactsV1

  dispatchSlash(line: string): Promise<SendReceiptV1>

}
