import type { Message } from '../message-shapes/message.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { getCwd } from '../../platform/files/cwd.js'
import type {
  CrewmateControlReceiptV1,
  BoardPostReceiptV1,
  WithdrawReceiptV1,
  AskReceiptV1,
  CheckpointFactsV1,
  EmptyDetailControlMethods,
  EngineConnectorV1,
  KitDialReceiptV1,
  SpawnSwitchReceiptV1,
  McpRosterEntryV1,
  McpRosterV1,
  McpToolEntryV1,
  McpToolsV1,
  MissionRowV1,
  ModelFactsV1,
  ModelSwitchReceiptV1,
  PermissionModeReceiptV1,
  RewindReceiptV1,
  RewindRequestV1,
  SeatIdentityV1,
  SendReceiptV1,
  SessionAskV1,
  SkillsRosterEntryV1,
  SkillsRosterV1,
  UsageFactsV1,
  WorkRosterV1,
  WorkRowV1,
  WorkspaceFactsV1,
} from './types.js'
import type { SpawnSwitchFacts } from '../../daemon/switchboard/spawnSwitches.js'
import type { PermissionMode } from '../../permissions/rules/permissions.js'
import { bootBirthFacts, landingWordsOf } from '../../daemon/switchboard/bootBirthFacts.js'
import { installEmptyDetailControlMethods } from './emptyDetailControls.js'

const NO_CHAT_OPEN = 'no chat is open — ↵ New Session on the boot menu starts one'

const REFUSED_NO_CHAT: SendReceiptV1 = Object.freeze({ state: 'refused', detail: NO_CHAT_OPEN })
const ASK_REFUSED_NO_CHAT: AskReceiptV1 = Object.freeze({ ok: false, detail: NO_CHAT_OPEN })
const KIT_REFUSED_NO_CHAT: KitDialReceiptV1 = Object.freeze({ outcome: 'refused' as const, detail: NO_CHAT_OPEN })
const NO_SPAWN_SWITCHES: SpawnSwitchFacts = Object.freeze({
  subagents: Object.freeze({ on: true, source: 'default' as const }),
  workflows: Object.freeze({ on: true, source: 'default' as const }),
})

const EMPTY_MESSAGES: readonly Message[] = Object.freeze([])
const EMPTY_ASKS: readonly SessionAskV1[] = Object.freeze([])
const EMPTY_WORK: WorkRosterV1 = Object.freeze({ rows: Object.freeze<WorkRowV1[]>([]), mission: Object.freeze<MissionRowV1[]>([]) })
const ZERO_USAGE: UsageFactsV1 = Object.freeze({
  totalCostUSD: 0,
  totalAPIDurationMs: 0,
  totalDurationMs: 0,
  totalLinesAdded: 0,
  totalLinesRemoved: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheReadInputTokens: 0,
  totalCacheCreationInputTokens: 0,
  hasUnknownModelCost: false,
})
const NO_IDENTITY: SeatIdentityV1 = Object.freeze({
  firstPartyApi: false,
  consoleBilling: false,
  claudeAiBilling: false,
  accountEmail: null,
})
const NO_SKILLS: SkillsRosterV1 = Object.freeze({ skills: Object.freeze<SkillsRosterEntryV1[]>([]) })
const NO_MCP: McpRosterV1 = Object.freeze({ clients: Object.freeze<McpRosterEntryV1[]>([]) })
const EMPTY_MCP_TOOLS: readonly McpToolEntryV1[] = Object.freeze([])
const NO_CHECKPOINTS: CheckpointFactsV1 = Object.freeze({ capture: 'off' as const, restorable: Object.freeze(new Set<string>()) as ReadonlySet<string> })
const NOOP_UNSUBSCRIBE = (): void => {}

export interface NoSessionConnector extends EmptyDetailControlMethods {}

export class NoSessionConnector implements EngineConnectorV1 {
  readonly carrier = 'daemon' as const

  static {
    installEmptyDetailControlMethods(NoSessionConnector.prototype, async () => ({ outcome: 'refused', detail: NO_CHAT_OPEN }))
  }
  private cachedModelFacts: ModelFactsV1 | null = null
  private cachedWorkspace: WorkspaceFactsV1 | null = null

  sessionId(): string {
    return ''
  }

