import { ASK_ADVISOR_TOOL_META, type AskAdvisorMetaInput } from '../../tools/kit/meta/askAdvisor.js'
import type { ToolView } from './contract.js'

type AskAdvisorShown = { text: string }

export const askAdvisorToolView: ToolView<AskAdvisorMetaInput, AskAdvisorShown> = {
  name: ASK_ADVISOR_TOOL_META.name,
  userFacingName: ASK_ADVISOR_TOOL_META.userFacingName,
  getActivityDescription: ASK_ADVISOR_TOOL_META.getActivityDescription,
  renderToolUseMessage: input => (typeof input?.question === 'string' ? input.question : ''),
  renderToolResultMessage: output => (typeof output?.text === 'string' ? output.text : ''),
}
