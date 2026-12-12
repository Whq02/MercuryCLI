import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import type { ToolUseContext } from '../../kit/tool.js'
import { LSP_TOOL_BY_NAME } from '../lspTools.js'

export function scopeFor(context: ToolUseContext, explicit: readonly string[]) {
  const approved = new Set(explicit)
  const allow = (filePath: string): boolean => {
    const { behavior } = checkReadPermissionForTool(LSP_TOOL_BY_NAME.LspRead, { filePath }, context.getAppState().toolPermissionContext)
    return behavior === 'allow' || (behavior === 'ask' && approved.has(filePath))
  }
  return { allow, signal: context.abortController.signal }
}
