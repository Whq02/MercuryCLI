import type { ToolChecks, ToolUseContext } from '../../kit/tool.js'
import type { PermissionResult } from '../../../permissions/rules/permissions.js'
import { isRemotePath } from '../../../platform/remote-file-target/target.js'
import { checkWritePermissionForTool } from '../../../permissions/rules/filesystem.js'
import { EDIT_TOOL_NAME } from '../../kit/names/edit.js'
import { EditTool } from '../EditTool.js'
import type { FileEditInput } from '../schema.js'
import { validateEditInput } from './validate.js'

async function checkPermissions(input: FileEditInput, context: ToolUseContext): Promise<PermissionResult> {
  if (isRemotePath(input.file_path)) {
    const { remotePermission } = await import('../../../platform/remote-files/bridge.js')
    return remotePermission(EDIT_TOOL_NAME, input.file_path, null, input, context, 'edit')
  }
  return checkWritePermissionForTool(EditTool, input, context.getAppState().toolPermissionContext)
}

export const editChecks = { validateInput: validateEditInput, checkPermissions } satisfies ToolChecks<FileEditInput>
