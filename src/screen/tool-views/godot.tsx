import { GODOT_TOOL_META, type GodotMetaInput } from '../../tools/kit/meta/godot.js'
import type { ToolView } from './contract.js'
import {
  renderBridgeToolResultMessage,
  renderBridgeToolUseErrorMessage,
  renderBridgeToolUseMessage,
} from './kit/bridgeToolRows.js'

export const godotToolView: ToolView<GodotMetaInput, { result?: string }> = {
  name: GODOT_TOOL_META.name,
  userFacingName: GODOT_TOOL_META.userFacingName,
  renderToolUseMessage: renderBridgeToolUseMessage,
  renderToolUseErrorMessage: renderBridgeToolUseErrorMessage,
  renderToolResultMessage: renderBridgeToolResultMessage,
}
