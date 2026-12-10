import { chdir } from 'node:process'
import type { z } from 'zod'
import { getSessionId, setOriginalCwd } from '../../boot/process-state/processState.js'
import { clearInstructionFileCaches } from '../../sessions/instructions/instructionFiles.js'
import type { ToolCall } from '../kit/tool.js'
import { getCwd } from '../../platform/files/cwd.js'
import { getPlanSlug } from '../../boot/plans.js'
import { createWorktreeForSession, getCurrentWorktreeSession } from '../../platform/git/worktree/worktree.js'
import { findCanonicalGitRoot } from '../../platform/git/git.js'
import { regroundGitWatch } from '../../platform/git/gitFilesystem.js'
import { saveWorktreeState } from '../../sessions/transcripts/sessionStorage.js'
import { setCwd } from '../../platform/shell/shellExec.js'
import type { inputSchema, Output } from './EnterWorktreeTool.js'

type Input = z.infer<typeof inputSchema>

export const enterWorktreeCall: ToolCall<Input, Output> = async (input, context) => {
  const existing = getCurrentWorktreeSession()
  if (existing) {
    throw new Error(
      `This session is already working in a worktree it created (${existing.worktreePath}). Leave it with the exit tool first.`,
    )
  }
  const gitRoot = findCanonicalGitRoot(getCwd())
  const slug = input.name ?? getPlanSlug()
  const session = await createWorktreeForSession(getSessionId(), slug, undefined, {
    ...(gitRoot ? { gitRoot } : {}),
    permission: context.getAppState().toolPermissionContext,
  })
  chdir(session.worktreePath)
  setCwd(session.worktreePath)
  setOriginalCwd(session.worktreePath)
  regroundGitWatch()
  void saveWorktreeState(session)
  clearInstructionFileCaches()
  let message = `Created worktree ${session.worktreePath}${session.worktreeBranch ? ` on branch ${session.worktreeBranch}` : ''}.`
  if (session.prepareFailure !== undefined) {
    message += ` ${session.prepareFailure}; the worktree is used anyway.`
  }
  message +=
    ' The session is now working in the worktree. Leave it mid-session with the exit tool, or you will be prompted on session exit.'
  const data: Output = {
    worktreePath: session.worktreePath,
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    message,
  }
  return { data }
}
