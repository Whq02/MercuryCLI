import { z } from 'zod/v4'

import { listedTool } from '../kit/listedTool.js'
import { execFileNoThrow } from '../../platform/processes/execFileNoThrow.js'
import { plural } from '../../platform/text/strings.js'
import { getCurrentWorktreeSession, type WorktreeSession } from '../../platform/git/worktree/worktree.js'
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

export const NO_SESSION_MESSAGE =
  'No active worktree session — this call is a no-op. ExitWorktree only ends a session created by the EnterWorktree tool in the CURRENT session; it will not touch manually-created worktrees or worktrees from a previous session. No filesystem changes were made.'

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

type WorktreeChangeCounts = {
  uncommittedFiles: number
  unmergedCommits: number
}

export async function countWorktreeChanges(session: WorktreeSession): Promise<WorktreeChangeCounts | null> {
  const statusResult = await execFileNoThrow('git', ['-C', session.worktreePath, 'status', '--porcelain'])
  if (statusResult.code !== 0) return null
  if (!session.originalHeadCommit) return null
  const commitsResult = await execFileNoThrow('git', [
    '-C',
    session.worktreePath,
    'rev-list',
    '--count',
    `${session.originalHeadCommit}..HEAD`,
  ])
  if (commitsResult.code !== 0) return null
  const uncommittedFiles = statusResult.stdout
    .split(/\r?\n/)
    .filter(line => line.trim() !== '').length
  const parsedCommits = Number.parseInt(commitsResult.stdout.trim(), 10)
  const unmergedCommits = Number.isFinite(parsedCommits) ? parsedCommits : 0
  return { uncommittedFiles, unmergedCommits }
}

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
  async validateInput(input) {
    const session = getCurrentWorktreeSession()
    if (!session) {
      return { result: false, message: NO_SESSION_MESSAGE, errorCode: 1 }
    }
    if (input.action === 'keep' || input.action === 'merge' || input.discard_changes === true) {
      return { result: true }
    }
    const counts = await countWorktreeChanges(session)
    if (counts === null) {
      return {
        result: false,
        message:
          `Could not verify the state of the worktree at ${session.worktreePath} — refusing to remove it without explicit confirmation. ` +
          'Either re-invoke with discard_changes: true after confirming with the user, or use action: "keep" to preserve it.',
        errorCode: 3,
      }
    }
    if (counts.uncommittedFiles > 0 || counts.unmergedCommits > 0) {
      const parts: string[] = []
      if (counts.uncommittedFiles > 0) {
        parts.push(`${counts.uncommittedFiles} uncommitted ${plural(counts.uncommittedFiles, 'file')}`)
      }
      if (counts.unmergedCommits > 0) {
        const branchLabel = session.worktreeBranch
          ? `on branch ${session.worktreeBranch}`
          : 'on the worktree branch'
        parts.push(`${counts.unmergedCommits} unmerged ${plural(counts.unmergedCommits, 'commit')} ${branchLabel}`)
      }
      return {
        result: false,
        message:
          `The worktree has ${parts.join(' and ')}. Removing it will discard this work permanently. ` +
          'Confirm with the user first, then re-invoke with discard_changes: true — or use action: "keep" to preserve the worktree.',
        errorCode: 2,
      }
    }
    return { result: true }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output.message,
    }
  },
})
