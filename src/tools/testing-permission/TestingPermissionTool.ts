import { z } from 'zod'

import { listedTool } from '../kit/listedTool.js'
import { TESTING_PERMISSION_TOOL_NAME } from '../kit/names/testingPermission.js'
import { TESTING_PERMISSION_TOOL_META } from '../kit/meta/testingPermission.js'
const inputSchema = z.strictObject({})

export type Input = z.infer<typeof inputSchema>

export const TestingPermissionTool = listedTool({
  name: TESTING_PERMISSION_TOOL_NAME,
  inputSchema,
  maxResultSizeChars: 100_000,
  isEnabled: () => process.env.NODE_ENV === 'test',
  isReadOnly: TESTING_PERMISSION_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  userFacingName: TESTING_PERMISSION_TOOL_META.userFacingName,
  description: async () => 'A test tool that always asks for permission.',
  prompt: async () =>
    'A test tool that always asks for permission before executing. It exists for end-to-end testing of the permission flow.',
  checkPermissions: async () => ({
    behavior: 'ask' as const,
    message: 'Run the testing permission tool?',
  }),
  mapToolResultToToolResultBlockParam(output: string, toolUseID: string) {
    return {
      type: 'tool_result' as const,
      tool_use_id: toolUseID,
      content: output,
    }
  },
})
