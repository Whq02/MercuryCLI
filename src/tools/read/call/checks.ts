import type { ToolChecks, ToolUseContext } from '../../kit/tool.js'
import type { PermissionResult } from '../../../permissions/rules/permissions.js'
import { isRemotePath } from '../../../platform/remote-file-target/target.js'
import { getCwd } from '../../../platform/files/cwd.js'
import { referenceReadDecision } from '../../../integrations/resources/referencePaths.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import { READ_TOOL_NAME } from '../../kit/names/read.js'
import { parseReadQueryTarget } from '../readQueryTarget.js'
import { classifyReadTarget, readTargetsEnabled } from '../readTarget.js'
import { ReadTool } from '../ReadTool.js'
import type { Input } from './schema.js'
import { remoteAlso } from './target.js'
import { validateReadInput } from './validate.js'

async function checkPermissions(input: Input, context: ToolUseContext): Promise<PermissionResult> {
  const query = parseReadQueryTarget(input.file_path)
  if (query !== null) {
    const verdict = await checkPermissions(
      { ...input, file_path: query.source },
      context,
    )
    if (verdict.behavior === 'allow') {
      return { ...verdict, updatedInput: input }
    }
    return verdict
  }
  if (isRemotePath(input.file_path)) {
    const { remotePermission } = await import('../../../platform/remote-files/bridge.js')
    return remotePermission(
      READ_TOOL_NAME,
      input.file_path,
      remoteAlso(input.file_path.trim()),
      input,
      context,
      'read',
    )
  }
  const permissionContext = context.getAppState().toolPermissionContext
  if (readTargetsEnabled() && classifyReadTarget(input.file_path).kind === 'resource') {
    const decision = await referenceReadDecision(
      READ_TOOL_NAME,
      input.file_path.trim(),
      input,
      permissionContext,
      getCwd(),
    )
    return decision ?? { behavior: 'allow', updatedInput: input }
  }
  return checkReadPermissionForTool(ReadTool, input, permissionContext)
}

export const readChecks = { validateInput: validateReadInput, checkPermissions } satisfies ToolChecks<Input>
