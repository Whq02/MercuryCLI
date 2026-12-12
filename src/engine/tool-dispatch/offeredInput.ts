import { isDeepStrictEqual } from 'node:util'
import type { AnyObject, Tool, ToolUseContext } from '../../tools/kit/tool.js'
import type { PermissionAskDecision, PermissionDenyDecision } from '../../permissions/rules/permissions.js'
import { checkRuleBasedPermissions } from '../../permissions/rules/decision/decisionDoor.js'
import { formatZodValidationError } from '../../tools/kit/toolErrors.js'

export type OfferedInputReading =
  | { behavior: 'deny'; decision: PermissionDenyDecision }
  | { behavior: 'read'; input: AnyObject; objection: PermissionAskDecision | null }

export function isChangedInput(offered: AnyObject | undefined, asked: AnyObject): offered is AnyObject {
  return offered !== undefined && offered !== asked && !isDeepStrictEqual(offered, asked)
}

function changedCallRefusal(tool: Tool, words: string): OfferedInputReading {
  const message = `The ${tool.name} call was changed before it ran, and the changed call was refused: ${words}`
  return { behavior: 'deny', decision: { behavior: 'deny', message, decisionReason: { type: 'other', reason: message } } }
}

export async function readOfferedInput(tool: Tool, asked: AnyObject, offered: AnyObject, context: ToolUseContext): Promise<OfferedInputReading> {
  let input = offered
  if (isChangedInput(offered, asked)) {
    const parsed = tool.inputSchema.safeParse(offered)
    if (!parsed.success) return changedCallRefusal(tool, formatZodValidationError(tool.name, parsed.error, tool.inputJSONSchema))
    input = parsed.data as AnyObject
    const validation = await tool.validateInput?.(input, context)
    if (validation?.result === false) return changedCallRefusal(tool, validation.message)
  }
  const objection = await checkRuleBasedPermissions(tool, input, context)
  if (objection?.behavior === 'deny') return { behavior: 'deny', decision: objection }
  return { behavior: 'read', input, objection }
}
