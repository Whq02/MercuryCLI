import { CONTEXT_LEFT_TOOL_META } from '../../tools/kit/meta/contextLeft.js'
import type { ToolView } from './contract.js'

type ContextLeftShown = { text: string }

export const contextLeftToolView: ToolView<Record<string, unknown>, ContextLeftShown> = {
  name: CONTEXT_LEFT_TOOL_META.name,
  userFacingName: CONTEXT_LEFT_TOOL_META.userFacingName,
  getActivityDescription: CONTEXT_LEFT_TOOL_META.getActivityDescription,
  renderToolUseMessage: () => null,
  renderToolResultMessage: output => (typeof output?.text === 'string' ? output.text : ''),
}
