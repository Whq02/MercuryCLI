import { ASK_ADVISOR_TOOL_NAME } from '../names/askAdvisor.js'
import type { ToolMeta } from '../toolMeta.js'

export interface AskAdvisorMetaInput {
  question?: string
}

export const ASK_ADVISOR_TOOL_META: ToolMeta<AskAdvisorMetaInput> = {
  name: ASK_ADVISOR_TOOL_NAME,
  userFacingName: () => ASK_ADVISOR_TOOL_NAME,
  getActivityDescription(input) {
    return typeof input?.question === 'string' && input.question !== '' ? `Asking the advisor: ${input.question.slice(0, 80)}` : 'Asking the advisor'
  },
  isReadOnly: () => true,
}
