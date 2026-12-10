import { ASEPRITE_TOOL_NAME } from '../names/aseprite.js'
import type { ToolMeta } from '../toolMeta.js'

export const ASEPRITE_TOOL_META: ToolMeta<{ op?: string }> = {
  name: ASEPRITE_TOOL_NAME,
  userFacingName: () => 'Aseprite',
  isReadOnly(input) {
    return (
      input?.op === 'status' ||
      input?.op === 'info' ||
      input?.op === 'render' ||
      input?.op === 'describe' ||
      input?.op === 'palette-check'
    )
  },
}