  async sendWords(): Promise<SendReceiptV1> {
    return REFUSED_NO_CHAT
  }
  async sendAgentNote(): Promise<SendReceiptV1> {
    return REFUSED_NO_CHAT
  }
  records(): readonly Message[] {
    return EMPTY_MESSAGES
  }
  sessionRows(): readonly Message[] {
    return EMPTY_MESSAGES
  }
  subscribeRecords(): () => void {
    return NOOP_UNSUBSCRIBE
  }
  turnActive(): boolean {
    return false
  }
  asks(): readonly SessionAskV1[] {
    return EMPTY_ASKS
  }
  subscribeAsks(): () => void {
    return NOOP_UNSUBSCRIBE
  }
  async answerAsk(): Promise<AskReceiptV1> {
    return ASK_REFUSED_NO_CHAT
  }
  settleAsk(): void {}
  interrupt(): boolean {
    return false
  }
  recallableSend(): null {
    return null
  }
  async withdrawSend(): Promise<WithdrawReceiptV1> {
    return { withdrawn: false, reason: 'refused', detail: NO_CHAT_OPEN }
  }
  async stopAgent(): Promise<CrewmateControlReceiptV1> {
    return { outcome: 'refused', detail: NO_CHAT_OPEN }
  }
  async resumeAgent(): Promise<CrewmateControlReceiptV1> {
    return { outcome: 'refused', detail: NO_CHAT_OPEN }
  }
  queuedSendCount(): number {
    return 0
  }
  async pauseGate(): Promise<CrewmateControlReceiptV1> {
    return { outcome: 'refused', detail: NO_CHAT_OPEN }
  }
  async screenCompanion(): Promise<CrewmateControlReceiptV1> {
    return { outcome: 'refused', detail: NO_CHAT_OPEN }
  }
  tookFromHere(): boolean {
    return false
  }
  tookSentLine(): boolean {
    return false
  }
  async postBoard(): Promise<BoardPostReceiptV1> {
    return { ok: false, reason: NO_CHAT_OPEN }
  }
  modelFacts(): ModelFactsV1 {
    const landing = landingWordsOf(bootBirthFacts())
    const main = landing.model ?? getEngineModel()
    if (this.cachedModelFacts === null || this.cachedModelFacts.main !== main || (this.cachedModelFacts.effort ?? null) !== landing.effort) {
      this.cachedModelFacts = { effective: main, main, setting: null, sessionPin: null, ...(landing.effort !== null ? { effort: landing.effort } : {}), pendingSwitch: null }
    }
    return this.cachedModelFacts
  }
  subscribeModel(): () => void {
    return NOOP_UNSUBSCRIBE
  }
  async setModel(): Promise<ModelSwitchReceiptV1> {
    return { state: 'refused', detail: NO_CHAT_OPEN }
  }
  async setEffort(): Promise<ModelSwitchReceiptV1> {
    return { state: 'refused', detail: NO_CHAT_OPEN }
  }
  usage(): UsageFactsV1 {
    return ZERO_USAGE
  }
  identity(): SeatIdentityV1 {
    return NO_IDENTITY
  }
  skillsRoster(): SkillsRosterV1 {
    return NO_SKILLS
  }
  mcpRoster(): McpRosterV1 {
    return NO_MCP
  }
  async mcpAction(): Promise<KitDialReceiptV1> {
    return KIT_REFUSED_NO_CHAT
  }
  async mcpTools(serverName: string): Promise<McpToolsV1> {
    return { server: serverName, state: 'unavailable', tools: EMPTY_MCP_TOOLS, omitted: 0, detail: NO_CHAT_OPEN }
  }
  async setKit(): Promise<KitDialReceiptV1> {
    return KIT_REFUSED_NO_CHAT
  }
  spawnSwitches(): SpawnSwitchFacts {
    return NO_SPAWN_SWITCHES
  }
  async setSpawnSwitch(): Promise<SpawnSwitchReceiptV1> {
    return { outcome: 'refused', detail: NO_CHAT_OPEN }
  }
  advisorFacts(): null {
    return null
  }
  checkpointFacts(): CheckpointFactsV1 {
    return NO_CHECKPOINTS
  }
  subscribeCheckpoints(): () => void {
    return NOOP_UNSUBSCRIBE
  }
  async rewind(req: RewindRequestV1): Promise<RewindReceiptV1> {
    return { outcome: 'refused', mode: req.mode, refusal: 'no-chat', detail: NO_CHAT_OPEN }
  }
  permissionMode(): PermissionMode | null {
    const born = landingWordsOf(bootBirthFacts()).permissionMode
    if (born === null) return null
    const { seatInitialPermissionMode } = require('../../daemon/concourse-workers/concourseWorkers.js') as typeof import('../../daemon/concourse-workers/concourseWorkers.js')
    return seatInitialPermissionMode(born) as PermissionMode
  }
  subscribePermissionMode(): () => void {
    return NOOP_UNSUBSCRIBE
  }
  setPermissionMode(): Promise<PermissionModeReceiptV1> {
    return Promise.resolve({ outcome: 'noop', detail: 'no session is focused' })
  }
  workspace(): WorkspaceFactsV1 {
    const cwd = getCwd()
    if (this.cachedWorkspace === null || this.cachedWorkspace.cwd !== cwd) {
      this.cachedWorkspace = { cwd, originalCwd: cwd, projectRoot: cwd }
    }
    return this.cachedWorkspace
  }
  async dispatchSlash(): Promise<SendReceiptV1> {
    return REFUSED_NO_CHAT
  }
  workRoster(): WorkRosterV1 {
    return EMPTY_WORK
  }
  subscribeWork(): () => void {
    return NOOP_UNSUBSCRIBE
  }
}

let resting: NoSessionConnector | null = null

export function noSessionConnector(): NoSessionConnector {
  resting ??= new NoSessionConnector()
  return resting
}
