import { UNITY_TOOL_META, type UnityMetaInput } from '../../tools/kit/meta/unity.js'
import type { ToolView } from './contract.js'
import {
  renderBridgeToolResultMessage,
  renderBridgeToolUseErrorMessage,
  renderBridgeToolUseMessage,
} from './kit/bridgeToolRows.js'

export const unityToolView: ToolView<UnityMetaInput, { result?: string }> = {
  name: UNITY_TOOL_META.name,
  userFacingName: UNITY_TOOL_META.userFacingName,
  renderToolUseMessage: renderBridgeToolUseMessage,
  renderToolUseErrorMessage: renderBridgeToolUseErrorMessage,
  renderToolResultMessage: renderBridgeToolResultMessage,
}
