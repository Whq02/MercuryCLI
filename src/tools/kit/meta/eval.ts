import { EVAL_TOOL_NAME } from '../names/eval.js'
import type { ToolMeta } from '../toolMeta.js'

export interface EvalMetaInput {
  language?: string
  title?: string
  code?: string
  reset?: boolean
}

export const EVAL_TOOL_META: ToolMeta<EvalMetaInput> = {
  name: EVAL_TOOL_NAME,
  userFacingName: () => EVAL_TOOL_NAME,
  getActivityDescription: input => (input?.language ? `Running a ${input.language} cell` : 'Running an eval cell'),
  isReadOnly: () => false,
}
