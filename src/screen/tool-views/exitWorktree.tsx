import * as React from 'react'
import { toolCardCountColor } from '../widgets/toolCardMeta.js'
import { Box, Text } from '../themedRenderer.js'
import {
  EXIT_WORKTREE_TOOL_META,
  type ExitWorktreeMetaInput,
} from '../../tools/kit/meta/exitWorktree.js'
import type { Output } from '../../tools/exit-worktree/ExitWorktreeTool.js'
import type { ToolView } from './contract.js'

function renderToolUseMessage(): React.ReactNode {
  return 'Exiting worktree…'
}

function ExitWorktreeResultCard({ output }: { output: Output }): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text>
        {output.action === 'keep' ? 'Kept worktree' : output.action === 'remove' ? 'Removed worktree' : output.verdict?.status === 'landed' ? 'Folded worktree' : output.verdict?.status === 'merge_blocked' ? 'Fold blocked' : 'Fold set aside'}
        {output.worktreeBranch ? (
          <>
            {' (branch '}
            <Text bold color={toolCardCountColor()}>
              {output.worktreeBranch}
            </Text>
            {')'}
          </>
        ) : null}
      </Text>
      <Text dimColor>{output.action === 'merge' && (output.verdict?.status !== 'landed' || output.worktreeKept === true) ? `Still in ${output.worktreePath}` : `Returned to ${output.originalCwd}`}</Text>
    </Box>
  )
}

function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown,
  _options: { theme?: string },
): React.ReactNode {
  return <ExitWorktreeResultCard output={output} />
}

export const exitWorktreeToolView: ToolView<ExitWorktreeMetaInput, Output> = {
  name: EXIT_WORKTREE_TOOL_META.name,
  userFacingName: EXIT_WORKTREE_TOOL_META.userFacingName,
  getToolUseSummary: EXIT_WORKTREE_TOOL_META.getToolUseSummary,
  getActivityDescription: EXIT_WORKTREE_TOOL_META.getActivityDescription,
  renderToolUseMessage,
  renderToolResultMessage,
}
