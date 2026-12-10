import { STRUCTURE_TOOL_NAME } from '../names/structure.js'
import type { ToolMeta } from '../toolMeta.js'

export const STRUCTURE_TOOL_META: ToolMeta<{ op?: string }> = {
  name: STRUCTURE_TOOL_NAME,
  userFacingName: () => 'Structure',
  isReadOnly(input) {
    return input?.op !== 'apply'
  },
}
