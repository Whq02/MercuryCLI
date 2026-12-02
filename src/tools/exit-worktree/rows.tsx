import * as React from 'react'

import {
  ToolCardMarker,
  toolCardCountColor,
} from '../../screen/widgets/toolCardMeta.js'
import { Box, Text } from '../../screen/themedRenderer.js'
import type { Output } from './ExitWorktreeTool.js'


export function renderToolUseMessage(): React.ReactNode {
  return 'Exiting worktree…'
}

function ExitWorktreeResultCard({ output }: { output: Output }): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text>
        <ToolCardMarker />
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

export function renderToolResultMessage(
  output: Output,
  _progressMessages: unknown,
  _options: { theme?: string },
): React.ReactNode {
  return <ExitWorktreeResultCard output={output} />
}
