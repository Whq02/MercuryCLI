import { copyFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver, passedOverAs } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { faultPoint, renameWithWin32Retry } from '../../platform/substrate/fileStore.js'
import { observedMergeVerdict } from '../payloads/observed.js'
import { foldQueueStands } from './atStart.js'
import { chainBehind, waitingBehind, type Link } from './batch.js'
import { carriedFrom, freedBy, leaseFaults, shortRef, type WaitingCarry } from './carried.js'
import { captureIndexOf, captureLane, dropStaleCaptures, laneSnapshot, type KeptCapture } from './capture.js'
import { DEFAULT_VERIFY_LIMIT_MS, FOLD_STORE_FOLDER, FOREIGN_RECORD_WORDS, laneBranchOf, laneIdOf, type FoldFacts, type FoldPorts, type FoldRequest, type FoldStage, type FoldStep, type FoldVerdict, type QueueRow } from './contracts.js'
import { FOLD_GIT_FLOOR, MERGE_ATTRIBUTES_FROM, branchHead, changesBetween, treeOf, dropRef, forgetMerge, gitOlderThan, headUnborn, isAncestor, leaveOutOfIndex, mergeUnderWay, moveRef, placeAt, placeOnBranch, putBack, resumeMerge, standingUnder, worktreeFacts, type TreeChange, type Unmergeable, type WorktreeFacts } from './git.js'
import { keepStrays, putRoundAway } from './kept.js'
import { climb, foldSubject, type Blocked } from './ladder.js'
import { laneKeptIndexOf, ownRecord } from './ownRecord.js'
import { publishCandidate, releasePublish, undoPublish } from './publish.js'
import { conflictFacts, leaveConflictLive, reconcileRound, type LiveConflict } from './reconcile.js'
import { foldStoreFolder, openFoldStore, type FoldRecord, type FoldStore, type StoredLane } from './store.js'
import { combinedPlan, repairFiles } from './combined.js'
import { verifyTree } from './verify.js'

const WAIT_STEP_MS = 40
const WAIT_CEILING_MS = 1000
const ATTEMPTS = 2
const RECOVERY_TRIES = 3
const NAMED_PATHS = 64
const NAMED_BESIDE = 3
const REASON_CHARS = 60
const REASON_CHARS_ALONE = 120
const NEXT_CHARS = 300
const CAUSE_CHARS = 120
const NO_OLDER_COPIES = { target: [], lane: [] }

type Run = { store: FoldStore; lane: StoredLane; record: FoldRecord; ports: FoldPorts; waitedMs: number; at: FoldStep; notes: Map<string, string[]>; facts?: WorktreeFacts; whole?: string; capture?: KeptCapture; recapture?: boolean }
type Outcome = Pick<FoldFacts, 'status'> & Partial<Omit<FoldFacts, 'status' | 'laneId' | 'target' | 'waitedMs'>> & { why?: string; brief?: string }
type Reason = NonNullable<FoldFacts['reason']>
type Candidate = { commit: string; stage: FoldStage }
type FoldVerification = FoldFacts['verification']

function withinNext(remedy: string, brief: string | undefined, kept: readonly string[], older: { named: string; counted: string }, reason: string): string {
  const short = brief ?? remedy
  const forms = [
    [remedy, ...kept, older.named, reason],
    [remedy, ...kept, older.named],
    [short, ...kept, older.named],
    [short, ...kept, older.counted],
    [...kept, older.counted, short],
  ].map(parts => parts.filter(part => part !== '').join(' '))
  return forms.find(form => form.length <= NEXT_CHARS) ?? forms.at(-1)!
}

function unverifiedOf(request: FoldRequest, started = false): FoldVerification {
  const command = request.verifyCmd
  return command === undefined || command.trim() === '' ? { state: 'unverified' } : { state: 'unverified', command, ...(started ? { started: true as const } : {}) }
}

function verdictOf(run: Pick<Run, 'lane' | 'record' | 'waitedMs'>, outcome: Outcome): FoldVerdict {
  const { record } = run
  const { why, brief, ...said } = outcome
  const { strays, stood, tried } = record
  const kept = strays === undefined ? '' : `${strays.files} ${strays.files === 1 ? 'file' : 'files'}${strays.commit === true ? ' and a commit' : ''} changed in the lane's worktree while it was verified: kept at ${strays.ref}.`
  const attempt = tried === undefined || said.status === 'landed' ? '' : `What its reconciler wrote is kept at ${tried}.`
  const older = said.status !== 'landed' || stood === undefined ? [] : stood.target
  const stands = `${older.length} older ${older.length === 1 ? 'copy the lane carried was' : 'copies the lane carried were'} left out, ${record.target}'s newer version stands`
  const left = older.length === 0 ? { named: '', counted: '' } : { named: `${stands}: ${older.slice(0, NAMED_BESIDE).join(', ')}${older.length > NAMED_BESIDE ? ', …' : ''}.`, counted: `${stands}.` }
  const room = attempt === '' ? REASON_CHARS_ALONE : REASON_CHARS
  const reason = why === undefined || why === '' ? '' : `(${why.length > room ? `${why.slice(0, room)}…` : why})`
  const next = withinNext(said.next ?? '', brief, [kept, attempt], left, reason)
  return observedMergeVerdict({
    record: `fold-queue:${run.lane.seq}`,
    laneId: record.laneId,
    target: record.target ?? '(none)',
    ...(record.baseSha !== undefined ? { baseSha: record.baseSha } : {}),
    ...(record.laneTip !== undefined ? { laneTip: record.laneTip } : {}),
    ...(record.laneTip !== undefined && said.status !== 'landed' ? { laneBranch: laneBranchOf(record.laneId) } : {}),
    ...(record.stage !== undefined ? { stage: record.stage } : {}),
    verification: record.verification ?? unverifiedOf(record.request),
    ...(record.reconciled !== undefined ? { reconciler: { ran: record.reconciled } } : {}),
    waitedMs: run.waitedMs,
    ...said,
    ...(next !== '' ? { next } : {}),
  })
}

const BEFORE_PUBLISH: ReadonlySet<FoldStep> = new Set(['fold-capture', 'fold-merge', 'fold-stage', 'fold-verify'])

const STOPPED = 'the session stopped the fold before it landed'

function stopWhenAsked(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error(STOPPED)
}

