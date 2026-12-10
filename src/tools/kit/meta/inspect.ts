import { INSPECT_TOOL_NAME } from '../names/inspect.js'
import type { ToolMeta } from '../toolMeta.js'

export interface InspectMetaInput {
  ref?: string
}

export const INSPECT_TOOL_META: ToolMeta<InspectMetaInput> = {
  name: INSPECT_TOOL_NAME,
  userFacingName: () => 'Inspect',
  getToolUseSummary(input) {
    return input?.ref ?? null
  },
  isReadOnly: () => true,
}
