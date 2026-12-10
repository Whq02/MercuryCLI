import type { z } from 'zod/v4'
import { getSessionId } from '../../boot/process-state/processState.js'
import { askAdvisor } from '../../models/advisor/askAdvisor.js'
import type { ToolCall, ToolUseContext, ToolChecks } from '../kit/tool.js'
import type { InputSchema, AskAdvisorOutput } from './AskAdvisorTool.js'

function askAdvisorAgentId(context: Pick<ToolUseContext, 'agentId'>): string {
  return context.agentId !== undefined && context.agentId !== '' ? String(context.agentId) : String(getSessionId())
}

function askAdvisorRefusedText(reason: string): string {
  return `The advisor did not answer: ${reason}. Decide with what you have and say so.`
}

async function askAdvisorAnswer(question: string, context: ToolUseContext): Promise<AskAdvisorOutput> {
  const seat = context.agentKind ?? (context.agentId ? 'crewmate' : 'main')
  const result = await askAdvisor(askAdvisorAgentId(context), question, context.messages, { seat, signal: context.abortController.signal })
  if (!result.ok) return { status: 'refused', text: askAdvisorRefusedText(result.reason) }
  return { status: 'ok', text: result.reply, model: result.model }
}

export const askAdvisorCall: ToolCall<z.infer<InputSchema>, AskAdvisorOutput> = async (input, context) => {
  return { data: await askAdvisorAnswer(input.question, context) }
}

export const askAdvisorChecks = {
  async checkPermissions(input) {
    return { behavior: 'allow' as const, updatedInput: input }
  },
} satisfies ToolChecks