function step(run: Run, name: FoldStep, patch: Partial<FoldRecord> = {}): void {
  const asked = BEFORE_PUBLISH.has(name)
  const recordsWhatIsMade = patch.lane !== undefined || patch.handover?.kept !== undefined
  if (asked && !recordsWhatIsMade) stopWhenAsked(run.ports.signal)
  Object.assign(run.record, patch)
  run.at = name
  run.store.journal(run.lane.seq, name, run.record)
  faultPoint(name, `${run.record.repository}#${run.record.laneId}`)
  if (asked && recordsWhatIsMade) stopWhenAsked(run.ports.signal)
}

const laneWords = (record: FoldRecord): string => (record.laneTip !== undefined ? `The lane's work is on ${laneBranchOf(record.laneId)}; fold again.` : record.laneGone === true ? "The lane's worktree is gone and nothing of the lane was captured." : "The lane's work stays in its worktree; fold again.")

function nextWords(reason: Reason, record: FoldRecord, words = ''): string {
  const again = 'then fold again'
  switch (reason) {
    case 'verify_failed':
      return `Fix what the verify command reports in the lane's worktree, ${again}; its whole output is in ${join(foldStoreFolder(record.commonDir), 'verify', `${record.laneId}.log`)}.`
    case 'verify_timed_out':
      return `The verify command ran past its limit and was ended; shorten it or raise fold.verifyTimeoutSeconds, ${again}.`
    case 'diagnostics':
      return `A language server reported errors in files the lane changed, listed in the lane's diagnostics record: fix them in its worktree, ${again}, or set fold.verifyCmd so a command decides.`
    case 'conflicts':
    case 'reconcile_failed':
      return `The conflict is live in the lane's worktree: EnterWorktree name ${record.laneId}, Git op:"conflicts" and op:"resolve", then ExitWorktree action:"merge".`
    case 'outside_leases':
      return `These paths are outside the lane's leases: move the change inside them or launch with leases that cover it, ${again}.`
    case 'leased_elsewhere':
      return `${words} Ask the holder to release or hand over, ${again}.`.trim()
    case 'target_overlap':
      return `${words}: commit or set that work aside, ${again}.`
    case 'target_moved':
      return `${record.target} moved twice while the lane was verified; fold again.`
    case 'target_busy':
      return `${words}: let it finish, ${again}.`
    case 'no_target':
      return `${words}. Name the branch to land on, ${again}.`
    case 'lane_unreadable':
      return `${words}.`
    case 'interrupted':
      return `${words} ${laneWords(record)}`.trim()
  }
}

const conflictBrief = (record: FoldRecord): string => `Resolve the conflict in the lane's worktree (EnterWorktree name ${record.laneId}), then ExitWorktree action:"merge".`

function briefWords(reason: Reason, record: FoldRecord): string | undefined {
  switch (reason) {
    case 'verify_failed':
      return `Fix what the verify command reports in the lane's worktree, then fold again; its output is in the repository's .git/${FOLD_STORE_FOLDER}/verify/${record.laneId}.log.`
    case 'diagnostics':
      return 'A language server reported errors in files the lane changed: fix them in its worktree, then fold again, or set fold.verifyCmd.'
    case 'conflicts':
    case 'reconcile_failed':
      return conflictBrief(record)
    case 'target_overlap':
      return "Uncommitted work in the target's checkout overlaps the fold: commit or set that work aside, then fold again."
    case 'target_busy':
      return 'The target is in the middle of another git operation: let it finish, then fold again.'
    case 'interrupted':
      return `The fold stopped before it finished. ${laneWords(record)}`
    default:
      return undefined
  }
}

function unmergeableWords({ why, path, git }: Unmergeable, target: string): string {
  const remedy = `update git to ${why === 'attribute' ? MERGE_ATTRIBUTES_FROM.join('.') : '2.38'} or later, or merge ${target} into the lane by hand, then fold again.`
  if (why === 'renamed') return `${path} was renamed on one side and changed on the other, which the fold cannot merge on git ${git}: ${remedy}`
  if (why === 'folder') return `${path} was added to a folder the other side renamed, which the fold cannot merge on git ${git}: ${remedy}`
  if (why === 'attribute') return `${path} has a merge attribute, which the fold cannot apply on git ${git}: ${remedy}`
  return `${path === '' ? 'A path' : path} changed on both sides in a way the fold cannot merge on git ${git}: ${remedy}`
}

function textlessWords(record: FoldRecord, textless: number, all: number): string {
  const which = textless === all ? (all === 1 ? 'The conflicted file holds' : `The ${all} conflicted files hold`) : `${textless} of the ${all} conflicted files ${textless === 1 ? 'holds' : 'hold'}`
  const others = textless === all ? '' : 'resolve the others with Git op:"conflicts" and op:"resolve", '
  return `${which} no text to merge (one side deleted or replaced it, or it is not text): EnterWorktree name ${record.laneId}, keep or remove ${textless === 1 ? 'it' : 'each'} with git add or git rm, ${others}then ExitWorktree action:"merge".`
}

function aside(run: Run, reason: Reason, more: { paths?: string[]; words?: string; status?: FoldFacts['status']; conflicts?: FoldFacts['conflicts']; next?: string; brief?: string } = {}): Outcome {
  const tailed = more.next === undefined && (reason === 'conflicts' || reason === 'reconcile_failed')
  const brief = more.brief ?? (more.next === undefined ? briefWords(reason, run.record) : undefined)
  return {
    status: more.status ?? 'set_aside',
    reason,
    ...(more.paths !== undefined && more.paths.length > 0 ? { paths: more.paths } : {}),
    ...(more.conflicts !== undefined && more.conflicts.length > 0 ? { conflicts: more.conflicts } : {}),
    next: more.next ?? nextWords(reason, run.record, tailed ? '' : more.words),
    ...(tailed && more.words !== undefined ? { why: more.words } : {}),
    ...(brief !== undefined ? { brief } : {}),
  }
}

async function dropLaneState(record: FoldRecord): Promise<void> {
  delete record.placed
  if (record.lane === undefined) return
  await rm(record.lane.keptIndex, { force: true })
  delete record.lane
}

async function staged(record: FoldRecord, known?: WorktreeFacts): Promise<WorktreeFacts | null> {
  if (record.lane === undefined && record.handover === undefined) return null
  return known ?? (await worktreeFacts(record.request.worktreePath))
}

