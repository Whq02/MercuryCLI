import type { Tool, ToolUseContext } from '../../../tools/kit/tool.js'
import type { AssistantMessage } from '../../../engine/message-shapes/message.js'
import type { PermissionAskDecision, PermissionDenyDecision, PermissionDecision } from '../permissions.js'
import { logForDebugging } from '../../../platform/logs/debugLog.js'
import { tellHooksHowAToolIsPermitted } from '../../../integrations/event-hooks/toolPermission.js'
import { decideRuleBasedPermissions } from './engine.js'
import { decideToolPermissionWithModes } from './wrapper.js'

export async function hasPermissionsToUseTool(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolUseContext,
  assistantMessage: AssistantMessage,
  toolUseID: string,
): Promise<PermissionDecision> {
  const { decision, engineTrace, wrapper } = await decideToolPermissionWithModes(
    tool,
    input,
    context,
    assistantMessage,
    toolUseID,
  )
  logForDebugging(
    `permission decision for ${tool.name}: ${decision.behavior} — ${JSON.stringify({ engine: engineTrace, wrapper })}`,
  )
  return decision
}

tellHooksHowAToolIsPermitted(hasPermissionsToUseTool)

export async function checkRuleBasedPermissions(
  tool: Tool,
  input: Record<string, unknown>,
  context: ToolUseContext,
): Promise<PermissionAskDecision | PermissionDenyDecision | null> {
  const { decision } = await decideRuleBasedPermissions(tool, input, context)
  return decision
}
