import { BLENDER_TOOL_META, type BlenderMetaInput } from '../../tools/kit/meta/blender.js'
import type { ToolView } from './contract.js'
import {
  renderBridgeToolResultMessage,
  renderBridgeToolUseErrorMessage,
  renderBridgeToolUseMessage,
} from './kit/bridgeToolRows.js'

export const blenderToolView: ToolView<BlenderMetaInput, { result?: string }> = {
  name: BLENDER_TOOL_META.name,
  userFacingName: BLENDER_TOOL_META.userFacingName,
  renderToolUseMessage: renderBridgeToolUseMessage,
  renderToolUseErrorMessage: renderBridgeToolUseErrorMessage,
  renderToolResultMessage: renderBridgeToolResultMessage,
}
