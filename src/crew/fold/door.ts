import { randomUUID } from 'node:crypto'
import { parseOwnerKey } from '../../engine/run-owner/ownerKey.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { observeToolTerminal } from '../../engine/run-owner/effectObserver.js'
import { captureStep, currentTx, inTxCaptureLane, txAutoCaptureEnabled } from '../../integrations/ide/txAutoCapture.js'
import { latestTransaction, resolveRoot, type TxContribution } from '../../integrations/ide/ideTransaction.js'
import { computeWorkingTreeDigest } from '../../platform/verification/verificationState.js'
import { describeCheck, sharedFiles, type CombinedPlan, type CombinedRun } from './combined.js'
import { worktreeFacts } from './git.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { getInitialSettings } from '../../platform/settings/settings.js'
import { observedDiagnosticsOf } from '../agent-results/observe.js'
import { noteCrewWorktreeFold } from '../crewmates/crewWorktreeReminder.js'
import { unverifiedWords } from '../payloads/contracts.js'
import { leftBeyond } from './capture.js'
import { laneIdOf, DEFAULT_VERIFY_LIMIT_MS, type FoldPorts, type FoldRequest, type FoldVerdict, type FoldWaiting } from './contracts.js'
import { laneLeaseDoor } from './leases.js'
import { foldLane } from './queue.js'

export { type FoldPorts, type FoldRequest, type FoldVerdict, type FoldWaiting } from './contracts.js'
export { foldLane, foldQueueRows, foldRecover } from './queue.js'
export { combinedRunner } from './combined.js'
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

export async function foldWithSettings(request: Pick<FoldRequest, 'worktreePath' | 'target' | 'leases' | 'name' | 'again'>, ports: FoldPorts = {}): Promise<FoldVerdict> {
  const settings = foldSettings()
  const owner = processMainOwner()
  const root = resolveRoot(ports.recordRoot ?? parseOwnerKey(owner).workspace)
  const laneRoot = resolveRoot(request.worktreePath)
  let members: TxContribution[] = []
  let checked: FoldVerdict['verification']
  let source: TxContribution | undefined
  if (txAutoCaptureEnabled() && laneRoot !== root) {
    const lane = await inTxCaptureLane(laneRoot, async () => currentTx(laneRoot) ?? latestTransaction(laneRoot))
    if (lane && (lane.verdict === 'open' || lane.verdict === 'completed')) {
      const parts = lane.contributors ?? []
      const paths = [...new Set([...parts.flatMap(c => c.paths), ...lane.steps.flatMap(step => step.kind === 'apply' && step.outcome === 'ok' ? step.paths ?? [] : [])])]
      if (paths.length) {
        const id = laneIdOf(request.worktreePath)
        source = { lane: `fold:${id}`, paths, checks: parts.flatMap(c => c.checks) }
      }
    }
  }
  const refresh = async () => {
    if (!source) return []
    const prior = await inTxCaptureLane(root, async () => currentTx(root)?.contributors ?? [])
    members = [...prior.filter(c => c.paths.length && c.lane !== source!.lane), source]
    return members
  }
  let covered: string[] | undefined
  let planned: CombinedPlan | undefined
  const { runChecks } = ports
  const rememberChecks: CombinedRun | undefined = runChecks && (async (cwd, plan, limitMs) => {
    const answer = await runChecks(cwd, plan, limitMs)
    covered = answer.state === 'verified' ? plan.checks.map(check => describeCheck(cwd, check)) : undefined
    planned = plan
    return answer
  })
  const verdict = await foldLane(
    {
      ...request,
      ...(settings.verifyCmd !== undefined ? { verifyCmd: settings.verifyCmd } : {}),
      verifyTimeoutMs: settings.verifyTimeoutMs,
      autoReconcile: settings.autoReconcile,
      ...(source && settings.autoReconcile ? { batchSize: 1 } : settings.batchSize !== undefined ? { batchSize: settings.batchSize } : {}),
    },
    { ...ports, ...(rememberChecks ? { runChecks: rememberChecks } : {}), beforeCombined: refresh, checked: result => { checked = result } },
  )
  if (source) {
    const target = await worktreeFacts(root)
    if (target && verdict.target === target.branch) {
      if (!members.length) await refresh()
      await recordFold(root, source, members, verdict, checked ?? verdict.verification, covered, planned)
    }
  }
  return verdict
}

async function recordFold(root: string, source: TxContribution, members: TxContribution[], verdict: FoldVerdict, verification: FoldVerdict['verification'], covered: string[] | undefined, planned: CombinedPlan | undefined): Promise<void> {
  const landed = verdict.status === 'landed'
  if (!landed && verification?.state !== 'failed' && verification?.state !== 'timed_out') return
  const owner = processMainOwner()
  const now = Date.now()
  const id = `fold:${randomUUID()}`
  const names = members.map(member => member.lane).join(' + ')
  const command = verification?.command ?? 'fold diagnostics'
  if (landed) observeToolTerminal({
    owner, cwd: root, toolName: 'Fold', toolUseId: id, input: { lane: verdict.laneId }, ok: true, durationMs: verification?.durationMs,
    effect: { operation: 'fold.land', outcome: 'succeeded', changedPaths: source.paths, evidence: `${names} at ${verdict.commitSha}`, startedAt: now, completedAt: now },
  })
  const files = planned?.files ?? sharedFiles(members)
  const problem = `Combined ${names} failed: ${command}\n${verification?.outputTail ?? verification?.state}\nFiles to take: ${(files.length ? files : source.paths).join(', ')}. Repair and fold ${verdict.laneId} again.`
  await inTxCaptureLane(root, () => captureStep(root, owner, {
    kind: 'verify', at: now, refs: [], auto: { toolUseId: id }, summary: `[auto] ${names}: ${command} — ${verification?.state}`,
    outcome: !landed ? 'failed' : verification?.state === 'verified' ? 'ok' : 'info',
    ...(landed ? { adopted: source } : {}),
    check: { scope: source.lane, command, ...(covered ? { covered } : {}), dir: root, tree: computeWorkingTreeDigest(root, { fresh: true }), ...(!landed ? { problem } : {}) },
  }))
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
