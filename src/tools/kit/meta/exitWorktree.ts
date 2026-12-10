import { EXIT_WORKTREE_TOOL_NAME } from '../names/exitWorktree.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ExitWorktreeMetaInput {
  action?: 'keep' | 'remove' | 'merge'
}

export const EXIT_WORKTREE_TOOL_META: ToolMeta<ExitWorktreeMetaInput> = {
  name: EXIT_WORKTREE_TOOL_NAME,
  userFacingName: () => 'exiting worktree',
  getToolUseSummary(input) {
    return input?.action ?? null
  },
  getActivityDescription: () => 'Exiting worktree',
  isReadOnly: () => false,
}
