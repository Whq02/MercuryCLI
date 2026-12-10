import { blenderBridgeVerb } from '../../../integrations/blender-protocol/bridgeProtocol.js'
import { BLENDER_TOOL_NAME } from '../names/blender.js'
import type { ToolMeta } from '../toolMeta.js'

export interface BlenderMetaInput {
  op?: string
  args?: Record<string, unknown>
}

export const BLENDER_TOOL_META: ToolMeta<BlenderMetaInput> = {
  name: BLENDER_TOOL_NAME,
  userFacingName: () => 'Blender',
  isReadOnly(input) {
    const op = input?.op
    return op !== undefined && (blenderBridgeVerb(op)?.cls === 'read' || op === 'blender_status')
  },
}
