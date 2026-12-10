import { TESTING_PERMISSION_TOOL_META } from '../../tools/kit/meta/testingPermission.js'
import type { ToolView } from './contract.js'

export const testingPermissionToolView: ToolView<Record<string, unknown>, string> = {
  name: TESTING_PERMISSION_TOOL_META.name,
  userFacingName: TESTING_PERMISSION_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
  renderToolUseProgressMessage: () => null,
  renderToolUseQueuedMessage: () => null,
  renderToolUseRejectedMessage: () => null,
  renderToolUseErrorMessage: () => null,
  renderToolResultMessage: () => null,
}
