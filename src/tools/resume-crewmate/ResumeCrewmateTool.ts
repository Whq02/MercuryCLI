import { z } from 'zod/v4'
import { mirrorSwarmResume, swarmPeerMessage, swarmRoad } from '../../crew/board/seam.js'
import { buildTool, type ToolDef, type ToolUseContext } from '../kit/tool.js'
import type { CanUseToolFn } from '../kit/tool.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import { CREWMATE_INTERRUPT_BY_OPERATOR, isCrewmateTask, queuePendingMessage, speakAgentMessageFrame } from '../../engine/tasks/local-agent/crewmateTask.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { endedWords, mapMessageResult, messageNoticeFor, messageWithPayloads, resolveCrewAddress, selfAddressRefusalText, senderCrewmateTask, unknownCrewmateRefusal, validateCrewMessage, type CrewMessageInput, type MessageOutput } from '../send-message/crewAddress.js'
import { crewPayloadsField, declaredPayloads } from '../../crew/payloads/contracts.js'
import { renderToolResultMessage, renderToolUseMessage } from '../send-message/rows.js'
import { RESUME_CREWMATE_TOOL_NAME } from '../kit/names/resumeCrewmate.js'
import { DESCRIPTION, getPrompt } from './prompt.js'
import { EFFORT_LEVELS, type EffortLevel } from '../../models/effort/effort.js'
import { stopCrewmateByOperator } from '../../crew/agents/operatorStop.js'
import { flushSessionStorage } from '../../sessions/transcripts/sessionStorage.js'
import { liveCrewmateOwner } from '../crewmate/liveCrewmateOwner.js'

type ResumeCrewmateToolOutput = MessageOutput
type Input = CrewMessageInput & { model?: string; effort?: EffortLevel; interrupt?: boolean }
const inputSchema = lazySchema(() => z.object({
  to: z.string().describe('The crewmate to resume: the id its launch receipt names or the name its launch gave it, running or finished; a name two launches carried reaches the newest'),
  message: z.string().describe('Its next turn: what to do, written as you would brief it'),
  payloads: crewPayloadsField(),
  model: z.string().optional().describe('Model for the resumed turn of a finished crewmate; omitted, its recorded model stays. Read mercury://models for available ids.'),
  effort: z.enum(EFFORT_LEVELS).optional().describe('Effort for the resumed turn; omitted, its recorded effort stays. Max is admitted; an unsupported lower tier is refused, not clamped.'),
  interrupt: z.boolean().optional().describe('Interrupt a running turn and start this message as its next turn; omitted or false, deliver it at the next tool boundary.'),
}))
type InputSchema = ReturnType<typeof inputSchema>
const outputSchema = lazySchema(() => z.object({ success: z.boolean(), message: z.string() }))

