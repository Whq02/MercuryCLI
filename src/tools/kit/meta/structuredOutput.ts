import { STRUCTURED_OUTPUT_TOOL_NAME } from '../names/structuredOutput.js'
import type { ToolMeta } from '../toolMeta.js'

export const STRUCTURED_OUTPUT_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: STRUCTURED_OUTPUT_TOOL_NAME,
  userFacingName: () => STRUCTURED_OUTPUT_TOOL_NAME,
  isReadOnly: () => true,
}
