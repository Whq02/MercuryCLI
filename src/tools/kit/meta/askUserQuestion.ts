import { ASK_USER_QUESTION_TOOL_NAME } from '../names/askUserQuestion.js'
import type { ToolMeta } from '../toolMeta.js'

export const DISCUSS_OPTION_LABEL = 'Chat about this'

export function lookupFor<T>(
  record: Record<string, T> | undefined,
  question: { id?: string; question: string },
): T | undefined {
  if (!record) return undefined
  if (question.id !== undefined && question.id in record) {
    return record[question.id]
  }
  return record[question.question]
}

export const ASK_USER_QUESTION_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: ASK_USER_QUESTION_TOOL_NAME,
  userFacingName: () => '',
  isReadOnly: () => true,
}
