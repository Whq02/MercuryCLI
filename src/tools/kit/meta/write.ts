import { WRITE_TOOL_NAME } from '../names/write.js'
import type { ToolMeta } from '../toolMeta.js'
import { EDIT_TOOL_META } from './edit.js'

export interface WriteMetaInput {
  file_path?: string
}

export const WRITE_TOOL_META: ToolMeta<WriteMetaInput> = {
  name: WRITE_TOOL_NAME,
  userFacingName: () => WRITE_TOOL_NAME,
  getToolUseSummary: EDIT_TOOL_META.getToolUseSummary,
  getActivityDescription(input) {
    return input?.file_path ? `Writing ${input.file_path}` : 'Writing a file'
  },
  isReadOnly: () => false,
}