async function settleLaneWorktree(record: FoldRecord, known?: WorktreeFacts): Promise<LiveConflict[]> {
  const facts = known ?? (await worktreeFacts(record.request.worktreePath))
  const { lane, home, handover } = record
  let live: LiveConflict[] = []
  if (handover?.kept !== undefined && record.laneTip !== undefined && (await moveRef(record.repository, `refs/heads/${laneBranchOf(record.laneId)}`, handover.kept, record.laneTip, `mercury fold: lane ${record.laneId} keeps its reconciled merge`))) record.laneTip = handover.kept
  if (facts === null || home === undefined) return live
  if (handover?.kept !== undefined && record.laneTip !== undefined) {
    await forgetMerge(facts)
    if (home.branch !== null) await placeOnBranch(facts, home.branch, record.laneTip)
    else await placeAt(facts, record.laneTip)
    record.home = { branch: home.branch, head: record.laneTip }
    delete record.handover
  } else if (handover !== undefined && record.laneTip !== undefined) {
    await putRoundAway(record, facts)
    live = await leaveConflictLive(facts, home, record.laneTip, handover.targetHead, record.stood ?? NO_OLDER_COPIES)
  } else if (lane !== undefined) {
    await putBack(facts, lane.whole, home.branch !== null ? { branch: home.branch } : { commit: home.head })
    const back = `${lane.keptIndex}.back`
    const kept = await copyFile(lane.keptIndex, back).then(
      () => true,
      error => {
        if (getErrnoCode(error) !== 'ENOENT') throw error
        return false
      },
    )
    if (kept) await renameWithWin32Retry(back, facts.indexPath)
    if (home.merging !== undefined) await resumeMerge(facts, home.merging)
  }
  await dropLaneState(record)
  return live
}

class LaneMoved extends Error {
  constructor() {
    super("the lane's worktree changed again while it was being folded")
  }
}

async function standsAsCaptured(record: FoldRecord, facts: WorktreeFacts, index: string): Promise<boolean> {
  if (record.home === undefined) return false
  if (!(await stat(index).then(() => true, passedOverAs(false)))) return false
  const standing = await standingUnder(facts.root, index)
  return standing.touched.length === 0 && standing.head === record.home.head && standing.branch === record.home.branch
}

async function asCaptured(run: Run, facts: WorktreeFacts): Promise<boolean> {
  return run.capture !== undefined && (await standsAsCaptured(run.record, facts, run.capture.index))
}

async function enterCaptured(run: Run, facts: WorktreeFacts): Promise<void> {
  const { capture } = run
  if (capture === undefined) return
  if (capture.dropped.length > 0) await leaveOutOfIndex(facts.root, capture.index, capture.dropped, 'HEAD')
  await renameWithWin32Retry(capture.index, facts.indexPath)
  delete run.capture
}

async function dropCapture(run: Run): Promise<void> {
  if (run.capture === undefined) return
  await rm(run.capture.index, { force: true })
  delete run.capture
}

function placedAt(run: Run, commit: string): void {
  run.record.placed = commit
  run.store.journal(run.lane.seq, 'fold-stage', run.record)
}

async function stageLane(run: Run, facts: WorktreeFacts, whole: string, candidate: Candidate): Promise<void> {
  const { record } = run
  const keptIndex = laneKeptIndexOf(facts.indexPath)
  const first = record.lane === undefined && record.handover === undefined
  if (first) {
    if (!(await asCaptured(run, facts))) throw new LaneMoved()
    await copyFile(facts.indexPath, keptIndex)
  } else {
    await keepStrays(record, facts)
  }
  delete record.placed
  step(run, 'fold-stage', { candidate: candidate.commit, stage: candidate.stage, ...(first ? { lane: { whole, keptIndex } } : {}) })
  if (first) {
    await enterCaptured(run, facts).catch(async (error: unknown) => {
      await dropLaneState(record)
      throw error
    })
    await forgetMerge(facts)
  }
  await placeAt(facts, candidate.commit)
  placedAt(run, candidate.commit)
}

function waitingCarries(run: Run): WaitingCarry[] {
  const latest = new Map<string, StoredLane>()
  for (const row of run.store.rows()) latest.set(row.laneId, row)
  latest.delete(run.record.laneId)
  return [...latest.values()].flatMap(row => {
    const verdict = row.verdict
    if (row.state !== 'settled' || verdict === null || verdict.status !== 'merge_blocked' || (verdict.reason !== 'outside_leases' && verdict.reason !== 'leased_elsewhere')) return []
    if (verdict.laneTip === undefined || verdict.paths === undefined || verdict.paths.length === 0) return []
    return [{ laneId: row.laneId, laneTip: verdict.laneTip, paths: verdict.paths, ...(row.record.request.again !== undefined ? { again: row.record.request.again } : {}) }]
  })
}

async function finishLanded(run: Run, commitSha: string, words?: string): Promise<FoldVerdict> {
  const { record } = run
  const facts = await staged(record, run.facts)
  if (facts !== null) await keepStrays(record, facts)
  const next = [await freedBy(record.repository, commitSha, waitingCarries(run)), words ?? ''].filter(part => part !== '').join(' ')
  const verdict = verdictOf(run, { status: 'landed', commitSha, ...(next !== '' ? { next } : {}) })
  step(run, 'fold-cleanup', { pending: verdict })
  if (record.laneTip !== undefined) await dropRef(record.repository, `refs/heads/${laneBranchOf(record.laneId)}`, record.laneTip)
  await run.ports.leases?.settle(record.request.worktreePath)
  if (facts !== null && record.home !== undefined) {
    await forgetMerge(facts)
    if (record.home.branch !== null) await placeOnBranch(facts, record.home.branch, commitSha)
    else await placeAt(facts, commitSha)
  }
  delete record.handover
  await dropLaneState(record)
  return verdict
}

async function finishAside(run: Run, outcome: Outcome): Promise<FoldVerdict> {
  const facts = await staged(run.record, run.facts)
  if (facts !== null) await keepStrays(run.record, facts)
  const verdict = verdictOf(run, outcome)
  step(run, 'fold-restore', { pending: verdict })
  await settleLaneWorktree(run.record, run.facts)
  return verdict
}

