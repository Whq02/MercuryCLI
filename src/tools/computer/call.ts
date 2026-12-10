import type { ToolCall } from '../kit/tool.js'
import type { Input, Output } from './call/schema.js'
import { computerAnswer } from './call/call.js'
import { ComputerTool } from './ComputerTool.js'

export const computerCall: ToolCall<Input, Output> = (input, context, canUseTool, parentAssistantMessage) => {
  return computerAnswer(ComputerTool, input, context, canUseTool, parentAssistantMessage)
}
