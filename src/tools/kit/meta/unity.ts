import { unityBridgeVerb } from '../../../integrations/unity-protocol/bridgeProtocol.js'
import { UNITY_TOOL_NAME } from '../names/unity.js'
import type { ToolMeta } from '../toolMeta.js'

export interface UnityMetaInput {
  op?: string
  args?: Record<string, unknown>
}

export const UNITY_TOOL_META: ToolMeta<UnityMetaInput> = {
  name: UNITY_TOOL_NAME,
  userFacingName: () => 'Unity',
  isReadOnly(input) {
    const op = input?.op
    return op !== undefined && (unityBridgeVerb(op)?.cls === 'read' || op === 'unity_status')
  },
}
