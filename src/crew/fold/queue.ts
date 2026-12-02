import { copyFile, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { isMercuryEphemeralLanePath } from '../../platform/git/worktree/delta.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { faultPoint } from '../../platform/substrate/durablePublish.js'
import { observedMergeVerdict } from '../payloads/observed.js'
import { foldQueueStands } from './atStart.js'
import { chainBehind, waitingBehind, type Link } from './batch.js'
import { carriedFrom, leaseFaults, shortRef } from './carried.js'
import { captureLane, laneSnapshot, type KeptCapture } from './capture.js'
import { DEFAULT_VERIFY_LIMIT_MS, laneBranchOf, type FoldFacts, type FoldPorts, type FoldRequest, type FoldStage, type FoldStep, type FoldVerdict, type QueueRow } from './contracts.js'
import { blobsAt, branchHead, changesBetween, commitOf, commitTree, dropRef, forgetMerge, keepRef, leaveOutOfIndex, moveRef, placeAt, placeOnBranch, putBack, standingUnder, treeOf, worktreeFacts, type TreeChange, type WorktreeFacts } from './git.js'
import { climb, type Blocked } from './ladder.js'
import { publishCandidate, releasePublish, undoPublish } from './publish.js'
import { leaveConflictLive, reconcileRound, type LiveConflict } from './reconcile.js'
import { foldStoreFolder, openFoldStore, type FoldRecord, type FoldStore, type StoredLane } from './store.js'
import { verifyTree } from './verify.js'

const WAIT_STEP_MS = 40
const WAIT_CEILING_MS = 1000
const ATTEMPTS = 2
const RECOVERY_TRIES = 3
const NAMED_PATHS = 64
const NAMED_BESIDE = 3
const NO_OLDER_COPIES = { target: [], lane: [] }

type Run = { store: FoldStore; lane: StoredLane; record: FoldRecord; ports: FoldPorts; waitedMs: number; at: FoldStep; facts?: WorktreeFacts; whole?: string; capture?: KeptCapture }
type Outcome = Pick<FoldFacts, 'status'> & Partial<Omit<FoldFacts, 'status' | 'laneId' | 'target' | 'waitedMs'>>
type Reason = NonNullable<FoldFacts['reason']>
type Candidate = { commit: string; stage: FoldStage }
type FoldVerification = FoldFacts['verification']

function verdictOf(run: Pick<Run, 'lane' | 'record' | 'waitedMs'>, outcome: Outcome): FoldVerdict {
  const { record } = run
  const { strays, stood } = record
  const kept = strays === undefined ? '' : `${strays.files} ${strays.files === 1 ? 'file' : 'files'} changed in the lane's worktree while it was verified: kept at ${strays.ref}.`
  const older = outcome.status !== 'landed' || stood === undefined ? [] : stood.target
  const left = older.length === 0 ? '' : `${older.length} older ${older.length === 1 ? 'copy the lane carried was' : 'copies the lane carried were'} left out, ${record.target}'s newer version stands: ${older.slice(0, NAMED_BESIDE).join(', ')}${older.length > NAMED_BESIDE ? ', …' : ''}.`
  const next = [outcome.next ?? '', kept, left].filter(part => part !== '').join(' ')
  return observedMergeVerdict({
    record: `fold-queue:${run.lane.seq}`,
    laneId: record.laneId,
    target: record.target ?? '(none)',
    ...(record.baseSha !== undefined ? { baseSha: record.baseSha } : {}),
    ...(record.laneTip !== undefined ? { laneTip: record.laneTip } : {}),
    ...(record.laneTip !== undefined && outcome.status !== 'landed' ? { laneBranch: laneBranchOf(record.laneId) } : {}),
    ...(record.stage !== undefined ? { stage: record.stage } : {}),
    verification: record.verification ?? { state: 'unverified' },
    ...(record.reconciled !== undefined ? { reconciler: { ran: record.reconciled } } : {}),
    waitedMs: run.waitedMs,
    ...outcome,
    ...(next !== '' ? { next } : {}),
  })
}

function step(run: Run, name: FoldStep, patch: Partial<FoldRecord> = {}): void {
  Object.assign(run.record, patch)
  run.at = name
  run.store.journal(run.lane.seq, name, run.record)
  faultPoint(name, `${run.record.repository}#${run.record.laneId}`)
}

function nextWords(reason: Reason, record: FoldRecord, words = ''): string {
  const lane = laneBranchOf(record.laneId)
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
      return `${words === '' ? '' : `${words}. `}The conflict is live in the lane's worktree: EnterWorktree name ${record.laneId}, Git op:"conflicts" and op:"resolve", then ExitWorktree action:"merge".`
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
      return `${words} The lane's work is on ${lane}; fold again.`.trim()
  }
}

