import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage } from '../../platform/errors/errors.js'
import { getCommonDir, resolveGitDir } from '../../platform/git/gitFilesystem.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { FOLD_STORE_FILE, FOLD_STORE_FOLDER } from './contracts.js'

export async function foldQueueStands(from: string): Promise<boolean> {
  const gitDir = await resolveGitDir(from)
  if (gitDir === null) return false
  return existsSync(join((await getCommonDir(gitDir)) ?? gitDir, FOLD_STORE_FOLDER, FOLD_STORE_FILE))
}

export async function recoverFoldsAtStart(cwd: string): Promise<void> {
  try {
    if (!(await foldQueueStands(cwd))) return
    const { foldRecover, foldVerdictLine } = await import('./door.js')
    const settled = await foldRecover(cwd)
    if (settled.length === 0) return
    const { enqueuePendingNotification } = await import('../../screen/composer/input-core/command-queue.js')
    const lines = settled.map(verdict => `- ${foldVerdictLine(verdict)}`)
    enqueuePendingNotification({
      value: `An earlier Mercury process ended in the middle of folding ${settled.length === 1 ? 'a lane' : `${settled.length} lanes`} in this repository. This session settled what it left before its first turn:\n${lines.join('\n')}`,
      mode: 'task-notification',
      priority: 'next',
    })
  } catch (error) {
    logForDebugging(`fold queue: what an ended process left could not be settled at start: ${errorMessage(error)}`)
  }
}
