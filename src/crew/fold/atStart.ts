import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getIsNonInteractiveSession, holdStepForTrust } from '../../boot/process-state/processState.js'
import { checkHasTrustDialogAccepted, untrustedWorkspaceHeadless } from '../../platform/config/trust.js'
import { errorMessage } from '../../platform/errors/errors.js'
import { getCommonDir, resolveGitDir } from '../../platform/git/gitFilesystem.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { FOLD_STORE_FILE, FOLD_STORE_FOLDER, FOREIGN_RECORD_WORDS, laneBranchOf, type FoldVerdict } from './contracts.js'

const SHOWN_NAME = /^[A-Za-z0-9][\w./-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

export async function foldQueueStands(from: string): Promise<boolean> {
  const gitDir = await resolveGitDir(from)
  if (gitDir === null) return false
  return existsSync(join((await getCommonDir(gitDir)) ?? gitDir, FOLD_STORE_FOLDER, FOLD_STORE_FILE))
}

function settledLine(verdict: FoldVerdict): string {
  if (verdict.next === FOREIGN_RECORD_WORDS) return "- A queue row that names a worktree, file or commit that is not this repository's own was set aside; nothing it names was touched."
  const named = SHOWN_NAME.test(verdict.laneId)
  const lane = named ? `Lane ${verdict.laneId}` : 'A lane'
  const target = verdict.target !== undefined && SHOWN_NAME.test(verdict.target) ? verdict.target : 'its target'
  if (verdict.status === 'landed') return `- ${lane} landed on ${target}${verdict.commitSha !== undefined && COMMIT.test(verdict.commitSha) ? ` at ${verdict.commitSha.slice(0, 12)}` : ''}.`
  const kept = named && verdict.laneBranch === laneBranchOf(verdict.laneId) ? ` Its work is on ${verdict.laneBranch}; fold it again.` : ''
  return `- ${lane} was ${verdict.status === 'merge_blocked' ? 'blocked' : 'set aside'}${verdict.reason !== undefined ? ` (${verdict.reason})` : ''}; ${target} did not move.${kept}`
}

async function settleWhatEndedLeft(cwd: string): Promise<void> {
  try {
    if (!(await foldQueueStands(cwd))) return
    const { foldRecover } = await import('./door.js')
    const settled = await foldRecover(cwd)
    if (settled.length === 0) return
    const { enqueuePendingNotification } = await import('../../screen/composer/input-core/command-queue.js')
    enqueuePendingNotification({
      value: `An earlier Mercury process ended in the middle of folding ${settled.length === 1 ? 'a lane' : `${settled.length} lanes`} in this repository. This session settled what it left before its first turn:\n${settled.map(settledLine).join('\n')}`,
      mode: 'task-notification',
      priority: 'next',
    })
  } catch (error) {
    logForDebugging(`fold queue: what an ended process left could not be settled at start: ${errorMessage(error)}`)
  }
}

export async function recoverFoldsAtStart(cwd: string): Promise<void> {
  if (untrustedWorkspaceHeadless()) return
  if (!getIsNonInteractiveSession() && !checkHasTrustDialogAccepted()) {
    holdStepForTrust(() => settleWhatEndedLeft(cwd))
    return
  }
  await settleWhatEndedLeft(cwd)
}