async function leaseAnswer(run: Run, targetHead: string, landing: readonly TreeChange[]): Promise<Outcome | null> {
  const { record, ports } = run
  if (ports.leases === undefined) return null
  const root = record.request.worktreePath
  const faults = leaseFaults(ports.leases, { root, leases: record.request.leases ?? [] }, landing)
  if (faults === null) return null
  const failing = [...new Set([...faults.outside, ...(faults.held?.paths ?? [])])]
  const carried = await carriedFrom({ repository: record.repository, laneId: record.laneId, target: record.target!, home: record.home?.branch ?? null }, targetHead, landing, failing)
  const own = failing.filter(path => !carried.has(path))
  if (own.length > 0) {
    const outside = faults.outside.filter(path => own.includes(path))
    if (outside.length > 0) return aside(run, 'outside_leases', { paths: outside })
    const held = ports.leases.heldElsewhere(root, own)
    if (held === null) return null
    const by = held.holders !== undefined && held.holders.length > 0 ? `Leased by ${held.holders.slice(0, NAMED_BESIDE).join(', ')}` : 'Another holder leases these paths'
    return aside(run, held.unowned ? 'outside_leases' : 'leased_elsewhere', { paths: held.paths, words: held.words, ...(held.unowned ? {} : { brief: `${by}: ask the holder to release or hand over, then fold again.` }) })
  }
  const lanes = [...new Set(failing.flatMap(path => carried.get(path) ?? []))].map(shortRef)
  const holders = faults.held?.holders ?? []
  const named = `${lanes.slice(0, NAMED_BESIDE).join(', ')}${lanes.length > NAMED_BESIDE ? ' and others' : ''}${holders.length > 0 ? ` (leased by ${holders.slice(0, NAMED_BESIDE).join(', ')})` : ''}`
  return aside(run, faults.held !== null && !faults.held.unowned ? 'leased_elsewhere' : 'outside_leases', {
    status: 'merge_blocked',
    paths: failing,
    next: `The lane carries work of ${named} that ${record.target} does not hold yet: it lands once that work has landed. Then ${record.request.again ?? 'ExitWorktree action:"merge"'} folds it again.`,
    brief: `The lane carries work ${record.target} does not hold yet: it lands once that work has landed. Then ${record.request.again ?? 'ExitWorktree action:"merge"'} folds it again.`,
  })
}

function admitted(ports: FoldPorts): (lane: StoredLane, landing: readonly TreeChange[]) => boolean {
  return (lane, landing) => {
    if (lane.record.leased !== true) return true
    if (ports.leases === undefined || lane.record.holder === undefined) return false
    return leaseFaults(ports.leases, { root: lane.record.request.worktreePath, leases: lane.record.request.leases ?? [] }, landing, lane.record.holder) === null
  }
}

async function blockedRoad(run: Run, facts: WorktreeFacts, targetHead: string, rung: Blocked): Promise<Candidate | FoldVerdict> {
  const { record, ports } = run
  const home = record.home!
  if (rung.baseSha === null) {
    return finishAside(run, aside(run, 'conflicts', { status: 'merge_blocked', next: `${record.target} and the lane share no commit, so there is nothing to merge them on: fold onto the branch the lane was cut from.` }))
  }
  if (rung.unmergeable !== undefined) {
    return finishAside(run, aside(run, 'conflicts', { status: 'merge_blocked', ...(rung.unmergeable.path === '' ? {} : { paths: [rung.unmergeable.path] }), next: unmergeableWords(rung.unmergeable, record.target!) }))
  }
  if (record.lane === undefined && record.handover === undefined && !(await asCaptured(run, facts))) throw new LaneMoved()
  if (record.lane !== undefined) await keepStrays(record, facts)
  step(run, 'fold-stage', { baseSha: rung.baseSha, handover: { targetHead } })
  await dropLaneState(record)
  await dropCapture(run)
  const live = await leaveConflictLive(facts, home, record.laneTip!, targetHead, rung.stood)
  const named = live.length > 0 ? live.map(conflict => conflict.path) : rung.blocked.map(conflict => conflict.path)
  const blocked = (reason: Reason, more: { paths?: string[]; words?: string; next?: string; brief?: string } = {}): Promise<FoldVerdict> =>
    finishAside(run, aside(run, reason, { status: 'merge_blocked', paths: more.paths ?? named, conflicts: live, ...(more.words !== undefined ? { words: more.words } : {}), ...(more.next !== undefined ? { next: more.next } : {}), ...(more.brief !== undefined ? { brief: more.brief } : {}) }))
  if (live.length === 0) {
    delete record.handover
    return blocked('conflicts', { next: `git could not lay the conflict with ${record.target} out in the lane's worktree: merge ${record.target} into the lane there by hand, then fold again.` })
  }
  const textless = live.filter(conflict => conflict.regions === 0).length
  if (textless > 0) return blocked('conflicts', { next: textlessWords(record, textless, live.length), brief: conflictBrief(record) })
  if (record.request.autoReconcile === false || ports.reconcile === undefined || record.reconciled === true) return blocked('conflicts')
  const before = await laneSnapshot(facts)
  step(run, 'fold-stage', { reconciled: true, handover: { targetHead, before: before.whole } })
  const request = { laneId: record.laneId, worktreePath: facts.root, target: record.target!, paths: named, conflicts: await conflictFacts(record.repository, facts.root, rung.blocked, live), ...(record.request.verifyCmd !== undefined ? { verifyCmd: record.request.verifyCmd } : {}) }
  const giveBack = await ports.leases?.handOver(facts.root, named)
  let round: Awaited<ReturnType<typeof reconcileRound>>
  try {
    round = await reconcileRound({ repository: record.repository, facts, targetHead, laneTip: record.laneTip!, message: foldSubject(record.laneId, record.request.name, record.target!), conflicts: rung.blocked, live, before, request, reconcile: ports.reconcile })
  } finally {
    await giveBack?.()
  }
  if ('failed' in round) {
    await putRoundAway(record, facts)
    return blocked('reconcile_failed', { paths: round.paths, words: round.failed })
  }
  await forgetMerge(facts)
  step(run, 'fold-stage', { candidate: round.commit, stage: 'reconciled', handover: { targetHead, kept: round.commit, whole: round.whole } })
  await placeAt(facts, round.commit)
  placedAt(run, round.commit)
  return { commit: round.commit, stage: 'reconciled' }
}

