import { SKILL_TOOL_NAME } from '../names/skill.js'
import type { ToolMeta } from '../toolMeta.js'

export const SKILL_TOOL_META: ToolMeta<{ skill?: string }> = {
  name: SKILL_TOOL_NAME,
  userFacingName: () => SKILL_TOOL_NAME,
  isReadOnly: () => false,
}
