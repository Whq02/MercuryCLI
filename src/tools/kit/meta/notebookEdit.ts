import { getDisplayPath } from '../../../platform/files/file.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from '../names/notebookEdit.js'
import type { ToolMeta } from '../toolMeta.js'

export interface NotebookEditMetaInput {
  notebook_path?: string
}

export const NOTEBOOK_EDIT_TOOL_META: ToolMeta<NotebookEditMetaInput> = {
  name: NOTEBOOK_EDIT_TOOL_NAME,
  userFacingName: () => 'Edit Notebook',
  getToolUseSummary(input) {
    return input?.notebook_path ? getDisplayPath(input.notebook_path) : null
  },
  getActivityDescription(input) {
    return input?.notebook_path
      ? `editing notebook ${getDisplayPath(input.notebook_path)}`
      : 'editing notebook'
  },
  isReadOnly: () => false,
}

export function parseCellId(cellId: string): number | undefined {
  const match = /^cell-(\d+)$/.exec(cellId)
  if (!match) return undefined
  const index = parseInt(match[1] as string, 10)
  return Number.isFinite(index) ? index : undefined
}