const passes = (verification: FoldVerification): boolean => verification.state === 'verified' || verification.state === 'unverified' || verification.state === 'diagnostics_clean'

async function verifyLink(run: Run, facts: WorktreeFacts, whole: string, link: Link): Promise<FoldVerification> {
  const { record, ports } = run
  if (record.candidate !== link.commit || (record.lane === undefined && record.handover === undefined)) await stageLane(run, facts, whole, { commit: link.commit, stage: link.stage })
  step(run, 'fold-verify')
  const started = (): void => {
    record.verification = unverifiedOf(record.request, true)
    run.store.journal(run.lane.seq, 'fold-verify', record)
  }
  const logPath = join(foldStoreFolder(record.commonDir), 'verify', `${link.laneId}.log`)
  if (!record.request.verifyCmd && ports.members?.length) {
    const plan = await combinedPlan(ports.members, undefined, ports.discovery && { root: facts.root, ...ports.discovery })
    run.notes.set(link.commit, plan.notes)
    if (plan.checks.length > 0 && ports.members.length > 1) {
      if (!ports.runChecks) return { state: 'failed', command: plan.checks[0]!.command, outputTail: 'Combined check incomplete: no permissioned runner is available.' }
      started()
      return ports.runChecks(facts.root, plan, record.request.verifyTimeoutMs ?? DEFAULT_VERIFY_LIMIT_MS)
    }
  }
  const asLaneLeftIt = link.seq === run.lane.seq && (link.stage === 'fast_forward' || link.stage === 'disjoint')
  return verifyTree(facts.root, { command: record.request.verifyCmd, limitMs: record.request.verifyTimeoutMs ?? DEFAULT_VERIFY_LIMIT_MS, logPath, diagnosed: asLaneLeftIt ? record.diagnosed : undefined, signal: ports.signal, onStarted: started })
}

type Sifted = { landing: number; verification: FoldVerification; culprit: { link: Link; verification: FoldVerification } | null }

async function repairCombination(run: Run, facts: WorktreeFacts, link: Link, failure: FoldVerification): Promise<Link | undefined> {
  const { ports, record } = run
  const members = ports.members ?? []
  if (record.request.autoReconcile === false || !ports.reconcile || !ports.leases || record.reconciled || members.length < 2 || members.some(c => !c.checks.length)) return
  if (failure.state !== 'failed' || !failure.command || failure.outputTail?.startsWith('Combined check incomplete:')) return
  const paths = repairFiles(facts.root, members, failure)
  if (!paths.length) return
  const before = await laneSnapshot(facts)
  if (before.tree !== await treeOf(record.repository, link.commit) || before.nested.length) return
  step(run, 'fold-verify', { reconciled: true, verification: failure })
  const message = `${members.map(c => c.lane).join(' + ')}: ${failure.command}\n${failure.outputTail ?? ''}`
  const request = { laneId: record.laneId, worktreePath: facts.root, target: record.target!, paths, conflicts: [], failure: message, verifyCmd: failure.command }
  const giveBack = await ports.leases.handOver(facts.root, paths)
  let round: Awaited<ReturnType<typeof reconcileRound>>
  try {
    round = await reconcileRound({ repository: record.repository, facts, targetHead: record.targetHead!, laneTip: record.laneTip!, message: foldSubject(record.laneId, record.request.name, record.target!), conflicts: [], live: paths.map(path => ({ path, regions: 0 })), before, request, reconcile: ports.reconcile })
  } finally {
    await giveBack?.()
  }
  if ('failed' in round) {
    failure.outputTail = `${message}\n${round.failed}`
    return
  }
  const changed = await changesBetween(record.repository, link.commit, round.commit)
  if (!changed.length || changed.some(change => !paths.includes(change.path))) return
  if (await leaseAnswer(run, record.targetHead!, await changesBetween(record.repository, record.targetHead!, round.commit))) return
  step(run, 'fold-stage', { candidate: round.commit, stage: 'reconciled' })
  await placeAt(facts, round.commit)
  placedAt(run, round.commit)
  return { ...link, commit: round.commit, stage: 'reconciled' }
}

async function sift(run: Run, facts: WorktreeFacts, whole: string, links: readonly Link[]): Promise<Sifted> {
  const all = await verifyLink(run, facts, whole, links.at(-1)!)
  if (passes(all)) return { landing: links.length, verification: all, culprit: null }
  if (links.length === 1) return { landing: 0, verification: all, culprit: { link: links[0]!, verification: all } }
  let green = 0
  let red = links.length
  let greenSaid = all
  let redSaid = all
  while (red - green > 1) {
    const middle = (green + red) >> 1
    const said = await verifyLink(run, facts, whole, links[middle - 1]!)
    if (passes(said)) [green, greenSaid] = [middle, said]
    else [red, redSaid] = [middle, said]
  }
  return { landing: green, verification: green === 0 ? redSaid : greenSaid, culprit: { link: links[red - 1]!, verification: redSaid } }
}

function settleBehind(run: Run, link: Link, outcome: Outcome, verification: FoldVerification): void {
  const row = run.store.one(link.seq)
  if (row === null || row.state === 'settled') return
  const record: FoldRecord = { ...row.record, baseSha: link.baseSha, laneTip: link.laneTip, stage: link.stage, verification, ...(link.stood !== undefined ? { stood: link.stood } : {}) }
  run.store.settle(link.seq, verdictOf({ lane: row, record, waitedMs: Date.now() - row.enqueuedAt }, outcome))
}

async function settleLandedBehind(run: Run, tip: string): Promise<void> {
  const { record } = run
  for (const link of (record.batch?.links ?? []).slice(1, record.batch?.landing ?? 0)) {
    await dropRef(record.repository, `refs/heads/${laneBranchOf(link.laneId)}`, link.laneTip)
    settleBehind(run, link, { status: 'landed', commitSha: tip }, record.verification ?? { state: 'unverified' })
  }
}

function unverified(run: Run, said: FoldVerification): Outcome {
  if (said.state === 'timed_out') return aside(run, 'verify_timed_out')
  return said.command === undefined ? aside(run, 'diagnostics', { paths: run.record.diagnosed?.paths ?? [] }) : aside(run, 'verify_failed')
}

