import { CREW_FRAMES, crewElement, proseForCaller } from '../../message-shapes/crewFrames.js'
import {
  MESSAGE_TAG,
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TOOL_USE_ID_TAG,
} from '../../message-shapes/messageTags.js'
import type { SetAppState, Task, TaskStateBase, TaskStatus } from '../taskBase.js'
import { createTaskStateBase } from '../taskBase.js'
import type { AppState } from '../../../screen/app-state/AppState.js'
import { abortSpeculation } from '../../../screen/prompt-suggestion/speculation.js'
import type { AgentDefinition } from '../../../crew/agents/agentDefinition.js'
import type { AssistantMessage, Message } from '../../message-shapes/message.js'
import { evalNestedToolIds } from '../../../tools/engines/eval-kernels/bridgeProgress.js'
import type { ApiUsage } from '../../message-shapes/wire.js'
import type { LocalUsage } from '../../run-owner/ownerContext.js'
import { isRecord } from '../../../platform/primitives/isRecord.js'
import type { Tools } from '../../../tools/kit/tool.js'
import { findToolByName, safeSearchOrReadClassification } from '../../../tools/kit/tool.js'
import { createAbortController } from '../../../platform/async/abortController.js'
import { registerCleanup } from '../../../platform/processes/cleanupRegistry.js'
import { crewWorktreeLeftoverNoted } from '../../../crew/crewmates/crewWorktreeReminder.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { CREWMATE_RESULT_CAP_CHARS, CREWMATE_RESULT_HEAD_SHARE, cutForModel } from '../../../platform/text/cutOutput.js'
import { priceRequest, statedChargeUSD } from '../../../models/usage/modelCost.js'
import type { SpendCredential } from '../../../models/usage/spendCredential.js'
import { getTokenCountFromUsage } from '../../context-window/contextTokenCount.js'
import { getSpentTokensFromUsage } from '../../context-window/tokenUsage.js'
import { enqueuePendingNotification, type EndNotice } from '../../../daemon/runner/messageQueueManager.js'
import { consumeAgentMessages, recordAgentMessage } from '../../../sessions/notices/unreadLedger.js'
import { getCrewmateTranscriptPath } from '../../../sessions/transcripts/paths.js'
import type { AgentId } from '../../../sessions/transcripts/ids.js'
import { asAgentId } from '../../../sessions/transcripts/ids.js'
import {
  evictTaskOutput,
  getTaskOutputPath,
  initTaskOutputAsSymlink,
} from '../../task-framework/diskOutput.js'
import { PANEL_GRACE_MS, registerTask, updateTaskState } from '../../task-framework/taskRegistry.js'
import { operatorPauseGate } from '../../loop/pauseGate.js'
import { emitTaskEnded, enqueueRow, type TaskUsage } from '../../../daemon/runner/sdkEventQueue.js'
import { AGENT_MESSAGE_STATUS, MAIN_AGENT_MESSAGE_SUMMARY } from './agentMessage.js'
import { foldCrewmateWaitEvent, type CrewmateWaitV1 } from './crewmateWait.js'
import type { CrewmatePauseV1 } from './crewmatePause.js'
import { isOverloadAnswerText, overloadPauseWords } from './crewmateOverload.js'
import type { BackgroundHandoverReason } from './launchReceipts.js'
import { isSyntheticApiErrorMessage } from '../../message-shapes/factories.js'
import { observedFamilyWindow } from '../../../models/roads/capFailover.js'
import { CREW_INTERRUPTED_BY_OPERATOR_WORDS } from '../../connector/crewFacts.js'
import { providerFamilyOfSetting } from '../../../models/catalogue/modelTransition.js'
import { getMarketingNameForModel } from '../../../models/catalogue/engineModel.js'
import { getSessionId } from '../../../boot/process-state/processState.js'
import { mirrorSwarmNotice } from '../../../crew/board/seam.js'
import { taskRow } from '../../rows/project.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../../tools/kit/names/structuredOutput.js'


const DEFAULT_AGENT_TYPE = 'mercury-crew'

const MAIN_SESSION_AGENT_TYPE = 'main-session'

const MAX_RECENT_ACTIVITIES = 5

export type ToolActivity = {
  toolName: string
  input: unknown
  activityDescription?: string
  isSearch?: boolean
  isRead?: boolean
}

type CrewmateProgress = {
  toolUseCount: number
  tokenCount: number
  totalTokens: number
  totalToolUseCount: number
  lastActivity?: ToolActivity
  recentActivities: ToolActivity[]
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  contextTokens?: number
  costUSD?: number
  unpricedTurns?: number
  model?: string
  sentOn?: SpendCredential
  phase?: CrewmateWaitV1
}

type CrewmateLedger = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  contextTokens: number
  costUSD: number
  unpricedTurns: number
  servedModel?: string
  sentOn?: SpendCredential
  lastResponseId?: string
  lastResponse?: { input: number; output: number; cacheBefore?: number; cost: number; unpriced: number }
}

export type ProgressTracker = {
  toolUseCount: number
  builtInOutcome: boolean
  bridgeToolUseIds?: Set<string>
  recentActivities: ToolActivity[]
  ledger: CrewmateLedger
  lastAssistant?: AssistantMessage
  phase: CrewmateWaitV1 | null
}

export function createCrewmateLedger(): CrewmateLedger {
  return { inputTokens: 0, outputTokens: 0, contextTokens: 0, costUSD: 0, unpricedTurns: 0 }
}

function foldTurnProgressIntoTracker(tracker: ProgressTracker, event: unknown, nowMs: number = Date.now()): boolean {
  const next = foldCrewmateWaitEvent(tracker.phase, event, nowMs)
  if (next === tracker.phase) return false
  tracker.phase = next
  return true
}

