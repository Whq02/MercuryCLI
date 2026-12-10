import { REWIND_TOOL_NAME } from '../names/rewind.js'
import type { ToolMeta } from '../toolMeta.js'

export interface RewindMetaInput {
  report?: string
}

export const REWIND_TOOL_META: ToolMeta<RewindMetaInput> = {
  name: REWIND_TOOL_NAME,
  userFacingName: () => 'Rewind',
  getActivityDescription: () => 'Rewinding to the checkpoint',
  isReadOnly: () => true,
}
