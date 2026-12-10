import { JEV_EVAL_TOOL_NAME } from '../names/jevEval.js'
import type { ToolMeta } from '../toolMeta.js'

export interface JevEvalMetaInput {
  goal?: string
}

export const JEV_EVAL_TOOL_META: ToolMeta<JevEvalMetaInput> = {
  name: JEV_EVAL_TOOL_NAME,
  userFacingName: () => JEV_EVAL_TOOL_NAME,
  getActivityDescription(input) {
    return typeof input?.goal === 'string' && input.goal !== '' ? `JevEval: ${input.goal}` : 'JevEval'
  },
  isReadOnly: () => true,
}
