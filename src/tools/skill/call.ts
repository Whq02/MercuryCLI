import { clearInvokedSkillsForAgent } from '../../boot/process-state/processState.js'
import { INTERRUPT_MESSAGE } from '../../engine/message-shapes/rejectionText.js'
import { findCommand } from '../../commands/catalogue/commands.js'
import { COMMAND_MESSAGE_TAG } from '../../engine/message-shapes/messageTags.js'
import type { CanUseToolFn, ToolCall, ToolCallProgress, ToolUseContext } from '../kit/tool.js'
import { getCommandName, type Command, type PromptCommand } from '../../commands/catalogue/command.js'
import type { AssistantMessage, Message } from '../../engine/message-shapes/message.js'
import type { SkillToolProgress } from '../kit/toolProgress.js'
import {
  createGetAppStateWithAllowedTools,
  extractResultText,
  prepareForkedCommandContext,
} from '../../crew/agents/forkedAgent.js'
import { normalizeMessages } from '../../engine/messages/messages.js'
import { resolveSkillModelOverride } from '../../models/catalogue/engineModel.js'
import { recordSkillUsage } from '../../integrations/skills/skillUsage.js'
import { createAgentId } from '../../platform/primitives/uuid.js'
import { runCrewmate } from '../crewmate/runCrewmate.js'
import { evaluateLaunchAuthority } from '../../daemon/switchboard/launchAuthority.js'
import { getToolUseIDFromParentMessage, tagMessagesWithToolUseID } from '../kit/toolUseIds.js'
import { SKILL_TOOL_NAME } from '../kit/names/skill.js'
import { processPromptSlashCommand } from '../../engine/user-input/processSlashCommand.js'
import {
  FORK_CONTEXT_REFUSAL,
  getCommandUniverse,
  isPromptCommand,
  normalizeSkillName,
  unknownSkillMessage,
  type Input,
  type Output,
} from './SkillTool.js'

function expansionBodyOf(message: Message): string | null {
  if (message.type !== 'user' || message.isMeta !== true || !Array.isArray(message.message.content)) return null
  const text = message.message.content
    .map(block => (block.type === 'text' ? (block as { text: string }).text : ''))
    .join('\n')
  return text.trim() === '' ? null : text
}

function messageCarriesToolActivity(message: Message): boolean {
  if (message.type !== 'assistant' && message.type !== 'user') return false
  const content = message.message.content
  if (!Array.isArray(content)) return false
  return content.some(block => {
    const type = (block as { type?: string }).type
    return type === 'tool_use' || type === 'tool_result'
  })
}

function refusedExpansionError(
  name: string,
  processed: { messages: ReadonlyArray<{ type: string; message?: { content?: unknown } }>; resultText?: string },
): Error {
  const texts = processed.messages
    .filter(message => message.type === 'user')
    .map(message => (typeof message.message?.content === 'string' ? message.message.content : ''))
    .filter(text => text !== '' && !text.startsWith('<command-name>'))
  if (texts.includes(INTERRUPT_MESSAGE)) {
    const error = new Error(`Skill /${name} was interrupted before it finished.`)
    error.name = 'AbortError'
    return error
  }
  const reason = [...texts, ...(processed.resultText !== undefined ? [processed.resultText] : [])].join('\n').trim()
  return new Error(reason === '' ? `Skill /${name} did not run (the processor answered nothing to query and gave no reason).` : `Skill /${name} failed: ${reason}`)
}

async function runForkedSkill(
  command: Command & PromptCommand,
  commandName: string,
  args: string,
  context: ToolUseContext,
  canUseTool: CanUseToolFn,
  parentAssistantMessage: AssistantMessage,
  parentToolUseID: string | undefined,
  onProgress?: ToolCallProgress<SkillToolProgress>,
): Promise<{ data: Output }> {
  const authority = evaluateLaunchAuthority('subagents')
  if (!authority.allowed) {
    throw new Error(authority.reason)
  }
  const agentId = createAgentId()
  try {
    const { skillContent, modifiedGetAppState, baseAgent, promptMessages } =
      await prepareForkedCommandContext(command, args, context)
    const agentDefinition =
      command.effort !== undefined
        ? { ...baseAgent, effort: command.effort }
        : baseAgent
    const forkContext: ToolUseContext = {
      ...context,
      getAppState: modifiedGetAppState,
    }
    const collected: Message[] = []
    const progressToolUseID = parentToolUseID ?? parentAssistantMessage.uuid
    for await (const emitted of runCrewmate({
      agentDefinition,
      promptMessages,
      toolUseContext: forkContext,
      canUseTool,
      isAsync: false,
      querySource: 'agent:custom',
      ...(command.model ? { model: command.model } : {}),
      availableTools: context.options.tools,
      override: { agentId },
    })) {
      collected.push(emitted)
      if (onProgress) {
        const normalized = normalizeMessages([emitted])
        for (const row of normalized) {
          if (
            (row.type === 'assistant' || row.type === 'user') &&
            messageCarriesToolActivity(row)
          ) {
            onProgress({
              toolUseID: progressToolUseID,
              data: {
                type: 'skill_progress',
                message: row,
                prompt: skillContent,
                agentId,
              },
            })
          }
        }
      }
    }
    const result = extractResultText(collected, 'Skill execution completed.')
    return {
      data: {
        success: true,
        commandName,
        status: 'forked',
        agentId,
        result,
      },
    }
  } finally {
    clearInvokedSkillsForAgent(agentId)
  }
}

