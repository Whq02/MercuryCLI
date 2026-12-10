import { JOURNEY_TOOL_NAME } from '../names/journey.js'
import type { ToolMeta } from '../toolMeta.js'

export const JOURNEY_TOOL_META: ToolMeta<{ op?: string }> = {
  name: JOURNEY_TOOL_NAME,
  userFacingName: () => 'Journey',
  isReadOnly(input) {
    return input?.op !== 'run'
  },
}
