import { JEV_EVAL_TOOL_META, type JevEvalMetaInput } from '../../tools/kit/meta/jevEval.js'
import type { ToolView } from './contract.js'

type JevEvalShown = { text: string }

export const jevEvalToolView: ToolView<JevEvalMetaInput, JevEvalShown> = {
  name: JEV_EVAL_TOOL_META.name,
  userFacingName: JEV_EVAL_TOOL_META.userFacingName,
  getActivityDescription: JEV_EVAL_TOOL_META.getActivityDescription,
  renderToolUseMessage: input => (typeof input?.goal === 'string' ? input.goal : ''),
  renderToolResultMessage: output => (typeof output?.text === 'string' ? output.text : ''),
}
