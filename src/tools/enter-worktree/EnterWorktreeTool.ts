import { z } from 'zod'
import { listedTool } from '../kit/listedTool.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { validateWorktreeSlug } from '../../platform/git/worktree/worktreeSlug.js'
import { ENTER_WORKTREE_TOOL_NAME } from './constants.js'
import { getEnterWorktreeToolPrompt } from './prompt.js'
import { ENTER_WORKTREE_TOOL_META } from '../kit/meta/enterWorktree.js'

const RESULT_SIZE_CAP = 100_000

export const inputSchema = z
  .object({
    name: z
      .string()
      .optional()
      .superRefine((value, ctx) => {
        if (value === undefined) return
        try {
          validateWorktreeSlug(value)
        } catch (error) {
          ctx.addIssue({
            code: 'custom',
            message: errorMessage(error),
          })
        }
      })
      .describe(
        'Worktree name: letters, digits, dots, underscores and dashes per /-segment, ≤64 chars (omitted auto-names).',
      ),
  })
  .strict()

export type Output = {
  worktreePath: string
  worktreeBranch?: string
  message: string
}

export const EnterWorktreeTool = listedTool({
  name: ENTER_WORKTREE_TOOL_NAME,
  userFacingName: ENTER_WORKTREE_TOOL_META.userFacingName,
  isReadOnly: ENTER_WORKTREE_TOOL_META.isReadOnly,
  shouldDefer: true,
  isConcurrencySafe: () => false,
  maxResultSizeChars: RESULT_SIZE_CAP,
  searchHint: 'switch this session into an isolated git worktree',
  inputSchema,
  async description() {
    return 'Create an isolated worktree and switch the session into it (explicit user request only)'
  },
  async prompt() {
    return getEnterWorktreeToolPrompt()
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: output.message,
    }
  },
})