function aside(run: Run, reason: Reason, more: { paths?: string[]; words?: string; status?: FoldFacts['status']; conflicts?: FoldFacts['conflicts']; next?: string } = {}): Outcome {
  return {
    status: more.status ?? 'set_aside',
    reason,
    ...(more.paths !== undefined && more.paths.length > 0 ? { paths: more.paths } : {}),
    ...(more.conflicts !== undefined && more.conflicts.length > 0 ? { conflicts: more.conflicts } : {}),
    next: more.next ?? nextWords(reason, run.record, more.words),
  }
}

async function dropLaneState(record: FoldRecord): Promise<void> {
  if (record.lane === undefined) return
  await rm(record.lane.keptIndex, { force: true })
  delete record.lane
}

async function keepStrays(record: FoldRecord, facts: WorktreeFacts): Promise<void> {
  const { candidate } = record
  if (candidate === undefined) return
  const standing = await standingUnder(facts.root, facts.indexPath)
  if (standing.head !== candidate || !standing.touched.some(path => !isMercuryEphemeralLanePath(path))) return
  const now = await laneSnapshot(facts)
  const written = (await changesBetween(record.repository, candidate, now.tree)).filter(change => change.status !== 'D')
  const held = record.lane === undefined ? new Map<string, string>() : await blobsAt(record.repository, record.lane.whole, written.map(change => change.path))
  const strays = written.filter(change => held.get(change.path) !== change.newBlob)
  if (strays.length === 0) return
  const ref = `refs/mercury-fold/verify/${record.laneId}`
  const earlier = await commitOf(record.repository, ref)
  const kept = await commitTree(record.repository, now.tree, earlier === null ? [candidate] : [candidate, earlier], `Kept from lane ${record.laneId}: what changed in its worktree while it was verified`)
  await keepRef(record.repository, ref, kept, `mercury fold: lane ${record.laneId} keeps what changed while it was verified`)
  record.strays = { ref, files: strays.length }
}

async function staged(record: FoldRecord, known?: WorktreeFacts): Promise<WorktreeFacts | null> {
  if (record.lane === undefined && record.handover === undefined) return null
  return known ?? (await worktreeFacts(record.request.worktreePath))
}

async function settleLaneWorktree(record: FoldRecord, known?: WorktreeFacts): Promise<LiveConflict[]> {
  const facts = known ?? (await worktreeFacts(record.request.worktreePath))
  const { lane, home, handover } = record
  let live: LiveConflict[] = []
  if (facts === null || home === undefined) return live
  if (handover?.kept !== undefined && record.laneTip !== undefined) {
    if (await moveRef(record.repository, `refs/heads/${laneBranchOf(record.laneId)}`, handover.kept, record.laneTip, `mercury fold: lane ${record.laneId} keeps its reconciled merge`)) record.laneTip = handover.kept
    await forgetMerge(facts)
    if (home.branch !== null) await placeOnBranch(facts, home.branch, record.laneTip)
    else await placeAt(facts, record.laneTip)
    record.home = { branch: home.branch, head: record.laneTip }
    delete record.handover
  } else if (handover !== undefined && record.laneTip !== undefined) {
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
    if (kept) await rename(back, facts.indexPath)
  }
  await dropLaneState(record)
  return live
}

class LaneMoved extends Error {
  constructor() {
    super("the lane's worktree changed again while it was being folded")
  }
}

async function asCaptured(run: Run, facts: WorktreeFacts): Promise<boolean> {
  const { capture, record } = run
  if (capture === undefined || record.home === undefined) return false
  const standing = await standingUnder(facts.root, capture.index)
  return standing.touched.length === 0 && standing.head === record.home.head && standing.branch === record.home.branch
}

