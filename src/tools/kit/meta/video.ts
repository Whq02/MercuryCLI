import { VIDEO_TOOL_NAME } from '../names/video.js'
import type { ToolMeta } from '../toolMeta.js'

export const VIDEO_TOOL_META: ToolMeta<{ prompt?: string }> = {
  name: VIDEO_TOOL_NAME,
  userFacingName: () => VIDEO_TOOL_NAME,
  isReadOnly: () => false,
}
