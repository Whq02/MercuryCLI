import { ENTER_WORKTREE_TOOL_NAME } from '../names/enterWorktree.js'
import type { ToolMeta } from '../toolMeta.js'

export const ENTER_WORKTREE_TOOL_META: ToolMeta<{ name?: string }> = {
  name: ENTER_WORKTREE_TOOL_NAME,
  userFacingName: () => 'Creating worktree',
  isReadOnly: () => false,
}