export function foldResponseIntoLedger(ledger: CrewmateLedger, assistant: AssistantMessage): void {
  const usage = assistant.message.usage
  if (!usage) return
  const stated = statedChargeUSD(usage.stated_cost_usd)
  if (stated === undefined && getTokenCountFromUsage(usage) <= 0) return
  const rawModel = (assistant.message as { model?: unknown }).model
  const model = typeof rawModel === 'string' && rawModel.trim() !== '' ? rawModel : undefined
  const startedAtMs = Number(usage.request_started_at_ms) || Date.parse(assistant.timestamp)
  const price = model === undefined ? undefined : priceRequest(model, {
    ...usage,
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    ...(Number.isFinite(startedAtMs) ? { request_started_at_ms: startedAtMs } : {}),
  }, stated)
  foldCrewmateUsage(ledger, {
    usage,
    model,
    sentOn: assistant.sentOn,
    costUSD: price?.costUSD ?? 0,
    unpriced: !price || price.basis === 'unpriced',
  }, typeof assistant.message.id === 'string' ? assistant.message.id : undefined)
}

export function foldCrewmateUsage(
  ledger: CrewmateLedger,
  report: LocalUsage & { model?: string; costUSD: number; reply?: ApiUsage },
  id?: string,
): void {
  const { usage, model, sentOn } = report
  if (id !== undefined && ledger.lastResponseId === id && ledger.lastResponse !== undefined) {
    const prev = ledger.lastResponse
    ledger.inputTokens -= prev.input
    ledger.outputTokens -= prev.output
    ledger.cacheReadTokens = prev.cacheBefore
    ledger.costUSD -= prev.cost
    ledger.unpricedTurns -= prev.unpriced
  }
  const output = usage.output_tokens ?? 0
  const next = { input: getSpentTokensFromUsage(usage) - output, output, cacheBefore: ledger.cacheReadTokens, cost: report.costUSD, unpriced: report.unpriced ? 1 : 0 }
  ledger.inputTokens += next.input
  ledger.outputTokens += next.output
  if (usage.cache_read_input_tokens != null) ledger.cacheReadTokens = (ledger.cacheReadTokens ?? 0) + usage.cache_read_input_tokens
  ledger.contextTokens = getTokenCountFromUsage(report.reply ?? usage)
  ledger.costUSD += next.cost
  ledger.unpricedTurns += next.unpriced
  ledger.lastResponseId = id
  ledger.lastResponse = next
  if (model !== undefined) ledger.servedModel = model
  ledger.sentOn = sentOn
}

type ActivityDescriptionResolver = (toolName: string, input: unknown) => string | null

export function countsAsToolUse(toolName: string, builtInOutcome: boolean): boolean {
  return !(builtInOutcome && toolName === STRUCTURED_OUTPUT_TOOL_NAME)
}

export function createProgressTracker(builtInOutcome = false): ProgressTracker {
  return {
    toolUseCount: 0,
    builtInOutcome,
    recentActivities: [],
    ledger: createCrewmateLedger(),
    phase: null,
  }
}

export function getTokenCountFromTracker(tracker: ProgressTracker): number {
  if (tracker.lastAssistant !== undefined) {
    foldResponseIntoLedger(tracker.ledger, tracker.lastAssistant)
  }
  return tracker.ledger.inputTokens + tracker.ledger.outputTokens
}

export function createActivityDescriptionResolver(
  tools: Tools,
): ActivityDescriptionResolver {
  return (toolName: string, input: unknown): string | null => {
    const tool = findToolByName(tools, toolName)
    if (!tool?.getActivityDescription) return null
    try {
      return tool.getActivityDescription(input) ?? null
    } catch (error) {
      passedOver(error)
      return null
    }
  }
}

export function updateProgressFromMessage(
  tracker: ProgressTracker,
  message: Message,
  resolveActivityDescription?: ActivityDescriptionResolver,
  tools?: Tools,
): void {
  const nestedIds = evalNestedToolIds(message)
  if (nestedIds.length > 0) {
    const seen = (tracker.bridgeToolUseIds ??= new Set())
    for (const id of nestedIds) {
      if (!seen.has(id)) {
        seen.add(id)
        tracker.toolUseCount += 1
      }
    }
  }
  if (message.type !== 'assistant') return
  if (tracker.lastAssistant !== undefined) {
    foldResponseIntoLedger(tracker.ledger, tracker.lastAssistant)
  }
  tracker.lastAssistant = message
  foldResponseIntoLedger(tracker.ledger, message)
  const content = message.message.content
  if (!Array.isArray(content)) return
  for (const block of content) {
    if (block.type !== 'tool_use') continue
    if (countsAsToolUse(block.name, tracker.builtInOutcome)) tracker.toolUseCount += 1
    if (block.name === STRUCTURED_OUTPUT_TOOL_NAME) continue
    const activityDescription = resolveActivityDescription?.(block.name, block.input) ?? undefined
    const tool = tools ? findToolByName(tools, block.name) : undefined
    const classification = safeSearchOrReadClassification(tool, block.input)
    const activity: ToolActivity = {
      toolName: block.name,
      input: block.input,
      ...(activityDescription !== undefined ? { activityDescription } : {}),
      ...(classification !== undefined
        ? { isSearch: classification.isSearch, isRead: classification.isRead }
        : {}),
    }
    tracker.recentActivities.push(activity)
    if (tracker.recentActivities.length > MAX_RECENT_ACTIVITIES) {
      tracker.recentActivities.splice(0, tracker.recentActivities.length - MAX_RECENT_ACTIVITIES)
    }
  }
}