async function attempt(run: Run, facts: WorktreeFacts, whole: string): Promise<FoldVerdict | 'moved'> {
  const { record, ports } = run
  const target = record.target!
  delete record.verification
  delete record.stage
  const targetHead = await branchHead(record.repository, target)
  if (targetHead === null) return finishAside(run, aside(run, 'no_target', { words: `The branch ${target} does not exist` }))
  const untouched = record.lane === undefined && record.handover === undefined
  delete record.publish
  delete record.candidate
  delete record.batch
  delete record.stood
  if (untouched) delete record.diagnosed
  step(run, 'fold-merge', { targetHead, attempt: record.attempt + 1 })
  const rung = await climb({ repository: record.repository, commonDir: record.commonDir, laneId: record.laneId, name: record.request.name, target, targetHead, laneTip: record.laneTip! }, ports)
  if ('nothing' in rung) {
    Object.assign(record, { baseSha: rung.baseSha })
    return finishLanded(run, targetHead, `${target} already holds everything the lane has; nothing moved.`)
  }
  if (rung.stood.target.length + rung.stood.lane.length > 0) record.stood = rung.stood
  const asked = ports.leases !== undefined || ports.diagnostics !== undefined
  const landing = 'blocked' in rung ? rung.contributes : asked ? await changesBetween(record.repository, targetHead, rung.commit) : []
  const refused = await leaseAnswer(run, targetHead, landing)
  if (refused !== null) return finishAside(run, refused)
  let links: Link[]
  if ('blocked' in rung) {
    const answer = await blockedRoad(run, facts, targetHead, rung)
    if (!('commit' in answer)) return answer
    const mended = ports.leases === undefined ? null : await leaseAnswer(run, targetHead, await changesBetween(record.repository, targetHead, answer.commit))
    if (mended !== null) return finishAside(run, mended)
    links = [{ seq: run.lane.seq, laneId: record.laneId, laneTip: record.laneTip!, commit: answer.commit, stage: answer.stage, baseSha: record.baseSha! }]
  } else {
    const asLaneLeftIt = untouched && landing.length > 0 && (rung.stage === 'fast_forward' || rung.stage === 'disjoint')
    const taken = asLaneLeftIt && ports.diagnostics !== undefined ? await ports.diagnostics({ worktreePath: facts.root, paths: landing.map(change => change.path) }) : null
    if (taken !== null) record.diagnosed = { errors: taken.errors.length, checked: taken.checked.length, unchecked: taken.unchecked.length, paths: [...new Set(taken.errors.map(error => error.path))].slice(0, NAMED_PATHS) }
    Object.assign(record, { baseSha: rung.baseSha })
    const first: Link = { seq: run.lane.seq, laneId: record.laneId, laneTip: record.laneTip!, commit: rung.commit, stage: rung.stage, baseSha: rung.baseSha, ...(record.stood !== undefined ? { stood: record.stood } : {}) }
    links = await chainBehind(record, first, await waitingBehind(run.store, run.lane, record), ports, admitted(ports))
  }
  if (ports.beforeCombined) ports.members = await ports.beforeCombined()
  let sifted = await sift(run, facts, whole, links)
  if (sifted.landing === 0 && links.length === 1) {
    const repaired = await repairCombination(run, facts, links[0]!, sifted.verification)
    if (repaired) {
      links = [repaired]
      sifted = await sift(run, facts, whole, links)
    }
  }
  for (;;) {
    ports.checked?.(sifted.verification)
    Object.assign(record, { verification: sifted.verification, stage: links[0]!.stage })
    if (sifted.landing === 0) return finishAside(run, unverified(run, sifted.verification))
    stopWhenAsked(ports.signal)
    Object.assign(record, { candidate: links[sifted.landing - 1]!.commit, batch: { links, landing: sifted.landing } })
    const behind = links.slice(1, sifted.landing).map(link => link.seq)
    const standing = run.store.claim(run.lane.seq, run.at, record, behind)
    if (standing === behind.length) break
    delete record.batch
    links = links.slice(0, standing + 1)
    sifted = await sift(run, facts, whole, links)
  }
  const tip = links[sifted.landing - 1]!.commit
  const published = await publishCandidate({
    repository: record.repository,
    commonDir: record.commonDir,
    laneId: record.laneId,
    target,
    targetHead,
    candidate: tip,
    journal: (name, publish) => step(run, name, publish !== undefined ? { publish } : {}),
  })
  if ('moved' in published) {
    if (record.handover?.kept !== undefined) {
      await keepStrays(record, facts)
      await settleLaneWorktree(record, facts)
      run.recapture = true
    }
    return 'moved'
  }
  if ('refused' in published) return finishAside(run, aside(run, published.refused, { paths: published.paths, words: published.words }))
  await settleLandedBehind(run, tip)
  if (sifted.culprit !== null) {
    const { link, verification } = sifted.culprit
    const reason = verification.state === 'timed_out' ? 'verify_timed_out' : 'verify_failed'
    const culprit = { ...record, laneId: link.laneId }
    const brief = briefWords(reason, culprit)
    settleBehind(run, link, { status: 'set_aside', reason, laneBranch: laneBranchOf(link.laneId), next: nextWords(reason, culprit), ...(brief !== undefined ? { brief } : {}) }, verification)
  }
  return finishLanded(run, tip, run.notes.get(tip)?.join(' '))
}

async function prepare(run: Run): Promise<FoldVerdict | null> {
  const { record, ports } = run
  const facts = await worktreeFacts(record.request.worktreePath)
  if (facts === null) return verdictOf(run, aside(run, 'lane_unreadable', { words: `${record.request.worktreePath} is not a git worktree` }))
  if (record.target !== null && facts.branch === record.target) return verdictOf(run, aside(run, 'lane_unreadable', { words: `${facts.root} has ${record.target} checked out: it is the target, not a lane` }))
  run.facts = facts
  await dropStaleCaptures(facts, new Set(run.store.unsettled().map(lane => lane.seq)))
  const merging = await mergeUnderWay(facts)
  step(run, 'fold-capture', { home: { branch: facts.branch, head: facts.head, ...(merging !== null ? { merging } : {}) } })
  const captured = await captureLane(facts, record.laneId, captureIndexOf(facts, run.lane.seq))
  if ('reason' in captured) return verdictOf(run, aside(run, captured.reason, { paths: captured.paths, words: captured.words, ...(captured.reason === 'conflicts' ? { status: 'merge_blocked' as const } : {}) }))
  Object.assign(record, { laneTip: captured.laneTip })
  if (captured.kept !== null) run.capture = captured.kept
  run.whole = captured.whole
  delete record.diagnosed
  delete record.holder
  Object.assign(record, { prepared: true, leased: ports.leases !== undefined, ...(ports.leases?.holder !== undefined ? { holder: ports.leases.holder } : {}) })
  run.store.journal(run.lane.seq, 'fold-capture', record)
  if (record.target === null) return verdictOf(run, aside(run, 'no_target', { words: 'The lane was cut from a checkout with no branch checked out' }))
  return null
}

