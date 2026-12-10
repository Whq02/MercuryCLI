import { z } from 'zod/v4'

import { listedCheck, listedTool } from '../kit/listedTool.js'
import type { FoldVerdict } from '../../crew/fold/door.js'
import { EXIT_WORKTREE_TOOL_NAME } from './constants.js'
import { getExitWorktreeToolPrompt } from './prompt.js'
import { EXIT_WORKTREE_TOOL_META } from '../kit/meta/exitWorktree.js'


export const inputSchema = z.strictObject({
  action: z.enum(['keep', 'remove', 'merge']),
  discard_changes: z
    .boolean()
    .optional()
    .describe(
      "remove only: true discards uncommitted files and unmerged commits on the user's word; default false requires a clean worktree.",
    ),
})

export type Output = {
  action: 'keep' | 'remove' | 'merge'
  originalCwd: string
  worktreePath: string
  worktreeBranch?: string
  tmuxSessionName?: string
  discardedFiles?: number
  discardedCommits?: number
  verdict?: FoldVerdict
  worktreeKept?: boolean
  message: string
}

const outputSchema = z.object({
  action: z.enum(['keep', 'remove', 'merge']),
  originalCwd: z.string(),
  worktreePath: z.string(),
  worktreeBranch: z.string().optional(),
  tmuxSessionName: z.string().optional(),
  discardedFiles: z.number().optional(),
  discardedCommits: z.number().optional(),
  verdict: z.record(z.string(), z.unknown()).optional(),
  worktreeKept: z.boolean().optional(),
  message: z.string(),
})

export const ExitWorktreeTool = listedTool({
  name: EXIT_WORKTREE_TOOL_NAME,
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  searchHint: 'end the worktree session and return to the original directory',
  userFacingName: EXIT_WORKTREE_TOOL_META.userFacingName,
  isReadOnly: EXIT_WORKTREE_TOOL_META.isReadOnly,
  getActivityDescription: EXIT_WORKTREE_TOOL_META.getActivityDescription,
  isDestructive(input) {
    return input?.action === 'remove'
  },
  getToolUseSummary: EXIT_WORKTREE_TOOL_META.getToolUseSummary,
  inputSchema,
  outputSchema,
  async description() {
    return 'Ends a worktree session created by the EnterWorktree tool and returns to the original directory.'
  },
  async prompt() {
    return getExitWorktreeToolPrompt()
  },
  validateInput: listedCheck(EXIT_WORKTREE_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output.message,
    }
  },
})