async function enterCaptured(run: Run, facts: WorktreeFacts): Promise<void> {
  const { capture } = run
  if (capture === undefined) return
  delete run.capture
  if (capture.dropped.length > 0) await leaveOutOfIndex(facts.root, capture.index, capture.dropped, 'HEAD')
  await rename(capture.index, facts.indexPath)
}

async function dropCapture(run: Run): Promise<void> {
  if (run.capture === undefined) return
  await rm(run.capture.index, { force: true })
  delete run.capture
}

async function stageLane(run: Run, facts: WorktreeFacts, whole: string, candidate: Candidate): Promise<void> {
  const keptIndex = `${facts.indexPath}.mercury-fold-kept`
  const first = run.record.lane === undefined && run.record.handover === undefined
  if (first) {
    if (!(await asCaptured(run, facts))) throw new LaneMoved()
    await copyFile(facts.indexPath, keptIndex)
  }
  if (!first) await keepStrays(run.record, facts)
  step(run, 'fold-stage', { candidate: candidate.commit, stage: candidate.stage, ...(first ? { lane: { whole, keptIndex } } : {}) })
  if (first) await enterCaptured(run, facts)
  await placeAt(facts, candidate.commit)
}

async function finishLanded(run: Run, commitSha: string, words?: string): Promise<FoldVerdict> {
  const { record } = run
  const facts = await staged(record, run.facts)
  if (facts !== null) await keepStrays(record, facts)
  const verdict = verdictOf(run, { status: 'landed', commitSha, ...(words !== undefined ? { next: words } : {}) })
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
    return held === null ? null : aside(run, held.unowned ? 'outside_leases' : 'leased_elsewhere', { paths: held.paths, words: held.words })
  }
  const lanes = [...new Set(failing.flatMap(path => carried.get(path) ?? []))].map(shortRef)
  const holders = faults.held?.holders ?? []
  const named = `${lanes.slice(0, NAMED_BESIDE).join(', ')}${lanes.length > NAMED_BESIDE ? ' and others' : ''}${holders.length > 0 ? ` (leased by ${holders.slice(0, NAMED_BESIDE).join(', ')})` : ''}`
  return aside(run, faults.held !== null && !faults.held.unowned ? 'leased_elsewhere' : 'outside_leases', {
    status: 'merge_blocked',
    paths: failing,
    next: `The lane carries work of ${named} that ${record.target} does not hold yet: it lands once that work has landed. Then ${record.request.again ?? 'ExitWorktree action:"merge"'} folds it again.`,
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
  if (rung.baseSha === null) return finishAside(run, aside(run, 'conflicts', { status: 'merge_blocked', words: `${record.target} and the lane share no commit` }))
  if (record.lane === undefined && record.handover === undefined && !(await asCaptured(run, facts))) throw new LaneMoved()
  step(run, 'fold-stage', { baseSha: rung.baseSha, handover: { targetHead } })
  await dropLaneState(record)
  await dropCapture(run)
  const live = await leaveConflictLive(facts, home, record.laneTip!, targetHead, rung.stood)
  const named = live.length > 0 ? live.map(conflict => conflict.path) : rung.blocked.map(conflict => conflict.path)
  const blocked = (reason: Reason, more: { paths?: string[]; words?: string } = {}): Promise<FoldVerdict> =>
    finishAside(run, aside(run, reason, { status: 'merge_blocked', paths: more.paths ?? named, conflicts: live, ...(more.words !== undefined ? { words: more.words } : {}) }))
  if (live.length === 0) {
    delete record.handover
    return blocked('conflicts', { words: 'git could not lay the conflict out in the worktree' })
  }
  if (record.request.autoReconcile === false || ports.reconcile === undefined || record.reconciled === true) return blocked('conflicts')
  step(run, 'fold-stage', { reconciled: true })
  await ports.leases?.handOver(facts.root, named)
  const message = `Fold lane ${record.laneId} into ${record.target}`
  const request = { laneId: record.laneId, worktreePath: facts.root, target: record.target!, paths: named, ...(record.request.verifyCmd !== undefined ? { verifyCmd: record.request.verifyCmd } : {}) }
  const round = await reconcileRound({ repository: record.repository, facts, targetHead, laneTip: record.laneTip!, message, conflicts: rung.blocked, live, request, reconcile: ports.reconcile })
  if ('failed' in round) {
    await forgetMerge(facts)
    return blocked('reconcile_failed', { paths: round.paths, words: round.failed })
  }
  await forgetMerge(facts)
  step(run, 'fold-stage', { candidate: round.commit, stage: 'reconciled', handover: { targetHead, kept: round.commit } })
  await placeAt(facts, round.commit)
  return { commit: round.commit, stage: 'reconciled' }
}

const passes = (verification: FoldVerification): boolean => verification.state === 'verified' || verification.state === 'unverified' || verification.state === 'diagnostics_clean'

async function verifyLink(run: Run, facts: WorktreeFacts, whole: string, link: Link): Promise<FoldVerification> {
  const { record } = run
  if (record.candidate !== link.commit || (record.lane === undefined && record.handover === undefined)) await stageLane(run, facts, whole, { commit: link.commit, stage: link.stage })
  step(run, 'fold-verify')
  const logPath = join(foldStoreFolder(record.commonDir), 'verify', `${link.laneId}.log`)
  const asLaneLeftIt = link.seq === run.lane.seq && (link.stage === 'fast_forward' || link.stage === 'disjoint')
  return verifyTree(facts.root, { command: record.request.verifyCmd, limitMs: record.request.verifyTimeoutMs ?? DEFAULT_VERIFY_LIMIT_MS, logPath, diagnosed: asLaneLeftIt ? record.diagnosed : undefined })
}

type Sifted = { landing: number; verification: FoldVerification; culprit: { link: Link; verification: FoldVerification } | null }

async function sift(run: Run, facts: WorktreeFacts, whole: string, links: readonly Link[]): Promise<Sifted> {
  const whole_ = await verifyLink(run, facts, whole, links.at(-1)!)
  if (passes(whole_)) return { landing: links.length, verification: whole_, culprit: null }
  if (links.length === 1 || whole_.state === 'timed_out') return { landing: 0, verification: whole_, culprit: { link: links[0]!, verification: whole_ } }
  let green = 0
  let red = links.length
  let greenSaid = whole_
  let redSaid = whole_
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

async function attempt(run: Run, facts: WorktreeFacts, whole: string): Promise<FoldVerdict | 'moved'> {
  const { record, ports } = run
  const target = record.target!
  const targetHead = await branchHead(record.repository, target)
  if (targetHead === null) return finishAside(run, aside(run, 'no_target', { words: `the branch ${target} does not exist` }))
  const untouched = record.lane === undefined && record.handover === undefined
  delete record.publish
  delete record.candidate
  delete record.batch
  delete record.stood
  if (untouched) delete record.diagnosed
  step(run, 'fold-merge', { targetHead, attempt: record.attempt + 1 })
  const rung = await climb({ repository: record.repository, commonDir: record.commonDir, laneId: record.laneId, target, targetHead, laneTip: record.laneTip! }, ports)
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
    links = [{ seq: run.lane.seq, laneId: record.laneId, laneTip: record.laneTip!, commit: answer.commit, stage: answer.stage, baseSha: record.baseSha! }]
  } else {
    const asLaneLeftIt = untouched && landing.length > 0 && (rung.stage === 'fast_forward' || rung.stage === 'disjoint')
    const taken = asLaneLeftIt && ports.diagnostics !== undefined ? await ports.diagnostics({ worktreePath: facts.root, paths: landing.map(change => change.path) }) : null
    if (taken !== null) record.diagnosed = { errors: taken.errors.length, checked: taken.checked.length, unchecked: taken.unchecked.length, paths: [...new Set(taken.errors.map(error => error.path))].slice(0, NAMED_PATHS) }
    Object.assign(record, { baseSha: rung.baseSha })
    const first: Link = { seq: run.lane.seq, laneId: record.laneId, laneTip: record.laneTip!, commit: rung.commit, stage: rung.stage, baseSha: rung.baseSha, ...(record.stood !== undefined ? { stood: record.stood } : {}) }
    links = await chainBehind(record, first, await waitingBehind(run.store, run.lane, record), ports, admitted(ports))
  }
  const sifted = await sift(run, facts, whole, links)
  Object.assign(record, { verification: sifted.verification, stage: links[0]!.stage })
  if (sifted.landing === 0) {
    if (sifted.verification.state === 'timed_out') return finishAside(run, aside(run, 'verify_timed_out'))
    return finishAside(run, sifted.verification.command === undefined ? aside(run, 'diagnostics', { paths: record.diagnosed?.paths ?? [] }) : aside(run, 'verify_failed'))
  }
  const tip = links[sifted.landing - 1]!.commit
  Object.assign(record, { candidate: tip, batch: { links, landing: sifted.landing } })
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
    }
    return 'moved'
  }
  if ('refused' in published) return finishAside(run, aside(run, published.refused, { paths: published.paths, words: published.words }))
  await settleLandedBehind(run, tip)
  if (sifted.culprit !== null) {
    const failed = sifted.culprit.verification
    settleBehind(run, sifted.culprit.link, { status: 'set_aside', reason: 'verify_failed', laneBranch: laneBranchOf(sifted.culprit.link.laneId), next: nextWords('verify_failed', { ...record, laneId: sifted.culprit.link.laneId }) }, failed)
  }
  return finishLanded(run, tip)
}

