import { z } from 'zod/v4'
import { swarmPeerMessage, swarmRoad } from '../../crew/board/seam.js'
import { buildTool, type Tool, type ToolDef, type ToolUseContext } from '../kit/tool.js'
import { enqueueMessageToMainAgent, queuePendingMessage } from '../../engine/tasks/local-agent/crewmateTask.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { SEND_MESSAGE_TOOL_NAME } from '../kit/names/sendMessage.js'
import { DESCRIPTION, getPrompt } from './prompt.js'
import { DELIVERED_MODEL_TAIL, NOT_DELIVERED_MODEL_TAIL, renderToolResultMessage, renderToolUseMessage } from './rows.js'
import { endedWords, mapMessageResult, messageNoticeFor, messageWithPayloads, resolveCrewAddress, selfAddressRefusalText, senderCrewmateTask, unknownCrewmateRefusal, validateCrewMessage, type CrewMessageInput, type MessageOutput } from './crewAddress.js'
import { crewPayloadsField, declaredPayloads } from '../../crew/payloads/contracts.js'

export type SendMessageToolOutput = MessageOutput
export type Input = CrewMessageInput

const inputSchema = lazySchema(() =>
  z.object({
    to: z
      .string()
      .describe(
        'The crewmate to send to: the id its launch receipt names or the name its launch gave it (a name two launches carried reaches the newest); "main" from a background crewmate reaches the agent that launched it',
      ),
    message: z.string().describe('The message'),
    payloads: crewPayloadsField(),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
const outputSchema = lazySchema(() => z.object({ success: z.boolean(), message: z.string() }))

export const SendMessageTool: Tool<InputSchema, SendMessageToolOutput> = buildTool({
  name: SEND_MESSAGE_TOOL_NAME,
  searchHint: 'send a note to a running crewmate of this session; it never starts a finished one',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },
  isReadOnly: () => true,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return getPrompt()
  },
  async checkPermissions(input: Input) {
    return { behavior: 'allow' as const, updatedInput: input }
  },
  validateInput: validateCrewMessage,
  async call(input: Input, context: ToolUseContext) {
    const to = input.to.trim()
    const declared = declaredPayloads(input.payloads)
    if (!declared.ok) return { data: { success: false, message: `${declared.reason}. Nothing was sent.` } }
    const body = messageWithPayloads(input.message, declared.payloads)
    const self = selfAddressRefusalText(to, context, 'deliver to')
    if (self !== null) return { data: { success: false, message: self } }
    const address = await resolveCrewAddress(to, context)
    if (address.kind === 'main') {
      const sender = senderCrewmateTask(context)
      if (sender === undefined) {
        return {
          data: {
            success: false,
            message: `Cannot deliver to "${to}": that address names this session's own main agent, and only a background crewmate reaches its main agent there. Address a crewmate by the id its launch receipt names or by its name.`,
          },
        }
      }
      const board = swarmPeerMessage(context, 'main', input.message, false, false, declared.payloads)
      if (board.handled) return { data: board.result! }
      enqueueMessageToMainAgent({
        fromTaskId: sender.id,
        description: sender.description,
        text: body,
      })
      return {
        data: {
          success: true,
          message:
            'Delivered to the main agent; it reads it at its next tool boundary, or between turns starts a turn for it.',
        },
      }
    }
    if (address.kind === 'unknown') {
      return { data: { success: false, message: await unknownCrewmateRefusal(to, context, 'deliver to') } }
    }
    const resolvedSelf = selfAddressRefusalText(to, context, 'deliver to', address.agentId)
    if (resolvedSelf !== null) return { data: { success: false, message: resolvedSelf } }
    if (address.task?.status === 'running') {
      const board = swarmPeerMessage(context, address.agentId, input.message, false, false, declared.payloads)
      if (board.handled) return { data: board.result! }
      queuePendingMessage(
        address.agentId,
        messageNoticeFor(address.agentId, body, context),
        context.setAppStateForTasks ?? context.setAppState,
        { preservePause: swarmRoad(address.agentId) || swarmRoad(context.agentId) },
      )
      return {
        data: {
          success: true,
          message: `Delivered to ${address.who}${DELIVERED_MODEL_TAIL}`,
        },
      }
    }
    if (address.task === undefined && address.transcriptPath === null) {
      return {
        data: {
          success: false,
          message: `Crewmate ${address.who}: no running task by that id in this session and no transcript on disk — the crewmate may belong to another process, or its record was cleaned up. Address a live crewmate by the id its launch receipt names, or by the name its launch gave it.`,
        },
      }
    }
    const ended = await endedWords(address)
    return {
      data: {
        success: false,
        message: `Not delivered: ${address.who} has ${ended}${NOT_DELIVERED_MODEL_TAIL}`,
      },
    }
  },
  mapToolResultToToolResultBlockParam: mapMessageResult,
  renderToolUseMessage,
  renderToolResultMessage,
} satisfies ToolDef<InputSchema, SendMessageToolOutput>)