async function landLane(run: Run): Promise<FoldVerdict> {
  const { record } = run
  for (let again = false; record.attempt < ATTEMPTS; ) {
    if (run.recapture === true) {
      delete run.recapture
      const refusal = await prepare(run)
      if (refusal !== null) return refusal
    }
    try {
      const verdict = await attempt(run, run.facts!, run.whole!)
      if (verdict !== 'moved') return verdict
    } catch (error) {
      if (!(error instanceof LaneMoved) || again) throw error
      again = true
      record.attempt -= 1
      const refusal = await prepare(run)
      if (refusal !== null) return refusal
    }
  }
  return finishAside(run, aside(run, 'target_moved'))
}

async function afterLeader(run: Run, verdict: FoldVerdict): Promise<FoldVerdict> {
  const { record } = run
  if (verdict.status !== 'landed' || verdict.commitSha === undefined) return verdict
  await run.ports.leases?.settle(record.request.worktreePath)
  if (run.facts === undefined || record.home === undefined || !(await asCaptured(run, run.facts))) return verdict
  await enterCaptured(run, run.facts)
  await forgetMerge(run.facts)
  if (record.home.branch !== null) await placeOnBranch(run.facts, record.home.branch, verdict.commitSha)
  else await placeAt(run.facts, verdict.commitSha)
  return verdict
}

async function hasLanded(record: FoldRecord): Promise<boolean> {
  if (record.candidate === undefined || record.target === null) return false
  const head = await branchHead(record.repository, record.target)
  return head !== null && (head === record.candidate || (await isAncestor(record.repository, record.candidate, head)))
}

async function settleInterrupted(run: Run, why: string): Promise<FoldVerdict> {
  const { record } = run
  step(run, 'fold-recover', { recoveries: (record.recoveries ?? 0) + 1 })
  const landed = await hasLanded(record)
  if (record.publish !== undefined && record.candidate !== undefined && record.targetHead !== undefined) {
    if (!landed) await undoPublish(record.repository, record.publish, record.targetHead, record.candidate)
    await releasePublish(record.publish)
  }
  if (landed) {
    await settleLandedBehind(run, record.candidate!)
    return finishLanded(run, record.candidate!)
  }
  if (record.pending?.status === 'landed' && record.pending.commitSha !== undefined) return finishLanded(run, record.pending.commitSha)
  if (record.laneTip === undefined) {
    const facts = await worktreeFacts(record.request.worktreePath)
    const captured = facts === null || facts.branch === record.target ? null : await captureLane(facts, record.laneId)
    if (captured !== null && 'laneTip' in captured) Object.assign(record, { laneTip: captured.laneTip })
  }
  const facts = await staged(record)
  if (facts !== null) await keepStrays(record, facts).catch(passedOver)
  const live = await settleLaneWorktree(record, facts ?? undefined)
  if (record.pending !== undefined) return record.pending
  if (live.length > 0) return verdictOf(run, aside(run, 'conflicts', { status: 'merge_blocked', paths: live.map(conflict => conflict.path), conflicts: live, words: why }))
  return verdictOf(run, aside(run, 'interrupted', { words: why }))
}

async function givenUp(run: Run, why: string, failure: string): Promise<FoldVerdict> {
  const { record } = run
  if (record.pending !== undefined) return record.pending
  if (await hasLanded(record)) return verdictOf(run, { status: 'landed', commitSha: record.candidate!, next: `It landed, and what follows a landing did not finish (${failure}).` })
  return verdictOf(run, aside(run, 'interrupted', { words: (await nothingToPutBack(run)) ? why : `The fold stopped and could not be put back (${failure}).` }))
}

async function nothingToPutBack(run: Run): Promise<boolean> {
  const { record } = run
  if (record.publish !== undefined) return false
  if (record.lane === undefined && record.placed === undefined && record.handover === undefined) return true
  const facts = await worktreeFacts(record.request.worktreePath)
  return facts !== null && (await standsAsCaptured(record, facts, captureIndexOf(facts, run.lane.seq)).catch(passedOverAs(false)))
}

function causeWithin(message: string, record: FoldRecord): string {
  const roots = [record.commonDir, record.request.worktreePath, record.publish?.checkout].filter((root): root is string => root !== undefined && root !== '').sort((one, other) => other.length - one.length)
  let said = message
  for (const root of roots) {
    if (said.length <= CAUSE_CHARS) break
    const forward = root.replaceAll('\\', '/')
    said = said.replaceAll(forward, `…/${basename(root)}`).replaceAll(forward.replaceAll('/', '\\'), `…\\${basename(root)}`)
  }
  return said
}

async function putBackOrGiveUp(run: Run, why: string): Promise<FoldVerdict> {
  for (;;) {
    try {
      const verdict = await settleInterrupted(run, why)
      step(run, 'fold-settle', { pending: verdict })
      return verdict
    } catch (error) {
      logForDebugging(`fold of lane ${run.record.laneId} could not be put back at ${run.at}: ${errorMessage(error)}`)
      if ((run.record.recoveries ?? 0) >= RECOVERY_TRIES) return givenUp(run, why, causeWithin(errorMessage(error), run.record))
    }
  }
}

async function settled(run: Run, work: () => Promise<FoldVerdict>): Promise<FoldVerdict> {
  let verdict: FoldVerdict
  try {
    verdict = await work()
    step(run, 'fold-settle', { pending: verdict })
  } catch (error) {
    logForDebugging(`fold of lane ${run.record.laneId} stopped at ${run.at}: ${errorMessage(error)}`)
    verdict = await putBackOrGiveUp(run, `The fold stopped at ${run.at}: ${causeWithin(errorMessage(error), run.record)}.`)
  }
  run.store.settle(run.lane.seq, verdict)
  return verdict
}