async function prepare(run: Run): Promise<FoldVerdict | null> {
  const { record, ports } = run
  const facts = await worktreeFacts(record.request.worktreePath)
  if (facts === null) return verdictOf(run, aside(run, 'lane_unreadable', { words: `${record.request.worktreePath} is not a git worktree` }))
  if (record.target === null) return verdictOf(run, aside(run, 'no_target', { words: 'the lane was cut from a checkout with no branch checked out' }))
  if (facts.branch === record.target) return verdictOf(run, aside(run, 'lane_unreadable', { words: `${facts.root} has ${record.target} checked out: it is the target, not a lane` }))
  run.facts = facts
  step(run, 'fold-capture', { home: { branch: facts.branch, head: facts.head } })
  const captured = await captureLane(facts, record.laneId, true)
  if ('reason' in captured) return verdictOf(run, aside(run, captured.reason, { paths: captured.paths, words: captured.words, ...(captured.reason === 'conflicts' ? { status: 'merge_blocked' as const } : {}) }))
  Object.assign(record, { laneTip: captured.laneTip })
  if (captured.kept !== null) run.capture = captured.kept
  run.whole = captured.whole
  delete record.diagnosed
  delete record.holder
  Object.assign(record, { prepared: true, leased: ports.leases !== undefined, ...(ports.leases?.holder !== undefined ? { holder: ports.leases.holder } : {}) })
  run.store.journal(run.lane.seq, 'fold-capture', record)
  return null
}

