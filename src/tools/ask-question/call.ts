import type { ToolCall } from '../kit/tool.js'
import type { Input, Output } from './AskUserQuestionTool.js'

export const askUserQuestionCall: ToolCall<Input, Output> = async input => {
  return {
    data: {
      questions: input.questions,
      answers: input.answers ?? {},
      ...(input.annotations ? { annotations: input.annotations } : {}),
      ...(input.outcome ? { outcome: input.outcome } : {}),
    },
  }
}
