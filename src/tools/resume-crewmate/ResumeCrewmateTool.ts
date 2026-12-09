import { z } from 'zod/v4'
import { mirrorSwarmResume, swarmAsk } from '../../crew/board/seam.js'
import { buildTool, type ToolDef, type ToolUseContext } from '../kit/tool.js'
import type { CanUseToolFn } from '../kit/tool.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import { speakAgentMessageFrame } from '../../engine/tasks/local-agent/crewmateTask.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { endedWords, mapMessageResult, messageNoticeFor, messageWithPayloads, payloadsSentBy, resolveCrewAddress, selfAddressRefusalText, unknownCrewmateRefusal, validateCrewMessage, type CrewMessageInput, type MessageOutput } from './crewAddress.js'
import { crewPayloadsField } from '../../crew/payloads/contracts.js'
import { renderToolResultMessage, renderToolUseMessage } from './rows.js'
import { RESUME_CREWMATE_TOOL_NAME } from '../kit/names/resumeCrewmate.js'
import { DESCRIPTION, getPrompt } from './prompt.js'
import { EFFORT_LEVELS, type EffortLevel } from '../../models/effort/effort.js'
import { liveCrewmateOwner } from '../crewmate/liveCrewmateOwner.js'
import { interruptCrewmate } from './interrupt.js'

type ResumeCrewmateToolOutput = MessageOutput
type Input = CrewMessageInput & { model?: string; effort?: EffortLevel; interrupt?: boolean }
type Resumed = { agentId: string; who: string }

function resumedReply(context: ToolUseContext, address: Resumed, ended: string, message: string, notice: string, resumed: { outputFile: string; note?: string }): MessageOutput {
  const mirrored = mirrorSwarmResume(context, address.agentId, message)
  if (mirrored && !mirrored.ok) logForDebugging(`crew board: ${mirrored.reason}`)
  speakAgentMessageFrame(address.agentId, notice)
  return { success: true, message: `Crewmate ${address.who} had ${ended}; it was resumed in the background with your message, and its completion notice will come to you. Output file: ${resumed.outputFile}${resumed.note ?? ''}` }
}

