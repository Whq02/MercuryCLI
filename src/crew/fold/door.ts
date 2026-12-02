import { passedOverAs } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { noteCrewWorktreeFold } from '../crewmates/crewWorktreeReminder.js'
import { DEFAULT_VERIFY_LIMIT_MS, type FoldPorts, type FoldRequest, type FoldVerdict, type FoldWaiting } from './contracts.js'
import { laneLeaseDoor } from './leases.js'
import { foldLane } from './queue.js'

export { FOLD_STEPS, laneBranchOf, type FoldPorts, type FoldRequest, type FoldStep, type FoldVerdict, type FoldWaiting, type QueueRow, type ReconcileRequest } from './contracts.js'
export { recoverFoldsAtStart } from './atStart.js'
export { foldLane, foldQueueRows, foldRecover, laneIdOf } from './queue.js'
export { foldReconcilerOf } from './reconcilerLaunch.js'
export { sessionLeaseDoor } from './leases.js'

type FoldSettings = { auto: boolean; verifyCmd: string | undefined; verifyTimeoutMs: number; autoReconcile: boolean; batchSize: number | undefined }

export function foldSettings(): FoldSettings {
  const fold = getInitialSettings().fold
  return {
    auto: fold?.auto === true,
    verifyCmd: fold?.verifyCmd !== undefined && fold.verifyCmd.trim() !== '' ? fold.verifyCmd : undefined,
    verifyTimeoutMs: fold?.verifyTimeoutSeconds !== undefined ? fold.verifyTimeoutSeconds * 1000 : DEFAULT_VERIFY_LIMIT_MS,
    autoReconcile: fold?.autoReconcile !== false,
    batchSize: fold?.batchSize,
  }
}

export function foldAsked(mergeBack: boolean | undefined): boolean {
  return mergeBack ?? foldSettings().auto
}

export function foldWithSettings(request: Pick<FoldRequest, 'worktreePath' | 'target' | 'leases' | 'name'>, ports: FoldPorts = {}): Promise<FoldVerdict> {
  const settings = foldSettings()
  return foldLane(
    {
      ...request,
      ...(settings.verifyCmd !== undefined ? { verifyCmd: settings.verifyCmd } : {}),
      verifyTimeoutMs: settings.verifyTimeoutMs,
      autoReconcile: settings.autoReconcile,
      ...(settings.batchSize !== undefined ? { batchSize: settings.batchSize } : {}),
    },
    ports,
  )
}

export function foldWaitingWords(waiting: FoldWaiting): string {
  const first = waiting.ahead[0]
  const behind = first === undefined ? '' : ` behind ${first.laneId} (${first.step.replace(/^fold-/, '')}, ${Math.round(first.forMs / 1000)}s)`
  return `fold waiting${behind}, ${waiting.position} ahead`
}

export type FinishedLane = { agentId: string; worktreePath: string; completed: boolean; mergeBack?: boolean; leases?: readonly string[]; name?: string }

export async function foldFinishedLane(lane: FinishedLane, ports: FoldPorts = {}): Promise<FoldVerdict | null> {
  if (!lane.completed || !foldAsked(lane.mergeBack)) return null
  if (lane.mergeBack === undefined && (await readWorktreeTarget(lane.worktreePath).catch(passedOverAs(null))) === null) return null
  const verdict = await foldWithSettings(
    { worktreePath: lane.worktreePath, ...(lane.leases !== undefined ? { leases: lane.leases } : {}), ...(lane.name !== undefined ? { name: lane.name } : {}) },
    {
      leases: laneLeaseDoor(lane.agentId),
      ...ports,
      onWaiting: waiting => {
        const words = foldWaitingWords(waiting)
        noteCrewWorktreeFold(lane.worktreePath, { line: `Fold queued: ${words}.`, words })
        ports.onWaiting?.(waiting)
      },
    },
  )
  const where = verdict.target ?? 'its target'
  noteCrewWorktreeFold(lane.worktreePath, {
    line: foldVerdictLine(verdict),
    words: verdict.status === 'landed' ? `folded onto ${where}` : `fold ${verdict.status === 'merge_blocked' ? 'blocked' : 'set aside'} (${verdict.reason ?? 'no reason recorded'}), worktree left: ${lane.worktreePath}`,
  })
  return verdict
}

export function foldVerdictLine(verdict: FoldVerdict): string {
  const checked =
    verdict.verification?.state === 'verified'
      ? verdict.verification.command !== undefined
        ? `verified by ${verdict.verification.command} (exit ${verdict.verification.exitCode ?? 0}, ${Math.round((verdict.verification.durationMs ?? 0) / 100) / 10}s)`
        : `verified by ${verdict.verification.diagnostics ?? 0} diagnostics`
      : verdict.verification?.state === 'failed'
        ? verdict.verification.command !== undefined
          ? `${verdict.verification.command} exited ${verdict.verification.exitCode ?? 'with no code'}`
          : `${verdict.verification.diagnostics ?? 0} diagnostics in the merged tree`
        : verdict.verification?.state === 'timed_out'
          ? `${verdict.verification.command ?? 'the verify command'} ran past its limit and was ended`
          : 'unverified: no fold.verifyCmd is set'
  const where = verdict.target ?? 'its target'
  if (verdict.status === 'landed') {
    return `Fold landed: lane ${verdict.laneId} is on ${where} at ${(verdict.commitSha ?? '').slice(0, 12)} (${verdict.stage ?? 'nothing to merge'}; ${checked}).${verdict.next !== undefined ? ` ${verdict.next}` : ''}`
  }
  const named = verdict.paths !== undefined && verdict.paths.length > 0 ? ` Files: ${verdict.paths.slice(0, 12).join(', ')}${(verdict.omittedPaths ?? 0) + Math.max(0, verdict.paths.length - 12) > 0 ? ', …' : ''}.` : ''
  const kept = verdict.laneBranch !== undefined ? ` ${where} did not move; the lane's commits are on ${verdict.laneBranch}.` : ` ${where} did not move.`
  const tail = verdict.verification?.outputTail !== undefined && verdict.verification.state !== 'verified' ? `\n${verdict.verification.outputTail}` : ''
  return `Fold ${verdict.status === 'merge_blocked' ? 'blocked' : 'set aside'} (${verdict.reason ?? 'no reason recorded'}; ${checked}).${kept}${named}${verdict.next !== undefined ? ` ${verdict.next}` : ''}${tail}`
}