async function runInlineSkill(
  name: string,
  command: Command & PromptCommand,
  commandName: string,
  args: string,
  commands: Command[],
  context: ToolUseContext,
  parentToolUseID: string | undefined,
): Promise<{
  data: Output
  newMessages: Message[]
  contextModifier: (ctx: ToolUseContext) => ToolUseContext
}> {
  const processed = await processPromptSlashCommand(name, args, commands, context)
  if (!processed.shouldStartTurn) {
    throw refusedExpansionError(name, processed)
  }
  const allowedTools: string[] = processed.allowedTools ?? []
  const model: string | undefined = processed.model
  const effort = command.effort
  const commandOpenTag = `<${COMMAND_MESSAGE_TAG}>`
  const filtered: Message[] = processed.messages.filter(msg => {
    if (msg.type === 'progress') return false
    if (
      msg.type === 'user' &&
      typeof msg.message.content === 'string' &&
      msg.message.content.includes(commandOpenTag)
    ) {
      return false
    }
    return true
  })
  const existingBodies = new Set<string>()
  for (const msg of context.messages) {
    const body = expansionBodyOf(msg)
    if (body !== null) existingBodies.add(body)
  }
  let alreadyLoaded = false
  const deduped: Message[] = []
  for (const msg of filtered) {
    const body = expansionBodyOf(msg)
    if (body !== null && existingBodies.has(body)) {
      alreadyLoaded = true
      continue
    }
    deduped.push(msg)
  }
  const newMessages = tagMessagesWithToolUseID(deduped, parentToolUseID)
  const contextModifier = (ctx: ToolUseContext): ToolUseContext => {
    if (allowedTools.length === 0 && !model && effort === undefined) {
      return ctx
    }
    let nextGetAppState = ctx.getAppState
    if (allowedTools.length > 0) {
      nextGetAppState = createGetAppStateWithAllowedTools(nextGetAppState, allowedTools)
    }
    if (effort !== undefined) {
      const prevGetAppState = nextGetAppState
      nextGetAppState = () => ({
        ...prevGetAppState(),
        effortValue: effort,
      })
    }
    return {
      ...ctx,
      getAppState: nextGetAppState,
      ...(model
        ? {
            options: {
              ...ctx.options,
              engineModel: resolveSkillModelOverride(model, ctx.options.engineModel),
            },
          }
        : {}),
    }
  }
  return {
    data: {
      success: true,
      commandName,
      ...(allowedTools.length > 0 ? { allowedTools } : {}),
      ...(model ? { model } : {}),
      ...(alreadyLoaded ? { alreadyLoaded: true as const } : {}),
    },
    newMessages,
    contextModifier,
  }
}

export const skillCall: ToolCall<Input, Output, SkillToolProgress> = async (
  input,
  context,
  canUseTool,
  parentAssistantMessage,
  onProgress,
) => {
  const name = normalizeSkillName(input.skill)
  const commands = await getCommandUniverse(context)
  const command = findCommand(name, commands)
  if (!command || !isPromptCommand(command)) {
    throw new Error(unknownSkillMessage(name, commands))
  }
  if (context.agentId !== undefined && command.context === 'fork') {
    throw new Error(FORK_CONTEXT_REFUSAL)
  }
  recordSkillUsage(name)
  const parentToolUseID = getToolUseIDFromParentMessage(parentAssistantMessage, SKILL_TOOL_NAME)
  const args = input.args ?? ''
  const commandName = getCommandName(command)
  if (command.context === 'fork') {
    return runForkedSkill(
      command,
      commandName,
      args,
      context,
      canUseTool,
      parentAssistantMessage,
      parentToolUseID,
      onProgress,
    )
  }
  return runInlineSkill(name, command, commandName, args, commands, context, parentToolUseID)
}
