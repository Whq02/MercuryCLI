import { copyFile, rename, rm } from 'node:fs/promises'
import { basename } from 'node:path'
import { sleep } from '../../platform/async/sleep.js'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { passedOver } from '../../platform/errors/passedOver.js'
import { readWorktreeTarget } from '../../platform/git/worktree/baseline.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { faultPoint } from '../../platform/substrate/durablePublish.js'
import { observedMergeVerdict } from '../payloads/observed.js'
import { captureLane } from './capture.js'
import { DEFAULT_VERIFY_LIMIT_MS, laneBranchOf, type FoldFacts, type FoldPorts, type FoldRequest, type FoldStep, type FoldVerdict, type QueueRow } from './contracts.js'
import { branchHead, changesBetween, dropRef, mergeBaseOf, placeAt, placeOnBranch, putBack, worktreeFacts, type WorktreeFacts } from './git.js'
import { climb } from './ladder.js'
import { releasePublish, publishCandidate, undoPublish } from './publish.js'
import { openFoldStore, type FoldRecord, type FoldStore, type StoredLane } from './store.js'
import { verifyTree } from './verify.js'

const WAIT_STEP_MS = 40
const WAIT_CEILING_MS = 1000
const ATTEMPTS = 2
const RECOVERY_TRIES = 3

type Run = { store: FoldStore; lane: StoredLane; record: FoldRecord; ports: FoldPorts; waitedMs: number; at: FoldStep }
type Outcome = Pick<FoldFacts, 'status'> & Partial<Omit<FoldFacts, 'status' | 'laneId' | 'target' | 'waitedMs'>>

function verdictOf(run: Pick<Run, 'lane' | 'record' | 'waitedMs'>, outcome: Outcome): FoldVerdict {
  const { record } = run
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
  })
}

function step(run: Run, name: FoldStep, patch: Partial<FoldRecord> = {}): void {
  Object.assign(run.record, patch)
  run.at = name
  run.store.journal(run.lane.seq, name, run.record)
  faultPoint(name, `${run.record.repository}#${run.record.laneId}`)
}

async function restoreLane(record: FoldRecord): Promise<void> {
  const { lane } = record
  if (lane === undefined) return
  const facts = await worktreeFacts(record.request.worktreePath)
  if (facts !== null) {
    await putBack(facts, lane.whole, lane.branch !== null ? { branch: lane.branch } : { commit: lane.head })
    const back = `${lane.keptIndex}.back`
    const kept = await copyFile(lane.keptIndex, back).then(() => true, error => {
      if (getErrnoCode(error) !== 'ENOENT') throw error
      return false
    })
    if (kept) await rename(back, facts.indexPath)
    await rm(lane.keptIndex, { force: true })
  }
  delete record.lane
}

async function stageLane(run: Run, facts: WorktreeFacts, whole: string, candidate: string): Promise<void> {
  if (run.record.lane === undefined) {
    const keptIndex = `${facts.indexPath}.mercury-fold-kept`
    await copyFile(facts.indexPath, keptIndex)
    step(run, 'fold-stage', { candidate, lane: { gitDir: facts.gitDir, head: facts.head, branch: facts.branch, whole, keptIndex } })
  } else {
    step(run, 'fold-stage', { candidate })
  }
  await placeAt(facts, candidate)
}

async function finishLanded(run: Run, commitSha: string, words?: string): Promise<FoldVerdict> {
  const { record } = run
  const verdict = verdictOf(run, { status: 'landed', commitSha, ...(words !== undefined ? { next: words } : {}) })
  step(run, 'fold-cleanup', { pending: verdict })
  if (record.laneTip !== undefined) await dropRef(record.repository, `refs/heads/${laneBranchOf(record.laneId)}`, record.laneTip)
  await run.ports.leases?.settle(record.repository)
  if (record.lane !== undefined) {
    const facts = await worktreeFacts(record.request.worktreePath)
    if (facts !== null && record.lane.branch !== null) await placeOnBranch(facts, record.lane.branch, commitSha)
    else if (facts !== null) await placeAt(facts, commitSha)
    await rm(record.lane.keptIndex, { force: true })
    delete record.lane
  }
  return verdict
}