export function getProgressUpdate(tracker: ProgressTracker): CrewmateProgress {
  const tokenCount = getTokenCountFromTracker(tracker)
  const recentActivities = [...tracker.recentActivities]
  const lastActivity = recentActivities.at(-1)
  const { ledger } = tracker
  return {
    toolUseCount: tracker.toolUseCount,
    tokenCount,
    totalTokens: tokenCount,
    totalToolUseCount: tracker.toolUseCount,
    ...(lastActivity !== undefined ? { lastActivity } : {}),
    recentActivities,
    ...(ledger.contextTokens > 0 || tokenCount > 0
      ? {
          inputTokens: ledger.inputTokens,
          outputTokens: ledger.outputTokens,
          ...(ledger.cacheReadTokens !== undefined ? { cacheReadTokens: ledger.cacheReadTokens } : {}),
          contextTokens: ledger.contextTokens,
        }
      : {}),
    ...(ledger.costUSD > 0 ? { costUSD: ledger.costUSD } : {}),
    ...(ledger.unpricedTurns > 0 ? { unpricedTurns: ledger.unpricedTurns } : {}),
    ...(ledger.servedModel !== undefined ? { model: ledger.servedModel } : {}),
    ...(ledger.sentOn !== undefined ? { sentOn: ledger.sentOn } : {}),
    ...(tracker.phase !== null ? { phase: tracker.phase } : {}),
  }
}

export function publishCrewmateWaitFromEvent(
  taskId: string,
  tracker: ProgressTracker,
  event: unknown,
  setAppState: SetAppState,
): void {
  if (foldTurnProgressIntoTracker(tracker, event)) updateCrewmateProgress(taskId, getProgressUpdate(tracker), setAppState)
}


export type CrewmateTaskState = TaskStateBase & {
  type: 'local_agent'
  agentId: string
  prompt: string
  selectedAgent?: AgentDefinition
  agentType: string
  model?: string
  abortController?: AbortController
  registration?: AbortController
  cleanup?: () => void
  error?: string
  result?: { agentId: string; [key: string]: unknown }
  progress?: CrewmateProgress
  wait?: string
  pendingAsks?: number
  retrieved?: boolean
  stopReason?: string
  paused?: CrewmatePauseV1
  messages?: Message[]
  lastReportedToolCount?: number
  lastReportedTokenCount?: number
  isBackgrounded: boolean
  handoverReason?: BackgroundHandoverReason
  operatorMessages?: string[]
  foldRequested?: true
  replyTarget?: 'parent' | 'operator'
  retain?: boolean
  diskLoaded?: boolean
  evictAfter?: number
}

export function isCrewmateTask(task: unknown): task is CrewmateTaskState {
  return isRecord(task) && task.type === 'local_agent'
}

export function isPanelCrewmateTask(task: unknown): task is CrewmateTaskState {
  return isCrewmateTask(task) && task.agentType !== MAIN_SESSION_AGENT_TYPE
}

export const CREWMATE_STOP_BY_OPERATOR = 'crew-stop'
export const CREWMATE_INTERRUPT_BY_OPERATOR = 'operator-interrupt'
const CREWMATE_INTERRUPTED_STATUS_WORD = 'interrupted'
const CREWMATE_INTERRUPTED_WORDS = CREW_INTERRUPTED_BY_OPERATOR_WORDS
export const CREWMATE_CUT_BY_LEAD = 'interrupted by the lead'
export const CREWMATE_CUT_BY_LEAD_POST = "interrupted by the lead's urgent post"
export const crewmateCutByLead = (signalReason: unknown): signalReason is string => signalReason === CREWMATE_CUT_BY_LEAD || signalReason === CREWMATE_CUT_BY_LEAD_POST
const CREWMATE_INTERRUPTED_NOTE = 'the operator cut it off on purpose — not a fault, not a loop stop'

export function crewmateStopReasonOf(signalReason: unknown): string | undefined {
  if (signalReason === CREWMATE_STOP_BY_OPERATOR) return 'stopped from the crew view'
  if (signalReason === CREWMATE_INTERRUPT_BY_OPERATOR) return CREWMATE_INTERRUPTED_WORDS
  if (crewmateCutByLead(signalReason)) return signalReason
  return undefined
}

export function crewmateStopStatusWordOf(signalReason: unknown): string | undefined {
  return signalReason === CREWMATE_INTERRUPT_BY_OPERATOR ? CREWMATE_INTERRUPTED_STATUS_WORD : undefined
}

export const CREWMATE_RESUME_DOOR = 'resume it from the crew view (r on its row) or by ResumeCrewmate to its id'

export const CREWMATE_RESUME_NOTE =
  'The operator resumed you from the crew view after a stop. Continue from where your transcript ends — the work before the stop stands; do not redo it.'

export const CREWMATE_BUDGET_RESUME_NOTE =
  "The recovery budget's allowance is back and you were resumed by yourself after it was spent waiting on the provider. Continue from where your transcript ends — the work before the cut stands; do not redo it."

export { CREWMATE_WINDOW_RESUME_NOTE } from './crewmatePause.js'

export function pauseCrewmateTask(
  taskId: string,
  pause: CrewmatePauseV1,
  setAppState: SetAppState,
  registration?: AbortController,
): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (heldByAnotherRegistration(task, registration)) return task
    if (task.status === 'running') return task
    return { ...task, paused: pause }
  })
}

