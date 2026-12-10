import { listedCheck, listedTool } from '../kit/listedTool.js'
import { mintFileAnchor } from '../engines/change-transaction/snapshotAnchor.js'
import { isRemotePath, remoteIdentity } from '../../platform/remote-file-target/target.js'
import { getCwd } from '../../platform/files/cwd.js'
import { hasControlCharacter } from '../../platform/files/path.js'
import { windowsPathNeedsPermission } from '../../permissions/rules/windowsPath.js'
import { expandStructuredTargetPath, hostPathOfWriteTarget } from '../../platform/files/sqliteTargetPreview.js'
import { isSqliteRowTarget } from '../kit/sqliteRowTarget.js'
import { sqliteRowRewindNote } from './rowRewind.js'
import { WRITE_TOOL_NAME, getWriteToolDescription } from '../kit/names/write.js'
import { WRITE_TOOL_META } from '../kit/meta/write.js'
import { inputSchema, outputSchema, type Input, type Output } from './call/schema.js'

export type { FileWriteInput, Output } from './call/schema.js'

const APPLIED_NO_REREAD_NOTE =
  'The change is applied and its lines count as read (a failed call would have errored); no Read is needed before the next edit.'

export const WriteTool = listedTool({
  name: WRITE_TOOL_NAME,
  strict: true,
  straightQuoteInputs: ['file_path'],
  maxResultSizeChars: 100_000,
  inputSchema,
  outputSchema,
  async description() {
    return 'Writes a file to the local filesystem.'
  },
  async prompt() {
    return getWriteToolDescription()
  },
  isReadOnly: WRITE_TOOL_META.isReadOnly,
  userFacingName: WRITE_TOOL_META.userFacingName,
  getToolUseSummary: WRITE_TOOL_META.getToolUseSummary,
  getActivityDescription: WRITE_TOOL_META.getActivityDescription,
  extractSearchText: () => '',
  getPath(input?: { file_path?: string }): string {
    const filePath = input?.file_path
    if (!filePath) return getCwd()
    return isRemotePath(filePath) ? filePath : hostPathOfWriteTarget(filePath)
  },
  backfillObservableInput(input: Input) {
    if (hasControlCharacter(input.file_path) || windowsPathNeedsPermission(input.file_path)) return
    input.file_path = isRemotePath(input.file_path)
      ? remoteIdentity(input.file_path)
      : expandStructuredTargetPath(input.file_path)
  },
  checkPermissions: listedCheck(WRITE_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(WRITE_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (output.type === 'not-found') {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content: `Row not found at ${output.filePath}; nothing was deleted.`,
      }
    }
    if (output.type === 'delete') {
      let content = `Deleted one SQLite row at ${output.filePath}; the row is absent on read-back.`
      if (output.content !== '') {
        content += ` ${output.content} through foreign keys or triggers.`
      }
      content += ` ${sqliteRowRewindNote(output.originalFile)}`
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content,
      }
    }
    if (output.type === 'no-change') {
      const content =
        `No changes were made to ${output.filePath}: the file content already matches what was provided, so nothing was written. ${output.noChange?.guidance ?? ''}`.trimEnd()
      return {
        tool_use_id: toolUseID,
        type: 'tool_result',
        content,
        ...(output.noChange?.stop ? { is_error: true } : {}),
      }
    }
    let content =
      output.type === 'create'
        ? `File created successfully at: ${output.filePath}\n${APPLIED_NO_REREAD_NOTE}`
        : `The file ${output.filePath} has been updated successfully. ${APPLIED_NO_REREAD_NOTE}`
    if (isSqliteRowTarget(output.filePath)) {
      content += ` ${sqliteRowRewindNote(output.type === 'create' ? null : output.originalFile)}`
    }
    if (output.diverged === true) {
      content += `\nThe file as read back right after the write differs from what was written (formatted on save); its current content counts as read:\n\n${output.content}`
    }
    content += `\n(anchor: ${mintFileAnchor(output.content)})`
    if (output.parseError !== undefined) {
      content += `\n${output.parseError}`
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content,
    }
  },
})