async function landLane(run: Run): Promise<FoldVerdict> {
  const { record } = run
  let captured = record.laneTip
  for (let again = false; record.attempt < ATTEMPTS; ) {
    const whole = record.laneTip === captured ? run.whole! : await treeOf(record.repository, record.laneTip!)
    try {
      const verdict = await attempt(run, run.facts!, whole)
      if (verdict !== 'moved') return verdict
    } catch (error) {
      if (!(error instanceof LaneMoved) || again) throw error
      again = true
      record.attempt -= 1
      const refusal = await prepare(run)
      if (refusal !== null) return refusal
      captured = record.laneTip
    }
  }
  return finishAside(run, aside(run, 'target_moved'))
}

async function afterLeader(run: Run, verdict: FoldVerdict): Promise<FoldVerdict> {
  const { record } = run
  run.store.leave(run.lane.seq)
  if (verdict.status !== 'landed' || verdict.commitSha === undefined) return verdict
  await run.ports.leases?.settle(record.request.worktreePath)
  if (run.facts === undefined || record.home === undefined) return verdict
  if (!(await asCaptured(run, run.facts))) return { ...verdict, next: `The lane's worktree changed after it was captured: what it held then is on ${verdict.target ?? 'its target'}, and the worktree is left as it stands.` }
  await enterCaptured(run, run.facts)
  if (record.home.branch !== null) await placeOnBranch(run.facts, record.home.branch, verdict.commitSha)
  else await placeAt(run.facts, verdict.commitSha)
  return verdict
}

