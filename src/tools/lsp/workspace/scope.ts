import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import type { ToolUseContext } from '../../kit/tool.js'
import { LSP_TOOL_BY_NAME } from '../lspTools.js'

export function scopeFor(context: ToolUseContext, explicit: readonly string[]) {
  const approved = new Set(explicit)
  const decided = new Map<string, boolean>()
  const allow = (filePath: string): boolean => {
    let allowed = decided.get(filePath)
    if (allowed === undefined) {
      const { behavior } = checkReadPermissionForTool(LSP_TOOL_BY_NAME.LspRead, { filePath }, context.getAppState().toolPermissionContext)
      decided.set(filePath, allowed = behavior === 'allow' || (behavior === 'ask' && approved.has(filePath)))
    }
    return allowed
  }
  return { allow, signal: context.abortController.signal }
}