export const ResumeCrewmateTool = buildTool({
  name: RESUME_CREWMATE_TOOL_NAME,
  searchHint: 'give a crewmate of this session a new turn, resuming it from its transcript if it has finished',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  get inputSchema() { return inputSchema() },
  get outputSchema() { return outputSchema() },
  isReadOnly: () => true,
  async description() { return DESCRIPTION },
  async prompt() { return getPrompt() },
  async checkPermissions(input: Input) { return { behavior: 'allow' as const, updatedInput: input } },
  validateInput: validateCrewMessage,
  async call(input: Input, context: ToolUseContext, canUseTool: CanUseToolFn, parentAssistantMessage: AssistantMessage) {
    const to = input.to.trim()
    const declared = declaredPayloads(input.payloads)
    if (!declared.ok) return { data: { success: false, message: `${declared.reason}. Nothing was sent.` } }
    const body = messageWithPayloads(input.message, declared.payloads)
    const self = selfAddressRefusalText(to, context, 'resume')
    if (self !== null) return { data: { success: false, message: self } }
    const address = await resolveCrewAddress(to, context)
    if (address.kind === 'main') return { data: { success: false, message: 'Cannot resume "main": the main agent is not a crewmate. A background crewmate reaches it with SendMessage to "main".' } }
    if (address.kind === 'unknown') return { data: { success: false, message: await unknownCrewmateRefusal(to, context, 'resume') } }
    const resolvedSelf = selfAddressRefusalText(to, context, 'resume', address.agentId)
    if (resolvedSelf !== null) return { data: { success: false, message: resolvedSelf } }
    if (context.agentId !== undefined && (swarmRoad(context.agentId) || swarmRoad(address.agentId)) && (input.interrupt || address.task?.status !== 'running' || input.model !== undefined || input.effort !== undefined)) return { data: { success: false, message: 'A board peer cannot resume, interrupt or change another seat. Ask the lead on its next active turn.' } }
    const overrides = [input.model !== undefined ? `model ${input.model}` : null, input.effort !== undefined ? `effort ${input.effort}` : null].filter((word): word is string => word !== null)
    if (overrides.length > 0 && address.task?.status !== 'running') {
      const owner = liveCrewmateOwner(address.agentId, context.getAppState().tasks)
      if (owner !== null) return { data: { success: false, message: `${owner.words} Model and effort overrides apply only to a finished crewmate; nothing was queued.` } }
    }
    if (address.task?.status === 'running') {
      if (!input.interrupt) {
        const board = swarmPeerMessage(context, address.agentId, input.message, true, false, declared.payloads)
        if (board.handled) return { data: board.result! }
        const ahead = address.task.pendingMessages?.length ?? 0
        queuePendingMessage(address.agentId, messageNoticeFor(address.agentId, body, context), context.setAppStateForTasks ?? context.setAppState, { preservePause: swarmRoad(address.agentId) || swarmRoad(context.agentId) })
        const queue = ahead === 0 ? 'it reads it at its next tool boundary, or as its next turn when the current one ends' : `${ahead} earlier ${ahead === 1 ? 'message is' : 'messages are'} queued ahead of it; it reads them in order at its next tool boundary, or as its next turn when the current one ends`
        const kept = overrides.length === 0 ? '' : ` Its ${overrides.join(' and ')} ${overrides.length === 1 ? 'was' : 'were'} not applied: a running crewmate keeps its model and effort; name them again on ResumeCrewmate once it has finished.`
        return { data: { success: true, message: `Crewmate ${address.who} is still running, so nothing was resumed: the message was queued and ${queue}.${kept}` } }
      }
      const stopped = await stopCrewmateByOperator(address.agentId, {
        getAppState: context.getAppState,
        setAppState: context.setAppStateForTasks ?? context.setAppState,
      }, { reason: CREWMATE_INTERRUPT_BY_OPERATOR })
      if (stopped.outcome === 'refused') return { data: { success: false, message: stopped.reason } }
      await flushSessionStorage()
      context.abortController.signal.throwIfAborted()
      const task = context.getAppState().tasks[address.agentId]
      if (isCrewmateTask(task)) address.task = task
      else delete address.task
    }
    if (address.task === undefined && address.transcriptPath === null) return { data: { success: false, message: `Cannot resume ${address.who}: no running task by that id in this session and no transcript on disk to resume from — the crewmate may belong to another process, or its record was cleaned up. Launch a new crewmate with Crewmate if the work is still wanted.` } }
    const ended = await endedWords(address)
    try {
      const notice = messageNoticeFor(address.agentId, body, context)
      const resumed = await (await import('../crewmate/resumeCrewmate.js')).resumeCrewmateBackground({
        agentId: address.agentId, prompt: notice, toolUseContext: context, canUseTool, invokingRequestId: parentAssistantMessage.requestId,
        model: input.model, effort: input.effort,
      })
      const mirrored = mirrorSwarmResume(context, address.agentId, input.message)
      if (mirrored && !mirrored.ok) logForDebugging(`crew board: ${mirrored.reason}`)
      speakAgentMessageFrame(address.agentId, notice)
      const completion = senderCrewmateTask(context) === undefined
        ? ', and its completion notice will come to you.'
        : '. Its completion notice goes to the main agent, not to you.'
      return { data: { success: true, message: `Crewmate ${address.who} had ${ended}; it was resumed in the background with your message${completion} Output file: ${resumed.outputFile}${resumed.note ?? ''}` } }
    } catch (error) {
      const words = errorMessage(error)
      const owner = liveCrewmateOwner(address.agentId, context.getAppState().tasks)
      const next = owner?.words === words ? '' : ' Launch a new crewmate with Crewmate if the work is still wanted.'
      return { data: { success: false, message: `Crewmate ${address.who} had ${ended} and could not be resumed: ${words}${next}` } }
    }
  },
  mapToolResultToToolResultBlockParam: mapMessageResult,
  renderToolUseMessage,
  renderToolResultMessage,
} satisfies ToolDef<InputSchema, ResumeCrewmateToolOutput>)
