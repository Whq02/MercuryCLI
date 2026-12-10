import { GIT_TOOL_NAME } from '../names/git.js'
import type { ToolMeta } from '../toolMeta.js'

const GIT_MUTATING_OPS = new Set(['apply', 'stage', 'restore', 'resolve'])

export const GIT_TOOL_META: ToolMeta<{ op?: string }> = {
  name: GIT_TOOL_NAME,
  userFacingName: () => 'Git',
  isReadOnly(input) {
    return !(typeof input?.op === 'string' && GIT_MUTATING_OPS.has(input.op))
  },
}
