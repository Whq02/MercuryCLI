import { LAUNCH_TOOL_NAME } from '../names/launch.js'
import type { ToolMeta } from '../toolMeta.js'

export const LAUNCH_TOOL_META: ToolMeta<{ op?: string }> = {
  name: LAUNCH_TOOL_NAME,
  userFacingName: () => 'Launch',
  isReadOnly(input) {
    return input?.op === 'list' || input?.op === 'inspect' || input?.op === 'last'
  },
}
