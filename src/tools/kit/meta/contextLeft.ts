import { CONTEXT_LEFT_TOOL_NAME } from '../names/contextLeft.js'
import type { ToolMeta } from '../toolMeta.js'

export const CONTEXT_LEFT_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: CONTEXT_LEFT_TOOL_NAME,
  userFacingName: () => CONTEXT_LEFT_TOOL_NAME,
  getActivityDescription: () => 'Measuring the context window',
  isReadOnly: () => true,
}
