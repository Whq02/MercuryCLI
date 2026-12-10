import { vulcanOp } from '../../../integrations/vulcan-optable/optable.generated.js'
import { GODOT_TOOL_NAME } from '../names/godot.js'
import type { ToolMeta } from '../toolMeta.js'

export interface GodotMetaInput {
  op?: string
  args?: Record<string, unknown>
}

export const GODOT_TOOL_META: ToolMeta<GodotMetaInput> = {
  name: GODOT_TOOL_NAME,
  userFacingName: () => 'Godot',
  isReadOnly(input) {
    const op = input?.op
    return op !== undefined && vulcanOp(op)?.cls === 'read'
  },
}
