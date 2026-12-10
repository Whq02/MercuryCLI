import type { ToolChecks, ToolUseContext, ValidationResult } from '../../kit/tool.js'
import type { PermissionResult } from '../../../permissions/rules/permissions.js'
import { isRemotePath } from '../../../platform/remote-file-target/target.js'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import { checkWritePermissionForTool, matchingRuleForInput } from '../../../permissions/rules/filesystem.js'
import { windowsPathNeedsPermission } from '../../../permissions/rules/windowsPath.js'
import { ruleSentence } from '../../../permissions/rules/ruleReason.js'
import { memoryWriteRefusal } from '../../../sessions/memory-shapes/memoryFileDetection.js'
import { getFsImplementation } from '../../../platform/files/fsOperations.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { WRITE_TOOL_NAME } from '../../kit/names/write.js'
import {
  hostPathOfWriteTarget,
  parseStructuredWriteTarget,
  prepareSqliteDeletion,
  sqliteRowReadRefusal,
  structuredTargetRefusal,
} from '../structuredTargets.js'
import { WriteTool } from '../WriteTool.js'
import type { Input } from './schema.js'

export const writeChecks = {
  async checkPermissions(input: Input, context: ToolUseContext): Promise<PermissionResult> {
    if (isRemotePath(input.file_path)) {
      const { remotePermission } = await import('../../../platform/remote-files/bridge.js')
      return remotePermission(WRITE_TOOL_NAME, input.file_path, null, input, context, 'edit')
    }
    return checkWritePermissionForTool(
      WriteTool,
      input,
      context.getAppState().toolPermissionContext,
    )
  },
  async validateInput(input: Input, context: ToolUseContext): Promise<ValidationResult> {
    const pathRefusal = controlCharacterPathRefusal(input.file_path)
    if (pathRefusal !== null) {
      return { result: false, message: pathRefusal, errorCode: 1 }
    }
    if (isRemotePath(input.file_path)) {
      const { remoteEntryRefusal, remoteValidation } = await import('../../../platform/remote-files/bridge.js')
      const entryRefusal = remoteEntryRefusal(input.file_path.trim())
      if (entryRefusal !== null) {
        return { result: false, message: entryRefusal, errorCode: 1 }
      }
      return remoteValidation(input.file_path, null, 'edit', 'Writing to', context)
    }
    const structuredTarget = parseStructuredWriteTarget(input.file_path)
    const expandedHostPath =
      structuredTarget !== null ? structuredTarget.hostPath : hostPathOfWriteTarget(input.file_path)
    const permissionContext = context.getAppState().toolPermissionContext
    if (structuredTarget !== null && structuredTarget.kind === 'sqlite-row' && structuredTarget.deleting) {
      const writeCheck = checkWritePermissionForTool(
        { name: WRITE_TOOL_NAME, getPath: () => structuredTarget.hostPath },
        input,
        permissionContext,
      )
      if (writeCheck.behavior === 'deny') {
        return { result: false, message: writeCheck.message, errorCode: 1 }
      }
    }
    const editDeny = matchingRuleForInput(expandedHostPath, permissionContext, 'edit', 'deny')
    if (editDeny) {
      return {
        result: false,
        message: ruleSentence(`Writing to ${input.file_path}`, 'deny', editDeny),
        errorCode: 1,
      }
    }
    const memoryRefusal = memoryWriteRefusal(expandedHostPath)
    if (memoryRefusal) {
      return { result: false, message: memoryRefusal, errorCode: 3 }
    }
    if (structuredTarget !== null) {
      const readRefusal = sqliteRowReadRefusal(structuredTarget, input, context)
      if (readRefusal !== null) return readRefusal
      const targetRefusal = structuredTargetRefusal(structuredTarget, 'write')
      if (targetRefusal !== null) return targetRefusal
      if (structuredTarget.kind === 'sqlite-row' && structuredTarget.deleting) {
        try {
          prepareSqliteDeletion(structuredTarget, input.content, context)
        } catch (error) {
          return {
            result: false,
            message: error instanceof Error ? error.message : String(error),
            errorCode: 4,
          }
        }
      }
      return { result: true }
    }
    if (windowsPathNeedsPermission(expandedHostPath)) {
      return { result: true }
    }
    try {
      const stats = await getFsImplementation().stat(expandedHostPath)
      if (stats.isDirectory()) {
        return {
          result: false,
          message: `The path is a directory, not a file: ${input.file_path}`,
          errorCode: 2,
        }
      }
    } catch (error) {
      passedOver(error)
      return { result: true }
    }
    return { result: true }
  },
} satisfies ToolChecks<Input>