async function finishAside(run: Run, outcome: Outcome): Promise<FoldVerdict> {
  const verdict = verdictOf(run, outcome)
  step(run, 'fold-restore', { pending: verdict })
  await restoreLane(run.record)
  return verdict
}

function nextWords(reason: NonNullable<FoldFacts['reason']>, record: FoldRecord, words = ''): string {
  const lane = laneBranchOf(record.laneId)
  const again = 'then fold again'
  switch (reason) {
    case 'verify_failed':
      return `Fix what the verify command reports in the lane's worktree, ${again}; the lane's commits are on ${lane}.`
    case 'verify_timed_out':
      return `The verify command ran past its limit and was ended; shorten it or raise fold.verifyTimeoutSeconds, ${again}.`
    case 'diagnostics':
      return `Clear the diagnostics the merged tree reports, ${again}; the lane's commits are on ${lane}.`
    case 'conflicts':
    case 'reconcile_failed':
      return `EnterWorktree name ${record.laneId}, resolve with Git op:"conflicts" and op:"resolve", then ExitWorktree action:"merge".`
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

function aside(run: Run, reason: NonNullable<FoldFacts['reason']>, more: { paths?: string[]; words?: string; status?: FoldFacts['status'] } = {}): Outcome {
  return {
    status: more.status ?? 'set_aside',
    reason,
    ...(more.paths !== undefined && more.paths.length > 0 ? { paths: more.paths } : {}),
    next: nextWords(reason, run.record, more.words),
  }
}

async function leaseRefusal(run: Run, base: string | null): Promise<Outcome | null> {
  const { record, ports } = run
  if (ports.leases === undefined || record.laneTip === undefined || base === null) return null
  const paths = (await changesBetween(record.repository, base, record.laneTip)).map(change => change.path)
  const outside = (record.request.leases ?? []).length === 0 ? [] : ports.leases.outside(record.repository, record.request.leases ?? [], paths)
  if (outside.length > 0) return aside(run, 'outside_leases', { paths: outside })
  const held = ports.leases.heldElsewhere(record.repository, paths)
  return held === null ? null : aside(run, 'leased_elsewhere', { paths: held.paths, words: held.words })
}

async function attempt(run: Run, facts: WorktreeFacts, whole: string): Promise<FoldVerdict | 'moved'> {
  const { record, ports } = run
  const target = record.target!
  const targetHead = await branchHead(record.repository, target)
  if (targetHead === null) return finishAside(run, aside(run, 'no_target', { words: `the branch ${target} does not exist` }))
  delete record.publish
  delete record.candidate
  step(run, 'fold-merge', { targetHead, attempt: record.attempt + 1 })
  const rung = await climb({ repository: record.repository, commonDir: record.commonDir, laneId: record.laneId, target, targetHead, laneTip: record.laneTip! }, ports)
  if ('nothing' in rung) {
    Object.assign(record, { baseSha: rung.baseSha })
    return finishLanded(run, targetHead, `${target} already holds everything the lane has; nothing moved.`)
  }
  if ('blocked' in rung) {
    if (rung.baseSha !== null) Object.assign(record, { baseSha: rung.baseSha })
    return finishAside(run, aside(run, 'conflicts', { status: 'merge_blocked', paths: rung.blocked.map(conflict => conflict.path), ...(rung.baseSha === null ? { words: 'no common ancestor' } : {}) }))
  }
  Object.assign(record, { baseSha: rung.baseSha, stage: rung.stage })
  await stageLane(run, facts, whole, rung.commit)
  step(run, 'fold-verify')
  const changed = (await changesBetween(record.repository, targetHead, rung.commit)).map(change => change.path)
  const verification = await verifyTree(facts.root, changed, { command: record.request.verifyCmd, limitMs: record.request.verifyTimeoutMs ?? DEFAULT_VERIFY_LIMIT_MS }, ports)
  Object.assign(record, { verification })
  if (verification.state === 'failed') return finishAside(run, aside(run, verification.command === undefined ? 'diagnostics' : 'verify_failed'))
  if (verification.state === 'timed_out') return finishAside(run, aside(run, 'verify_timed_out'))
  const published = await publishCandidate({
    repository: record.repository,
    commonDir: record.commonDir,
    laneId: record.laneId,
    target,
    targetHead,
    candidate: rung.commit,
    journal: (name, publish) => step(run, name, publish !== undefined ? { publish } : {}),
  })
  if ('moved' in published) return 'moved'
  if ('refused' in published) return finishAside(run, aside(run, published.refused, { paths: published.paths, words: published.words }))
  return finishLanded(run, rung.commit)
}

async function runFold(run: Run): Promise<FoldVerdict> {
  const { record } = run
  const facts = await worktreeFacts(record.request.worktreePath)
  if (facts === null) return verdictOf(run, aside(run, 'lane_unreadable', { words: `${record.request.worktreePath} is not a git worktree` }))
  if (record.target === null) return verdictOf(run, aside(run, 'no_target', { words: 'the lane was cut from a checkout with no branch checked out' }))
  step(run, 'fold-capture')
  const captured = await captureLane(facts, record.laneId)
  if ('reason' in captured) return verdictOf(run, aside(run, captured.reason, { paths: captured.paths, words: captured.words, ...(captured.reason === 'conflicts' ? { status: 'merge_blocked' as const } : {}) }))
  Object.assign(record, { laneTip: captured.laneTip })
  const targetHead = await branchHead(record.repository, record.target)
  const refusal = await leaseRefusal(run, targetHead === null ? null : await mergeBaseOf(record.repository, targetHead, captured.laneTip))
  if (refusal !== null) return verdictOf(run, refusal)
  for (; record.attempt < ATTEMPTS; ) {
    const verdict = await attempt(run, facts, captured.whole)
    if (verdict !== 'moved') return verdict
  }
  return finishAside(run, aside(run, 'target_moved'))
}

async function settleInterrupted(run: Run, why: string): Promise<FoldVerdict> {
  const { record } = run
  step(run, 'fold-recover', { recoveries: (record.recoveries ?? 0) + 1 })
  const landed = record.candidate !== undefined && record.target !== null && (await branchHead(record.repository, record.target)) === record.candidate
  if (record.publish !== undefined && record.candidate !== undefined && record.targetHead !== undefined) {
    if (!landed) await undoPublish(record.repository, record.publish, record.targetHead, record.candidate)
    await releasePublish(record.publish)
  }
  if (landed) return finishLanded(run, record.candidate!)
  if (record.pending?.status === 'landed' && record.pending.commitSha !== undefined) return finishLanded(run, record.pending.commitSha)
  if (record.laneTip === undefined) {
    const facts = await worktreeFacts(record.request.worktreePath)
    const captured = facts === null ? null : await captureLane(facts, record.laneId)
    if (captured !== null && 'laneTip' in captured) Object.assign(record, { laneTip: captured.laneTip })
  }
  await restoreLane(record)
  return record.pending ?? verdictOf(run, aside(run, 'interrupted', { words: why }))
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

async function givenUp(run: Run, failure: string): Promise<FoldVerdict> {
  const { record } = run
  if (record.pending !== undefined) return record.pending
  const landed = record.candidate !== undefined && record.target !== null && (await branchHead(record.repository, record.target)) === record.candidate
  if (landed) return verdictOf(run, { status: 'landed', commitSha: record.candidate!, next: `It landed, and what follows a landing did not finish (${failure}).` })
  return verdictOf(run, aside(run, 'interrupted', { words: `The fold stopped and could not be put back (${failure}).` }))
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

async function takeTurn(store: FoldStore, mine: StoredLane, ports: FoldPorts): Promise<number> {
  const started = Date.now()
  for (let naps = 0; ; naps++) {
    const waiting = store.unsettled()
    const head = waiting[0]
    if (head === undefined) throw new Error(`lane ${mine.laneId} left the fold queue before its turn`)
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
    return await settled(run, async () => {
      faultPoint('fold-enqueue', `${record.repository}#${record.laneId}`)
      run.waitedMs = await takeTurn(store, run.lane, ports)
      return runFold(run)
    })
  } finally {
    store.close()
  }
}

export async function foldRecover(from: string): Promise<FoldVerdict[]> {
  const facts = await worktreeFacts(from)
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
  const facts = await worktreeFacts(from)
  if (facts === null) return []
  const store = await openFoldStore(facts.commonDir)
  try {
    return store.rows().map(({ record: _record, ownerStart: _ownerStart, ...row }) => row)
  } finally {
    store.close()
  }
}
