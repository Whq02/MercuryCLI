import { COPYEDIT_TOOL_NAME } from '../names/copyedit.js'
import type { ToolMeta } from '../toolMeta.js'

export const COPYEDIT_TOOL_META: ToolMeta<{ text?: string }> = {
  name: COPYEDIT_TOOL_NAME,
  userFacingName: () => COPYEDIT_TOOL_NAME,
  isReadOnly: () => true,
}
