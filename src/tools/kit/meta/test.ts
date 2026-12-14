import { TEST_TOOL_NAME } from '../names/test.js'
import type { ToolMeta } from '../toolMeta.js'

export const TEST_TOOL_META: ToolMeta<{ op?: string }> = {
  name: TEST_TOOL_NAME,
  userFacingName: () => 'Test',
  isReadOnly(input) {
    return input?.op === 'report' || input?.op === 'compare'
  },
}
