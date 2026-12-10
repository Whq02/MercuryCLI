import type { ToolCall } from '../kit/tool.js'
import { TESTING_PERMISSION_TOOL_NAME } from '../kit/names/testingPermission.js'
import type { Input } from './TestingPermissionTool.js'

export const testingPermissionCall: ToolCall<Input, string> = async () => ({
  data: `${TESTING_PERMISSION_TOOL_NAME} executed successfully`,
})
