import { TESTING_PERMISSION_TOOL_NAME } from '../names/testingPermission.js'
import type { ToolMeta } from '../toolMeta.js'

export const TESTING_PERMISSION_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: TESTING_PERMISSION_TOOL_NAME,
  userFacingName: () => TESTING_PERMISSION_TOOL_NAME,
  isReadOnly: () => true,
}