export function usageWindowPauseOf(messages: readonly Message[], model: string | null | undefined): CrewmatePauseV1 | null {
  let last: Message | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.type !== 'assistant') continue
    last = message
    break
  }
  if (last === undefined || last.type !== 'assistant' || !isSyntheticApiErrorMessage(last)) return null
  const asked = typeof last.providerWaitEndsAtMs === 'number' && last.providerWaitEndsAtMs > Date.now() ? last.providerWaitEndsAtMs : undefined
  if (last.error !== 'rate_limit' && asked === undefined) return null
  if (last.busyRefusal !== undefined && asked === undefined) return null
  const family = providerFamilyOfSetting(model ?? null)
  const window = ((): { resetsAtMs?: number; windowName?: string } => {
    if (last.error !== 'rate_limit') return {}
    try {
      return observedFamilyWindow(family, undefined, { model: model ?? null })
    } catch (error) {
      passedOver(error)
      return {}
    }
  })()
  const who = ((): string => {
    if (model === undefined || model === null) return family
    try {
      return getMarketingNameForModel(model) ?? model
    } catch {
      return model
    }
  })()
  const resumesAtMs = asked ?? (window.resetsAtMs !== undefined && window.resetsAtMs > Date.now() ? window.resetsAtMs : undefined)
  const content = last.message.content
  const words = (typeof content === 'string' ? content : content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).trim()
  return {
    why: last.error === 'rate_limit' ? 'usage limit' : 'provider busy',
    words: words || `the provider refused ${who}'s request`,
    ...(resumesAtMs !== undefined ? { resumesAtMs } : {}),
  }
}

function pauseModelWords(model: string | null | undefined): string {
  if (model === undefined || model === null) return providerFamilyOfSetting(null)
  try {
    return getMarketingNameForModel(model) ?? model
  } catch {
    return model
  }
}

export function overloadPauseOf(messages: readonly Message[], model: string | null | undefined): { pause: CrewmatePauseV1; who: string; status: number | null } | null {
  let last: Message | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.type !== 'assistant') continue
    last = message
    break
  }
  if (last === undefined || last.type !== 'assistant' || !isSyntheticApiErrorMessage(last)) return null
  if (typeof last.providerWaitEndsAtMs === 'number' && last.providerWaitEndsAtMs > Date.now()) return null
  const content = last.message.content
  const text = Array.isArray(content) ? content.map(block => ((block as { type?: string; text?: string }).type === 'text' ? ((block as { text?: string }).text ?? '') : '')).join('\n') : ''
  if (last.busyRefusal === undefined && !isOverloadAnswerText(text)) return null
  const status = last.busyRefusal !== undefined ? (last.busyRefusal.status ?? null) : 529
  const who = pauseModelWords(model)
  return { pause: { why: 'provider overloaded', words: overloadPauseWords(who, undefined, status) }, who, status }
}

const CREWMATE_STOPPED_WHILE_PAUSED = 'stopped while paused'

export function stopPausedCrewmateTask(taskId: string, setAppState: SetAppState): { description: string; pause: CrewmatePauseV1 } | null {
  let stopped: { description: string; pause: CrewmatePauseV1 } | null = null
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.status === 'running' || task.paused === undefined) return task
    stopped = { description: task.description, pause: task.paused }
    const { paused: _gone, ...withoutPause } = task
    return terminalPatch(withoutPause, 'killed', { stopReason: CREWMATE_STOPPED_WHILE_PAUSED })
  })
  return stopped
}

export function unpauseCrewmateTask(taskId: string, setAppState: SetAppState, registration?: AbortController): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (heldByAnotherRegistration(task, registration)) return task
    if (task.paused === undefined) return task
    const { paused: _gone, ...rest } = task
    return rest
  })
}

