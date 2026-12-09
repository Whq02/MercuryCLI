import { getDisplayPath } from '../../../platform/files/file.js'
import { truncatePathMiddle } from '../../../platform/text/truncate.js'
import { EDIT_TOOL_NAME } from '../names/edit.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface EditMetaInput {
  file_path?: string
  old_string?: string
}

export const EDIT_TOOL_META: ToolMeta<EditMetaInput> = {
  name: EDIT_TOOL_NAME,
  userFacingName(input) {
    return input?.old_string === '' ? 'Create' : 'Update'
  },
  getToolUseSummary(input) {
    if (!input?.file_path) return null
    return truncatePathMiddle(getDisplayPath(input.file_path), TOOL_SUMMARY_MAX_LENGTH)
  },
  getActivityDescription(input) {
    return input?.file_path ? `Editing ${input.file_path}` : 'Editing a file'
  },
  isReadOnly: () => false,
}