async function settleInterrupted(run: Run, why: string): Promise<FoldVerdict> {
  const { record } = run
  step(run, 'fold-recover', { recoveries: (record.recoveries ?? 0) + 1 })
  const landed = record.candidate !== undefined && record.target !== null && (await branchHead(record.repository, record.target)) === record.candidate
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
    const captured = facts === null || facts.branch === record.target ? null : await captureLane(facts, record.laneId, false)
    if (captured !== null && 'laneTip' in captured) Object.assign(record, { laneTip: captured.laneTip })
  }
  const facts = await staged(record)
  if (facts !== null) await keepStrays(record, facts).catch(passedOver)
  const live = await settleLaneWorktree(record, facts ?? undefined)
  if (record.pending !== undefined) return record.pending
  if (live.length > 0) return verdictOf(run, aside(run, 'conflicts', { status: 'merge_blocked', paths: live.map(conflict => conflict.path), conflicts: live, words: why }))
  return verdictOf(run, aside(run, 'interrupted', { words: why }))
}

async function givenUp(run: Run, failure: string): Promise<FoldVerdict> {
  const { record } = run
  if (record.pending !== undefined) return record.pending
  const landed = record.candidate !== undefined && record.target !== null && (await branchHead(record.repository, record.target)) === record.candidate
  if (landed) return verdictOf(run, { status: 'landed', commitSha: record.candidate!, next: `It landed, and what follows a landing did not finish (${failure}).` })
  return verdictOf(run, aside(run, 'interrupted', { words: `The fold stopped and could not be put back (${failure}).` }))
}

async function putBackOrGiveUp(run: Run, why: string): Promise<FoldVerdict> {
  for (;;) {
    try {
      const verdict = await settleInterrupted(run, why)
      step(run, 'fold-settle', { pending: verdict })
      return verdict
    } catch (error) {
      logForDebugging(`fold of lane ${run.record.laneId} could not be put back at ${run.at}: ${errorMessage(error)}`)
      if ((run.record.recoveries ?? 0) >= RECOVERY_TRIES) return givenUp(run, errorMessage(error).slice(0, 120))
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
    verdict = await putBackOrGiveUp(run, `The fold stopped at ${run.at}: ${errorMessage(error).slice(0, 120)}.`)
  }
  run.store.settle(run.lane.seq, verdict)
  return verdict
}

async function recoverHead(store: FoldStore, head: StoredLane, ports: FoldPorts): Promise<FoldVerdict | null> {
  if (!(await store.take(head))) return null
  const run: Run = { store, lane: head, record: head.record, ports: { ...(ports.leases !== undefined ? { leases: ports.leases } : {}) }, waitedMs: 0, at: 'fold-recover' }
  const verdict = await putBackOrGiveUp(run, `The process folding it ended at ${head.step}.`)
  store.settle(head.seq, verdict)
  return verdict
}

async function takeTurn(store: FoldStore, mine: StoredLane, ports: FoldPorts): Promise<number | FoldVerdict> {
  const started = Date.now()
  for (let naps = 0; ; naps++) {
    const waiting = store.unsettled()
    const head = waiting[0]
    if (!waiting.some(lane => lane.seq === mine.seq)) {
      const settledBy = store.one(mine.seq)?.verdict
      if (settledBy === undefined || settledBy === null) throw new Error(`lane ${mine.laneId} left the fold queue before its turn`)
      return settledBy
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

export function laneIdOf(worktreePath: string): string {
  return basename(worktreePath)
}

export async function foldLane(request: FoldRequest, ports: FoldPorts = {}): Promise<FoldVerdict> {
  const facts = await worktreeFacts(request.worktreePath)
  if (facts === null) {
    return observedMergeVerdict({ record: 'fold-queue:unqueued', laneId: laneIdOf(request.worktreePath), status: 'set_aside', reason: 'lane_unreadable', target: request.target ?? '(none)', verification: { state: 'unverified' }, next: `${request.worktreePath} is not a git worktree.` })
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
    const run: Run = { store, lane: await store.enqueue(record), record, ports, waitedMs: 0, at: 'fold-enqueue' }
    try {
      let behindLeader: FoldVerdict | null = null
      const verdict = await settled(run, async () => {
        faultPoint('fold-enqueue', `${record.repository}#${record.laneId}`)
        const early = !store.unsettled().some(lane => lane.seq < run.lane.seq && lane.record.request.worktreePath === record.request.worktreePath)
        const refusal = early ? await prepare(run) : null
        if (refusal !== null) return refusal
        const turn = await takeTurn(store, run.lane, ports)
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
