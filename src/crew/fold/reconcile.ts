import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { conflictBlockCount } from '../../platform/git-graph/conflictRegions.js'
import { laneSnapshot } from './capture.js'
import type { FoldPorts, ReconcileRequest } from './contracts.js'
import { blobText, changesBetween, commitOf, commitTree, forgetMerge, mergeHeads, mergeInto, placeAt, placeOnBranch, settleFrom, unmergedPaths, type Conflict, type WorktreeFacts } from './git.js'
import { tokenFaults } from './tokens.js'

export type LiveConflict = { path: string; regions: number }
type Reconciled = { commit: string } | { failed: string; paths: string[] }

async function textAt(root: string, path: string): Promise<string | null> {
  try {
    return await readFile(join(root, path), 'utf8')
  } catch (error) {
    if (getErrnoCode(error) !== 'ENOENT' && getErrnoCode(error) !== 'ENOTDIR' && getErrnoCode(error) !== 'EISDIR') throw error
    return null
  }
}

type StoodPaths = { target: readonly string[]; lane: readonly string[] }

export async function leaveConflictLive(facts: WorktreeFacts, home: { branch: string | null }, laneTip: string, targetHead: string, stood: StoodPaths): Promise<LiveConflict[]> {
  const standing = (await mergeHeads(facts)).includes(targetHead) && (await commitOf(facts.root, 'HEAD')) === laneTip
  if (!standing) {
    await forgetMerge(facts)
    if (home.branch !== null) await placeOnBranch(facts, home.branch, laneTip)
    else await placeAt(facts, laneTip)
    await mergeInto(facts, targetHead)
    if ((await mergeHeads(facts)).includes(targetHead)) {
      await settleFrom(facts, targetHead, stood.target)
      await settleFrom(facts, laneTip, stood.lane)
    }
  }
  const live: LiveConflict[] = []
  for (const path of await unmergedPaths(facts.root)) live.push({ path, regions: conflictBlockCount((await textAt(facts.root, path)) ?? '') })
  if (live.length === 0) {
    await forgetMerge(facts)
    if (home.branch !== null) await placeOnBranch(facts, home.branch, laneTip)
    else await placeAt(facts, laneTip)
  }
  return live
}

async function tokensHeld(repository: string, root: string, conflict: Conflict): Promise<string | null> {
  const merged = await textAt(root, conflict.path)
  const [base, ours, theirs] = await Promise.all([conflict.base, conflict.ours, conflict.theirs].map(blob => (blob === null ? Promise.resolve('') : blobText(repository, blob))))
  if (merged === null || base === null || ours === null || theirs === null) return null
  const faults = tokenFaults({ base: base!, ours: ours!, theirs: theirs!, merged })
  if (faults.dropped.length > 0) return `${conflict.path} lost what both sides kept (${faults.dropped.join(', ')})`
  if (faults.returned.length > 0) return `${conflict.path} brought back what both sides deleted (${faults.returned.join(', ')})`
  return null
}

type Round = {
  repository: string
  facts: WorktreeFacts
  targetHead: string
  laneTip: string
  message: string
  conflicts: readonly Conflict[]
  live: readonly LiveConflict[]
  request: ReconcileRequest
  reconcile: NonNullable<FoldPorts['reconcile']>
}

export async function reconcileRound(round: Round): Promise<Reconciled> {
  const { facts, repository } = round
  const before = await laneSnapshot(facts)
  try {
    await round.reconcile(round.request)
  } catch (error) {
    return { failed: `the reconciler did not finish (${errorMessage(error).slice(0, 160)})`, paths: round.live.map(conflict => conflict.path) }
  }
  const marked: string[] = []
  for (const { path } of round.live) if (conflictBlockCount((await textAt(facts.root, path)) ?? '') > 0) marked.push(path)
  if (marked.length > 0) return { failed: 'the reconciler left conflict markers', paths: marked }
  const after = await laneSnapshot(facts)
  const inside = new Set(round.live.map(conflict => conflict.path))
  const strayed = (await changesBetween(repository, before.tree, after.tree)).map(change => change.path).filter(path => !inside.has(path))
  if (strayed.length > 0) return { failed: 'the reconciler changed files outside the conflict', paths: strayed }
  for (const conflict of round.conflicts) {
    if (!inside.has(conflict.path)) continue
    const fault = await tokensHeld(repository, facts.root, conflict)
    if (fault !== null) return { failed: fault, paths: [conflict.path] }
  }
  return { commit: await commitTree(repository, after.tree, [round.targetHead, round.laneTip], round.message) }
}
