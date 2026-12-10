import { DOCUMENT_TOOL_META } from '../../tools/kit/meta/document.js'
import type { ToolView } from './contract.js'

export const documentToolView: ToolView = {
  name: DOCUMENT_TOOL_META.name,
  userFacingName: DOCUMENT_TOOL_META.userFacingName,
  renderToolUseMessage: () => null,
}