export function enqueueCrewmateReceiptRow(args: { taskId: string; description: string; summary: string; status?: string }): void {
  const status = args.status ?? 'resumed'
  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${args.taskId}</${TASK_ID_TAG}>
<${OUTPUT_FILE_TAG}>${getTaskOutputPath(args.taskId)}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${proseForCaller(args.summary)}</${SUMMARY_TAG}>
</${TASK_NOTIFICATION_TAG}>`
  enqueuePendingNotification({
    value: message,
    mode: 'task-notification',
    priority: 'next',
  })
}

export function agentMessageNotice(args: { taskId: string; summary: string; text: string }): string {
  return `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${args.taskId}</${TASK_ID_TAG}>
<${OUTPUT_FILE_TAG}>${getTaskOutputPath(args.taskId)}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${AGENT_MESSAGE_STATUS}</${STATUS_TAG}>
<${SUMMARY_TAG}>${proseForCaller(args.summary)}</${SUMMARY_TAG}>
<${MESSAGE_TAG}>${args.text}</${MESSAGE_TAG}>
</${TASK_NOTIFICATION_TAG}>`
}

export function speakAgentMessageFrame(taskId: string, notice: string): void {
  const summary = new RegExp(`<${SUMMARY_TAG}>([\\s\\S]*?)</${SUMMARY_TAG}>`).exec(notice)?.[1]?.trim()
  speakMessageArrived(taskId, summary === undefined || summary === '' ? 'a message' : summary)
}

function speakMessageArrived(taskId: string, summary: string): void {
  enqueueRow(taskRow({ session_id: getSessionId() }, { state: 'progress', taskId, outputFile: getTaskOutputPath(taskId), summary }))
}

export function speakBoardMessageFrames(reader: string | undefined, authors: readonly string[], tasks: Readonly<Record<string, { description?: string } | undefined>>): void {
  for (const author of authors) {
    if (reader === undefined && author !== 'main') speakMessageArrived(author, `Crewmate "${tasks[author]?.description ?? author}" sent a message`)
    if (reader !== undefined && author === 'main') speakMessageArrived(reader, MAIN_AGENT_MESSAGE_SUMMARY)
  }
}


const backgroundSignalResolvers = new Map<string, () => void>()

function resolveBackgroundSignal(taskId: string): void {
  const resolve = backgroundSignalResolvers.get(taskId)
  if (resolve) {
    backgroundSignalResolvers.delete(taskId)
    resolve()
  }
}

type CrewmateSiblingEnd = {
  taskId: string
  description: string
  status: 'failed' | 'stopped'
  error?: string
}

const siblingEnds = new Map<string, CrewmateSiblingEnd>()

function releaseForegroundSiblings(end: CrewmateSiblingEnd, setAppState: SetAppState): string[] {
  const candidates = [...backgroundSignalResolvers.keys()].filter(id => id !== end.taskId)
  if (candidates.length === 0) return []
  let moved: string[] = []
  setAppState((prev: AppState) => {
    const nextMoved: string[] = []
    let nextTasks: AppState['tasks'] | undefined
    for (const id of candidates) {
      const task = prev.tasks[id]
      if (!isCrewmateTask(task) || task.status !== 'running' || task.isBackgrounded) continue
      if (nextTasks === undefined) nextTasks = { ...prev.tasks }
      nextTasks[id] = { ...task, isBackgrounded: true }
      nextMoved.push(id)
    }
    moved = nextMoved
    return nextTasks === undefined ? prev : { ...prev, tasks: nextTasks }
  })
  for (const id of moved) {
    siblingEnds.set(id, end)
    resolveBackgroundSignal(id)
  }
  return moved
}

export function takeSiblingEnd(taskId: string): CrewmateSiblingEnd | null {
  const end = siblingEnds.get(taskId) ?? null
  siblingEnds.delete(taskId)
  return end
}

const registrationReplyTargets = new WeakMap<AbortController, 'parent' | 'operator'>()

type AsyncCrewmateRegistration = {
  agentId: string
  description: string
  prompt: string
  setAppState: SetAppState
  selectedAgent?: AgentDefinition
  model?: string
  startTime?: number
  toolUseId?: string
  replyTarget?: 'parent' | 'operator'
  foldRequested?: true
}

export function registerAsyncCrewmate(args: AsyncCrewmateRegistration): CrewmateTaskState {
  const taskId = args.agentId
  void initTaskOutputAsSymlink(taskId, getCrewmateTranscriptPath(taskId as AgentId))
  const abortController = createAbortController()
  const cleanup = registerCleanup(async () => {
    killAsyncCrewmate(taskId, args.setAppState)
  })
  const state: CrewmateTaskState = {
    ...createTaskStateBase({ task_id: taskId, task_type: 'local_agent', description: args.description, call_id: args.toolUseId }),
    type: 'local_agent',
    ...(args.startTime !== undefined ? { startTime: args.startTime } : {}),
    status: 'running',
    agentId: args.agentId,
    prompt: args.prompt,
    selectedAgent: args.selectedAgent,
    agentType: args.selectedAgent?.agentType ?? DEFAULT_AGENT_TYPE,
    model: args.model,
    abortController,
    registration: abortController,
    cleanup,
    isBackgrounded: true,
    replyTarget: args.replyTarget ?? 'parent',
    retain: false,
    ...(args.foldRequested === true ? { foldRequested: true as const } : {}),
  }
  registrationReplyTargets.set(abortController, state.replyTarget!)
  registerTask(state, args.setAppState)
  return state
}

export function registerCrewmateForeground(args: {
  agentId: string
  description: string
  prompt: string
  setAppState: SetAppState
  selectedAgent?: AgentDefinition
  model?: string
  toolUseId?: string
}): {
  taskId: string
  abortController: AbortController
  backgroundSignal: Promise<void>
} {
  const taskId = args.agentId
  void initTaskOutputAsSymlink(taskId, getCrewmateTranscriptPath(taskId as AgentId))
  const abortController = createAbortController()
  const cleanup = registerCleanup(async () => {
    killAsyncCrewmate(taskId, args.setAppState)
  })
  const state: CrewmateTaskState = {
    ...createTaskStateBase({ task_id: taskId, task_type: 'local_agent', description: args.description, call_id: args.toolUseId }),
    type: 'local_agent',
    status: 'running',
    agentId: args.agentId,
    prompt: args.prompt,
    selectedAgent: args.selectedAgent,
    agentType: args.selectedAgent?.agentType ?? DEFAULT_AGENT_TYPE,
    model: args.model,
    abortController,
    registration: abortController,
    cleanup,
    isBackgrounded: false,
  }
  registerTask(state, args.setAppState)

  const backgroundSignal = new Promise<void>(resolve => {
    backgroundSignalResolvers.set(taskId, resolve)
  })

  return { taskId, abortController, backgroundSignal }
}

export function registerCrewmateName(name: string, agentId: string, setAppState: SetAppState): void {
  setAppState(prev => {
    const next = new Map(prev.crewmateNameRegistry)
    next.set(name, asAgentId(agentId))
    return { ...prev, crewmateNameRegistry: next }
  })
}

export function backgroundCrewmateTask(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): boolean {
  const task = getAppState().tasks?.[taskId]
  if (!task || !isCrewmateTask(task)) return false
  if (task.isBackgrounded) return false
  updateTaskState<CrewmateTaskState>(taskId, setAppState, current =>
    current.isBackgrounded ? current : { ...current, isBackgrounded: true },
  )
  resolveBackgroundSignal(taskId)
  return true
}

export function handOverForegroundCrewmatesToQueuedMessage(
  getAppState: () => AppState,
  setAppState: SetAppState,
): number {
  let moved = 0
  for (const task of Object.values(getAppState().tasks ?? {})) {
    if (!isCrewmateTask(task) || task.isBackgrounded || task.status !== 'running') continue
    if (task.agentType === MAIN_SESSION_AGENT_TYPE) continue
    updateTaskState<CrewmateTaskState>(task.id, setAppState, current => ({ ...current, handoverReason: 'message-queued' }))
    if (backgroundCrewmateTask(task.id, getAppState, setAppState)) moved += 1
  }
  return moved
}

export function unregisterCrewmateForeground(taskId: string, setAppState: SetAppState): void {
  let cleanupToRun: (() => void) | undefined
  setAppState(prevState => {
    const task = prevState.tasks?.[taskId]
    if (!task || !isCrewmateTask(task)) return prevState
    if (task.isBackgrounded) return prevState
    cleanupToRun = task.cleanup
    const tasks = { ...prevState.tasks }
    delete tasks[taskId]
    return { ...prevState, tasks }
  })
  backgroundSignalResolvers.delete(taskId)
  cleanupToRun?.()
}

export function settleCrewmateForeground(
  taskId: string,
  status: 'completed' | 'failed' | 'stopped',
  setAppState: SetAppState,
  progress?: CrewmateProgress,
  why?: { error: string; stopReason?: string },
): void {
  let settled = false
  let description = ''
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.isBackgrounded) return task
    if (task.status !== 'running') return progress !== undefined ? { ...task, progress } : task
    settled = true
    description = task.description
    return terminalPatch(task, status === 'stopped' ? 'killed' : status, {
      ...(progress !== undefined ? { progress } : {}),
      ...(why !== undefined ? { error: why.error, ...(why.stopReason !== undefined ? { stopReason: why.stopReason } : {}) } : {}),
    })
  })
  backgroundSignalResolvers.delete(taskId)
  if (settled) {
    void evictTaskOutput(taskId)
    if (status !== 'completed') {
      releaseForegroundSiblings({ taskId, description, status, ...(why !== undefined ? { error: why.error } : {}) }, setAppState)
    }
  }
}


function heldByAnotherRegistration(
  task: CrewmateTaskState,
  registration: AbortController | undefined,
): boolean {
  return (
    registration !== undefined &&
    task.registration !== undefined &&
    task.registration !== registration
  )
}

const registrationEndTimes = new WeakMap<AbortController, number>()

function terminalPatch(
  task: CrewmateTaskState,
  status: TaskStatus,
  patch: Partial<CrewmateTaskState>,
): CrewmateTaskState {
  task.cleanup?.()
  const endTime = Date.now()
  const registration = task.registration ?? task.abortController
  if (registration !== undefined) registrationEndTimes.set(registration, endTime)
  return {
    ...task,
    ...patch,
    status,
    endTime,
    ...(task.retain ? {} : { evictAfter: Date.now() + PANEL_GRACE_MS }),
    abortController: undefined,
    cleanup: undefined,
    selectedAgent: undefined,
  }
}

export function completeCrewmateTask(
  result: { agentId: string; [key: string]: unknown },
  setAppState: SetAppState,
  registration?: AbortController,
  options: { usage?: TaskUsage; settleFrame?: boolean } = {},
): void {
  const taskId = result.agentId
  let successorHolds = false
  let settled: CrewmateTaskState | undefined
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (heldByAnotherRegistration(task, registration)) {
      successorHolds = true
      return task
    }
    if (task.status !== 'running') return task
    settled = task
    return terminalPatch(task, 'completed', { result })
  })
  if (!successorHolds) void evictTaskOutput(taskId)
  if (settled !== undefined && options.settleFrame !== false) emitSettleFrame(settled, 'completed', options.usage)
}

function emitSettleFrame(task: CrewmateTaskState, status: 'completed' | 'failed', usage?: TaskUsage): void {
  emitTaskEnded(task.id, status, {
    ...(task.toolUseId !== undefined ? { toolUseId: task.toolUseId } : {}),
    summary: task.description,
    ...(usage !== undefined ? { usage } : {}),
  })
}

export function failCrewmateTask(
  taskId: string,
  error: string,
  setAppState: SetAppState,
  registration?: AbortController,
  options: { usage?: TaskUsage; settleFrame?: boolean } = {},
): void {
  let successorHolds = false
  let settled: CrewmateTaskState | undefined
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (heldByAnotherRegistration(task, registration)) {
      successorHolds = true
      return task
    }
    if (task.status !== 'running') return task
    settled = task
    return terminalPatch(task, 'failed', { error })
  })
  if (!successorHolds) void evictTaskOutput(taskId)
  if (settled !== undefined) {
    if (options.settleFrame !== false) emitSettleFrame(settled, 'failed', options.usage)
    releaseForegroundSiblings({ taskId, description: settled.description, status: 'failed', error }, setAppState)
  }
}

export function killAsyncCrewmate(
  taskId: string,
  setAppState: SetAppState,
  stopReason?: string,
  registration?: AbortController,
): void {
  let killed = false
  let description = ''
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    if (heldByAnotherRegistration(task, registration)) return task
    killed = true
    description = task.description
    task.abortController?.abort()
    return terminalPatch(task, 'killed', stopReason !== undefined ? { stopReason } : {})
  })
  if (killed) {
    void evictTaskOutput(taskId)
    releaseForegroundSiblings({ taskId, description, status: 'stopped', ...(stopReason !== undefined ? { error: stopReason } : {}) }, setAppState)
  }
}

export function killAllRunningCrewmateTasks(
  tasks: Record<string, unknown>,
  setAppState: SetAppState,
): void {
  for (const task of Object.values(tasks ?? {})) {
    if (!isCrewmateTask(task)) continue
    if (task.status !== 'running') continue
    killAsyncCrewmate(task.id, setAppState)
  }
}

export function stopRunningCrewmateTasks(
  tasks: Record<string, unknown>,
  setAppState: SetAppState,
): CrewmateTaskState[] {
  const running = Object.values(tasks ?? {}).filter(
    (task): task is CrewmateTaskState => isCrewmateTask(task) && task.status === 'running',
  )
  if (running.length === 0) return running
  killAllRunningCrewmateTasks(tasks, setAppState)
  for (const task of running) {
    markCrewmatesNotified(task.id, setAppState)
    emitTaskEnded(task.id, 'stopped', {
      ...(task.toolUseId !== undefined ? { toolUseId: task.toolUseId } : {}),
      summary: task.description,
    })
  }
  return running
}

function markCrewmatesNotified(taskId: string, setAppState: SetAppState): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task =>
    task.notified ? task : { ...task, notified: true },
  )
}


export function updateCrewmateProgress(
  taskId: string,
  progress: CrewmateProgress,
  setAppState: SetAppState,
  registration?: AbortController,
): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running' || heldByAnotherRegistration(task, registration)) return task
    return {
      ...task,
      progress,
      lastReportedToolCount: progress.toolUseCount,
      lastReportedTokenCount: progress.tokenCount,
    }
  })
}

const deferredPublishes = new Map<string, ReturnType<typeof setTimeout>>()

const USAGE_SETTLE_GRACE_MS = 750

export function publishCrewmateProgressSoon(
  taskId: string,
  tracker: ProgressTracker,
  setAppState: SetAppState,
): void {
  updateCrewmateProgress(taskId, getProgressUpdate(tracker), setAppState)
  const pending = deferredPublishes.get(taskId)
  if (pending !== undefined) stopTimeout(pending)
  const timer = startTimeout(() => {
    deferredPublishes.delete(taskId)
    updateCrewmateProgress(taskId, getProgressUpdate(tracker), setAppState)
  }, USAGE_SETTLE_GRACE_MS)
  timer.unref?.()
  deferredPublishes.set(taskId, timer)
}

export function setCrewmateWaitLine(taskId: string, line: string | null, setAppState: SetAppState): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    if (line === null) {
      if (task.wait === undefined) return task
      const { wait: _gone, ...rest } = task
      return rest as CrewmateTaskState
    }
    if (task.wait === line) return task
    return { ...task, wait: line }
  })
}

export function setCrewmatePendingAsks(taskId: string, count: number, setAppState: SetAppState): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (task.status !== 'running') return task
    if (count <= 0) {
      if (task.pendingAsks === undefined) return task
      const { pendingAsks: _gone, ...rest } = task
      return rest as CrewmateTaskState
    }
    if (task.pendingAsks === count) return task
    return { ...task, pendingAsks: count }
  })
}


export function queueOperatorMessage(
  taskId: string,
  message: string,
  setAppState: SetAppState,
): void {
  let queued = false
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (!isCrewmateTask(task)) return task
    queued = true
    return { ...task, operatorMessages: [...(task.operatorMessages ?? []), message] }
  })
  if (queued) recordAgentMessage(taskId, message)
  if (queued) operatorPauseGate.lift(taskId)
}

export function peekOperatorMessages(task: unknown): string[] {
  return isCrewmateTask(task) ? [...(task.operatorMessages ?? [])] : []
}

export function requestCrewmateFold(taskId: string, setAppState: SetAppState): boolean {
  let asked = false
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (!isCrewmateTask(task) || task.status !== 'running') return task
    asked = true
    return task.foldRequested === true ? task : { ...task, foldRequested: true }
  })
  return asked
}

export function takeOperatorMessages(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
  limit?: number,
): string[] {
  const task = getAppState().tasks?.[taskId]
  const all = peekOperatorMessages(task)
  const queued = limit === undefined ? all : all.slice(0, limit)
  if (queued.length === 0) return []
  updateTaskState<CrewmateTaskState>(taskId, setAppState, current => ({
    ...current,
    operatorMessages: (current.operatorMessages ?? []).slice(queued.length),
  }))
  consumeAgentMessages(taskId)
  for (const notice of queued) speakAgentMessageFrame(taskId, notice)
  return queued
}

export function replyGoesToParent(
  taskId: string,
  getAppState: () => AppState,
  setAppState: SetAppState,
): void {
  const task = getAppState().tasks?.[taskId]
  if (!task || !isCrewmateTask(task) || task.status !== 'running' || task.replyTarget === 'parent') return
  if (task.registration !== undefined) registrationReplyTargets.set(task.registration, 'parent')
  updateTaskState<CrewmateTaskState>(taskId, setAppState, current => (current.status === 'running' ? { ...current, replyTarget: 'parent' as const } : current))
}

export function appendMessageToCrewmate(
  taskId: string,
  message: Message,
  setAppState: SetAppState,
): void {
  updateTaskState<CrewmateTaskState>(taskId, setAppState, task => {
    if (!isCrewmateTask(task)) return task
    return { ...task, messages: [...(task.messages ?? []), message] }
  })
}


function landedWritesWords(paths: readonly string[]): string {
  if (paths.length === 0) return 'no file writes landed'
  return `${paths.length} file write${paths.length === 1 ? '' : 's'} landed: ${paths.join(', ')}`
}

export function enqueueCrewmateNotification(args: {
  taskId: string
  description: string
  status: TaskStatus
  error?: string
  setAppState: SetAppState
  finalMessage?: string
  structuredBlock?: string
  usage?: { totalTokens: number; toolUses: number; durationMs: number }
  toolUseId?: string
  worktreePath?: string
  worktreeBranch?: string
  envelopeBlock?: string
  summary?: string
  stopReason?: string
  statusWord?: string
  landedWrites?: readonly string[]
  lastCalls?: readonly string[]
  controller?: AbortController
  replyTarget?: 'parent' | 'operator'
  endNotice?: EndNotice
}): void {
  let shouldEnqueue = false
  let successorHolds = false
  let completedAt = args.controller !== undefined ? registrationEndTimes.get(args.controller) : undefined
  let replyTarget = (args.controller !== undefined ? registrationReplyTargets.get(args.controller) : undefined) ?? args.replyTarget
  updateTaskState<CrewmateTaskState>(args.taskId, args.setAppState, task => {
    if (heldByAnotherRegistration(task, args.controller)) {
      successorHolds = true
      shouldEnqueue = true
      return task
    }
    replyTarget ??= task.replyTarget
    if (task.status !== 'running') completedAt ??= task.endTime
    if (task.notified) return task
    shouldEnqueue = true
    return { ...task, notified: true }
  })
  if (!shouldEnqueue) return

  if (replyTarget !== 'operator') abortSpeculation(args.setAppState)

  const landed = args.landedWrites !== undefined ? ` — ${landedWritesWords(args.landedWrites)}` : ''
  const summary =
    args.summary ??
    (args.status === 'completed'
      ? `Crewmate "${args.description}" completed`
      : args.status === 'failed'
        ? `Crewmate "${args.description}" failed: ${args.error || 'unknown error'}${landed} — its work is kept; ${CREWMATE_RESUME_DOOR}`
        : args.statusWord === CREWMATE_INTERRUPTED_STATUS_WORD
          ? `Crewmate "${args.description}" was ${args.stopReason ?? CREWMATE_INTERRUPTED_WORDS} — ${CREWMATE_INTERRUPTED_NOTE}${landed}; its work is kept; ${CREWMATE_RESUME_DOOR}`
          : `Crewmate "${args.description}" was ${args.stopReason ?? 'stopped'}${landed} — its work is kept; ${CREWMATE_RESUME_DOOR}`)

  const toolUseIdLine = args.toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${args.toolUseId}</${TOOL_USE_ID_TAG}>`
    : ''
  const structuredSection = args.structuredBlock ? `\n${args.structuredBlock}` : ''
  const result = args.finalMessage
    ? proseForCaller(
        cutForModel(args.finalMessage, {
          maxChars: CREWMATE_RESULT_CAP_CHARS,
          headShare: CREWMATE_RESULT_HEAD_SHARE,
          noun: 'report',
          road: `Inspect(ref: ${JSON.stringify(`mercury://agent/${args.taskId}?child=report`)})`,
        }).text,
      )
    : undefined
  const resultSection = result === undefined ? '' : `\n${crewElement('result', result)}`
  const usageSection = args.usage ? `\n${crewElement('usage', [
    crewElement('total_tokens', args.usage.totalTokens), crewElement('tool_uses', args.usage.toolUses), crewElement('duration_ms', args.usage.durationMs),
  ].join(''))}` : ''
  const leftover = args.worktreePath ? crewWorktreeLeftoverNoted(args.worktreePath) : null
  const worktreeSection = args.worktreePath ? `\n${crewElement('worktree', [
    crewElement('worktreePath', proseForCaller(args.worktreePath)),
    args.worktreeBranch ? crewElement('worktreeBranch', proseForCaller(args.worktreeBranch)) : '',
    leftover?.head ? crewElement('worktreeHead', proseForCaller(leftover.head)) : '',
    leftover !== null ? crewElement('worktreeState', proseForCaller(leftover.detail)) : '',
  ].join(''))}` : ''
  const lastCallsSection = args.lastCalls?.length ? `\n${crewElement('last_tool_calls', `\n${proseForCaller(args.lastCalls.join('\n'))}\n`)}` : ''
  const envelopeSection = args.envelopeBlock ? `\n${args.envelopeBlock}` : ''

  const prefix = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${args.taskId}</${TASK_ID_TAG}>${toolUseIdLine}
<${OUTPUT_FILE_TAG}>${getTaskOutputPath(args.taskId)}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${args.statusWord ?? args.status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${proseForCaller(summary)}</${SUMMARY_TAG}>${structuredSection}`
  const message = `${prefix}${resultSection}${usageSection}${worktreeSection}${lastCallsSection}${envelopeSection}
</${TASK_NOTIFICATION_TAG}>`

  const outcome = successorHolds ? undefined : args.statusWord === 'paused' ? 'paused' : args.status === 'completed' ? 'completed' : args.status === 'failed' ? 'failed' : 'stopped'
  const mirrored = mirrorSwarmNotice(args.taskId, message, summary, outcome, result)
  if (mirrored.receipt && !mirrored.receipt.ok) logForDebugging(`crew board: ${mirrored.receipt.reason}`)
  if (replyTarget === 'operator') return
  const notice = {
    value: message,
    priority: 'next' as const,
    ...(mirrored.parked ? { isMeta: true as const } : {}),
    ...(completedAt !== undefined ? { sentAt: new Date(completedAt).toISOString() } : {}),
    ...(resultSection !== '' ? { agentCompletion: { agentId: args.taskId, start: prefix.length + `\n<${CREW_FRAMES.tags.result}>`.length, end: prefix.length + resultSection.length - `</${CREW_FRAMES.tags.result}>`.length } } : {}),
  }
  if (args.endNotice !== undefined) args.endNotice.queue(notice)
  else enqueuePendingNotification({ ...notice, mode: 'task-notification' })
}


const crewmateStopHooks = new Map<string, () => Promise<void>>()

export function registerCrewmateStopHook(taskId: string, hook: () => Promise<void>): () => void {
  crewmateStopHooks.set(taskId, hook)
  return () => {
    if (crewmateStopHooks.get(taskId) === hook) crewmateStopHooks.delete(taskId)
  }
}

export const CrewmateTask: Task = {
  name: 'LocalAgentTask',
  type: 'local_agent',
  async kill(taskId, setAppState) {
    logForDebugging(`killing agent task ${taskId}`)
    killAsyncCrewmate(taskId, setAppState)
    const hook = crewmateStopHooks.get(taskId)
    if (hook !== undefined) await hook()
  },
}
