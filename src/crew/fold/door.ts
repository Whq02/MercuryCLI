import { passedOverAs } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { observedDiagnosticsOf } from '../agent-results/observe.js'
import { noteCrewWorktreeFold } from '../crewmates/crewWorktreeReminder.js'
import { unverifiedWords } from '../payloads/contracts.js'
import { leftBeyond } from './capture.js'
import { DEFAULT_VERIFY_LIMIT_MS, type FoldPorts, type FoldRequest, type FoldVerdict, type FoldWaiting } from './contracts.js'
import { laneLeaseDoor } from './leases.js'
import { foldLane } from './queue.js'

export { FOLD_STEPS, laneBranchOf, laneIdOf, type FoldPorts, type FoldRequest, type FoldStep, type FoldVerdict, type FoldWaiting, type QueueRow, type ReconcileRequest } from './contracts.js'
export { foldLane, foldQueueRows, foldRecover } from './queue.js'
export { foldReconcilerOf } from './reconcilerLaunch.js'
export { sessionLeaseDoor } from './leases.js'

type FoldSettings = { auto: boolean; verifyCmd: string | undefined; verifyTimeoutMs: number; autoReconcile: boolean; batchSize: number | undefined }

function foldSettings(): FoldSettings {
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

export function foldWithSettings(request: Pick<FoldRequest, 'worktreePath' | 'target' | 'leases' | 'name' | 'again'>, ports: FoldPorts = {}): Promise<FoldVerdict> {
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

type Left = { files: string[]; commits: number }

export async function foldLeftIn(worktreePath: string, verdict: FoldVerdict): Promise<Left | null> {
  if (verdict.status !== 'landed' || verdict.commitSha === undefined) return null
  return leftBeyond(worktreePath, verdict.commitSha, verdict.laneTip).catch(passedOverAs(null))
}

export function foldLeftWords(left: Left, target: string): string {
  const files = left.files.length === 0 ? '' : `${left.files.length} ${left.files.length === 1 ? 'file' : 'files'} (${left.files.slice(0, 3).join(', ')}${left.files.length > 3 ? ', …' : ''})`
  const commits = left.commits === 0 ? '' : `${left.commits} ${left.commits === 1 ? 'commit' : 'commits'}`
  return `The worktree holds ${[files, commits].filter(part => part !== '').join(' and ')} that ${target} does not have, made after the fold captured it: fold again to land ${left.files.length + left.commits === 1 ? 'it' : 'them'}`
}

type FinishedLane = { agentId: string; worktreePath: string; completed: boolean; mergeBack?: boolean; leases?: readonly string[]; name?: string }

export async function foldFinishedLane(lane: FinishedLane, ports: FoldPorts = {}): Promise<FoldVerdict | null> {
  noteCrewWorktreeFold(lane.worktreePath, null)
  if (!lane.completed || !foldAsked(lane.mergeBack)) return null
  if (lane.mergeBack === undefined && (await readWorktreeTarget(lane.worktreePath).catch(passedOverAs(null))) === null) return null
  const verdict = await foldWithSettings(
    { worktreePath: lane.worktreePath, again: `ResumeCrewmate to:"${lane.agentId}"`, ...(lane.leases !== undefined ? { leases: lane.leases } : {}), ...(lane.name !== undefined ? { name: lane.name } : {}) },
    {
      leases: laneLeaseDoor(lane.agentId),
      diagnostics: asked => observedDiagnosticsOf(lane.agentId, asked.paths),
      ...ports,
      onWaiting: waiting => {
        const words = foldWaitingWords(waiting)
        noteCrewWorktreeFold(lane.worktreePath, { line: `Fold queued: ${words}.`, words })
        ports.onWaiting?.(waiting)
      },
    },
  )
  const where = verdict.target ?? 'its target'
  const left = await foldLeftIn(lane.worktreePath, verdict)
  const beyond = left !== null && left.files.length + left.commits > 0 ? ` ${foldLeftWords(left, where)}.` : ''
  noteCrewWorktreeFold(lane.worktreePath, {
    line: `${foldVerdictLine(verdict)}${beyond}`,
    words: verdict.status === 'landed' ? `folded onto ${where}${beyond !== '' ? `, worktree holds more: ${lane.worktreePath}` : ''}` : `fold ${verdict.status === 'merge_blocked' ? 'blocked' : 'set aside'} (${verdict.reason ?? 'no reason recorded'}), worktree left: ${lane.worktreePath}`,
  })
  return verdict
}

function checkedWords(verification: FoldVerdict['verification']): string {
  if (verification === undefined || verification.state === 'unverified') return verification?.command === undefined ? 'unverified: no fold.verifyCmd is set' : unverifiedWords(verification.command, verification.started === true)
  const errors = verification.diagnostics ?? 0
  const covered = verification.checked === undefined ? '' : ` in ${verification.checked} of ${verification.checked + (verification.unchecked ?? 0)} changed files`
  const reported = `${errors} ${errors === 1 ? 'error' : 'errors'} from the language server${covered}`
  if (verification.state === 'diagnostics_clean') return `diagnostics clean${covered}, no fold.verifyCmd is set`
  if (verification.command === undefined) return reported
  const beside = verification.diagnostics === undefined ? '' : `; ${reported}`
  if (verification.state === 'timed_out') return `${verification.command} ran past its limit and was ended${beside}`
  if (verification.state === 'failed') return `${verification.command} exited ${verification.exitCode ?? 'with no code'}${beside}`
  return `verified by ${verification.command} (exit ${verification.exitCode ?? 0}, ${Math.round((verification.durationMs ?? 0) / 100) / 10}s)${beside}`
}

export function foldVerdictLine(verdict: FoldVerdict): string {
  const checked = checkedWords(verdict.verification)
  const where = verdict.target ?? 'its target'
  if (verdict.status === 'landed') {
    return `Fold landed: lane ${verdict.laneId} is on ${where} at ${(verdict.commitSha ?? '').slice(0, 12)} (${verdict.stage ?? 'nothing to merge'}; ${checked}).${verdict.next !== undefined ? ` ${verdict.next}` : ''}`
  }
  const named = verdict.paths !== undefined && verdict.paths.length > 0 ? ` Files: ${verdict.paths.slice(0, 12).join(', ')}${(verdict.omittedPaths ?? 0) + Math.max(0, verdict.paths.length - 12) > 0 ? ', …' : ''}.` : ''
  const stood = verdict.reason === 'no_target' ? 'Nothing moved' : `${where} did not move`
  const kept = verdict.laneBranch !== undefined ? ` ${stood}; the lane's commits are on ${verdict.laneBranch}.` : ` ${stood}.`
  const tail = verdict.verification?.outputTail !== undefined && verdict.verification.state !== 'verified' ? `\n${verdict.verification.outputTail}` : ''
  return `Fold ${verdict.status === 'merge_blocked' ? 'blocked' : 'set aside'} (${verdict.reason ?? 'no reason recorded'}; ${checked}).${kept}${named}${verdict.next !== undefined ? ` ${verdict.next}` : ''}${tail}`
}
