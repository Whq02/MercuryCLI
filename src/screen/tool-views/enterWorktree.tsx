import * as React from 'react'
import { Box, Text } from '../themedRenderer.js'
import { ENTER_WORKTREE_TOOL_META } from '../../tools/kit/meta/enterWorktree.js'
import type { Output } from '../../tools/enter-worktree/EnterWorktreeTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(): React.ReactNode {
  return <Text dimColor>Creating worktree…</Text>
}

function renderToolResultMessage(output: Output): React.ReactNode {
  if (!output) return null
  return (
    <Box flexDirection="column">
      <Text>
        Entered worktree{' '}
        <Text bold>{output.worktreeBranch ?? output.worktreePath}</Text>
      </Text>
      <Text dimColor>{output.worktreePath}</Text>
    </Box>
  )
}

export const enterWorktreeToolView: ToolView<{ name?: string }, Output> = {
  name: ENTER_WORKTREE_TOOL_META.name,
  userFacingName: ENTER_WORKTREE_TOOL_META.userFacingName,
  renderToolUseMessage,
  renderToolResultMessage,
}