async function recoverHead(store: FoldStore, head: StoredLane, ports: FoldPorts): Promise<FoldVerdict | null> {
  if (!(await store.take(head))) return null
  const taken = store.one(head.seq) ?? head
  try {
    const record = await ownRecord(store.commonDir, taken.record)
    if (record === null) {
      const verdict = observedMergeVerdict({ record: `fold-queue:${taken.seq}`, laneId: taken.laneId, status: 'set_aside', reason: 'lane_unreadable', target: '(none)', verification: { state: 'unverified' }, next: FOREIGN_RECORD_WORDS })
      store.settle(head.seq, verdict)
      return verdict
    }
    const run: Run = { store, lane: taken, record, ports: { ...(ports.leases !== undefined ? { leases: ports.leases } : {}) }, waitedMs: 0, at: 'fold-recover', notes: new Map() }
    const verdict = await putBackOrGiveUp(run, `The process folding it ended at ${taken.step}.`)
    store.settle(head.seq, verdict)
    const facts = await worktreeFacts(head.record.request.worktreePath)
    if (facts !== null) await rm(captureIndexOf(facts, head.seq), { force: true })
    return verdict
  } finally {
    store.leave(head.seq)
  }
}

async function takeTurn(run: Run): Promise<number | FoldVerdict> {
  const { store, lane: mine, ports } = run
  const started = Date.now()
  for (let naps = 0; ; naps++) {
    const waiting = store.unsettled()
    const head = waiting[0]
    if (!waiting.some(lane => lane.seq === mine.seq)) {
      const settledBy = store.one(mine.seq)?.verdict
      if (settledBy === undefined || settledBy === null) throw new Error(`lane ${mine.laneId} left the fold queue before its turn`)
      return settledBy
    }
    if (ports.signal?.aborted === true) {
      const stopped = verdictOf(run, aside(run, 'interrupted', { words: `The fold stopped at ${run.at}: ${STOPPED}.` }))
      if (store.settleUnclaimed(mine.seq, stopped)) return stopped
    }
    if (head === undefined) continue
    if (head.seq === mine.seq) {
      if (await store.take(head)) return Date.now() - started
      continue
    }
    if (!(await store.ownerLives(head))) {
      await recoverHead(store, head, ports)
      continue
    }
    const ahead = waiting.slice(0, waiting.findIndex(lane => lane.seq === mine.seq))
    ports.onWaiting?.({ laneId: mine.laneId, position: ahead.length, ahead: ahead.map(lane => ({ laneId: lane.laneId, step: lane.step, ownerPid: lane.ownerPid, forMs: Date.now() - (lane.startedAt ?? lane.enqueuedAt) })) })
    await sleep(Math.min(WAIT_STEP_MS * (naps + 1), WAIT_CEILING_MS))
  }
}

export async function foldLane(request: FoldRequest, ports: FoldPorts = {}): Promise<FoldVerdict> {
  const older = await gitOlderThan(FOLD_GIT_FLOOR)
  if (older !== null) {
    return observedMergeVerdict({ record: 'fold-queue:unqueued', laneId: laneIdOf(request.worktreePath), status: 'set_aside', reason: 'lane_unreadable', target: request.target ?? '(none)', verification: unverifiedOf(request), next: `The fold needs git ${FOLD_GIT_FLOOR.join('.')} or later, and this machine has git ${older}: update git, then fold again.` })
  }
  const facts = await worktreeFacts(request.worktreePath)
  if (facts === null) {
    const next = (await headUnborn(request.worktreePath)) ? `${request.worktreePath} has no commit yet: make the first commit, then fold again.` : `${request.worktreePath} is not a git worktree.`
    return observedMergeVerdict({ record: 'fold-queue:unqueued', laneId: laneIdOf(request.worktreePath), status: 'set_aside', reason: 'lane_unreadable', target: request.target ?? '(none)', verification: unverifiedOf(request), next })
  }
  const record: FoldRecord = {
    request: { ...request, worktreePath: facts.root },
    repository: facts.commonDir,
    commonDir: facts.commonDir,
    laneId: laneIdOf(facts.root),
    target: request.target ?? (await readWorktreeTarget(facts.root).catch(passedOver)) ?? null,
    attempt: 0,
  }
  const store = await openFoldStore(facts.commonDir)
  try {
    const run: Run = { store, lane: await store.enqueue(record), record, ports, waitedMs: 0, at: 'fold-enqueue', notes: new Map() }
    try {
      let behindLeader: FoldVerdict | null = null
      const verdict = await settled(run, async () => {
        faultPoint('fold-enqueue', `${record.repository}#${record.laneId}`)
        const early = !store.unsettled().some(lane => lane.seq < run.lane.seq && lane.record.request.worktreePath === record.request.worktreePath)
        const refusal = early ? await prepare(run) : null
        if (refusal !== null) return refusal
        const turn = await takeTurn(run)
        if (typeof turn !== 'number') {
          behindLeader = turn
          return turn
        }
        run.waitedMs = turn
        const late = early ? null : await prepare(run)
        return late ?? landLane(run)
      })
      return behindLeader === null ? verdict : await afterLeader(run, verdict)
    } finally {
      await dropCapture(run)
      store.leave(run.lane.seq)
    }
  } finally {
    store.close()
  }
}

export async function foldRecover(from: string): Promise<FoldVerdict[]> {
  const facts = (await foldQueueStands(from)) ? await worktreeFacts(from) : null
  if (facts === null) return []
  const store = await openFoldStore(facts.commonDir)
  try {
    const verdicts: FoldVerdict[] = []
    for (const lane of store.unsettled()) {
      if (await store.ownerLives(lane)) break
      const verdict = await recoverHead(store, lane, {})
      if (verdict !== null) verdicts.push(verdict)
    }
    return verdicts
  } finally {
    store.close()
  }
}

export async function foldQueueRows(from: string): Promise<QueueRow[]> {
  const facts = (await foldQueueStands(from)) ? await worktreeFacts(from) : null
  if (facts === null) return []
  const store = await openFoldStore(facts.commonDir)
  try {
    return store.rows().map(({ record: _record, ownerStart: _ownerStart, ...row }) => row)
  } finally {
    store.close()
  }
}