function unresumedReply(context: ToolUseContext, address: Resumed, ended: string, words: string): MessageOutput {
  const owner = liveCrewmateOwner(address.agentId, context.getAppState().tasks)
  const next = owner?.words === words ? '' : ' Launch a new crewmate with Crewmate if the work is still wanted.'
  return { success: false, message: `Crewmate ${address.who} had ${ended} and could not be resumed: ${words}${next}` }
}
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
    const sent = await payloadsSentBy(input, context)
    if (!sent.ok) return { data: { success: false, message: `${sent.reason}. Nothing was sent.` } }
    const body = messageWithPayloads(input.message, sent.payloads)
    const self = selfAddressRefusalText(to, context)
    if (self !== null) return { data: { success: false, message: self } }
    const address = await resolveCrewAddress(to, context)
    if (address.kind === 'main') return { data: { success: false, message: 'Cannot resume "main": the main agent is not a crewmate. A crewmate reaches it with a CrewBoard post that names main.' } }
    if (address.kind === 'unknown') return { data: { success: false, message: await unknownCrewmateRefusal(to, context) } }
    const resolvedSelf = selfAddressRefusalText(to, context, address.agentId)
    if (resolvedSelf !== null) return { data: { success: false, message: resolvedSelf } }
    if (context.agentId !== undefined && (input.interrupt || input.model !== undefined || input.effort !== undefined)) return { data: { success: false, message: 'Only the lead can interrupt a seat or change its model or effort. Ask the lead on its next active turn.' } }
    if (context.agentId !== undefined && address.task?.status !== 'running') return { data: { success: false, message: 'Only the lead resumes a seat with ResumeCrewmate. A CrewBoard post that names a finished seat gives it a turn; a seat that was stopped or paused waits for the lead, so ask the lead on its next active turn.' } }
    const overrides = [input.model !== undefined ? `model ${input.model}` : null, input.effort !== undefined ? `effort ${input.effort}` : null].filter((word): word is string => word !== null)
    if (overrides.length > 0 && address.task?.status !== 'running') {
      const owner = liveCrewmateOwner(address.agentId, context.getAppState().tasks)
      if (owner !== null) return { data: { success: false, message: `${owner.words} Model and effort overrides apply only to a finished crewmate; nothing was queued.` } }
    }
    if (address.task?.status === 'running') {
      if (!input.interrupt) {
        const posted = swarmAsk(context, address.agentId, input.message, sent.payloads)
        if (!posted.ok) return { data: { success: false, message: `Crewmate ${address.who} is still running, and your message could not be posted to it on the crew board: ${posted.reason}` } }
        const kept = overrides.length === 0 ? '' : ` Its ${overrides.join(' and ')} ${overrides.length === 1 ? 'was' : 'were'} not applied: a running crewmate keeps its model and effort; name them again on ResumeCrewmate once it has finished.`
        return { data: { success: true, message: `Crewmate ${address.who} is still running, so nothing was resumed: your message was posted to it on the crew board and it reads it at its next tool boundary.${posted.note === undefined ? '' : ` ${posted.note}`}${kept}` } }
      }
      const { isCloudSeatRunning, interruptCloudCrewmate } = await import('../crewmate/cloudSeat.js')
      if (isCloudSeatRunning(address.agentId)) {
        try {
          const resumed = await interruptCloudCrewmate({ agentId: address.agentId, message: body, context, toolUseId: context.toolUseId })
          return { data: resumedReply(context, address, 'stopped', input.message, messageNoticeFor(address.agentId, body), resumed) }
        } catch (error) {
          return { data: unresumedReply(context, address, 'stopped', errorMessage(error)) }
        }
      }
      const notice = messageNoticeFor(address.agentId, body)
      const cut = await interruptCrewmate(address.agentId, context, canUseTool, { prompt: notice, invokingRequestId: parentAssistantMessage.requestId, model: input.model, effort: input.effort })
      if (cut.outcome === 'refused') return { data: { success: false, message: cut.reason } }
      if (cut.task === undefined) delete address.task
      else address.task = cut.task
      const ended = await endedWords(address)
      return { data: cut.outcome === 'resumed' ? resumedReply(context, address, ended, input.message, notice, cut.resumed) : unresumedReply(context, address, ended, cut.reason) }
    }
    const { cloudSeatRecordOf, resumeCloudCrewmate } = await import('../crewmate/cloudSeat.js')
    const cloudRecord = cloudSeatRecordOf(address.agentId)
    if (cloudRecord !== undefined) {
      const ended = address.task === undefined ? 'finished' : await endedWords(address)
      try {
        const resumed = await resumeCloudCrewmate({ record: cloudRecord, message: body, context, toolUseId: context.toolUseId })
        return { data: resumedReply(context, address, ended, input.message, messageNoticeFor(address.agentId, body), resumed) }
      } catch (error) {
        return { data: unresumedReply(context, address, ended, errorMessage(error)) }
      }
    }
    if (address.task === undefined && address.transcriptPath === null) {
      return { data: { success: false, message: `Cannot resume ${address.who}: no running task by that id in this session and no transcript on disk to resume from — the crewmate may belong to another process, or its record was cleaned up. Launch a new crewmate with Crewmate if the work is still wanted.` } }
    }
    const ended = await endedWords(address)
    try {
      const notice = messageNoticeFor(address.agentId, body)
      const resumed = await (await import('../crewmate/resumeCrewmate.js')).resumeCrewmateBackground({
        agentId: address.agentId, prompt: notice, toolUseContext: context, canUseTool, invokingRequestId: parentAssistantMessage.requestId,
        model: input.model, effort: input.effort,
      })
      return { data: resumedReply(context, address, ended, input.message, notice, resumed) }
    } catch (error) {
      return { data: unresumedReply(context, address, ended, errorMessage(error)) }
    }
  },
  mapToolResultToToolResultBlockParam: mapMessageResult,
  renderToolUseMessage,
  renderToolResultMessage,
} satisfies ToolDef<InputSchema, ResumeCrewmateToolOutput>)
