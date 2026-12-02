import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { errorMessage, getErrnoCode } from '../../platform/errors/errors.js'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { conflictBlockLines } from '../../platform/git-graph/conflictRegions.js'
import { symbolChanges, symbolsOf } from '../agent-results/symbols.js'
import { laneSnapshot } from './capture.js'
import type { FoldPorts, ReconcileConflict, ReconcileRequest } from './contracts.js'
import { blobText, changesBetween, commitOf, commitTree, forgetMerge, mergeHeads, mergeInto, placeAt, placeOnBranch, settleFrom, unmergedPaths, type Conflict, type WorktreeFacts } from './git.js'
import { tokenFaults } from './tokens.js'

const CONFLICTS_DESCRIBED = 12
const SYMBOLS_NAMED = 8

export type LiveConflict = { path: string; regions: number }
type Reconciled = { commit: string; whole: string } | { failed: string; paths: string[] }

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
  for (const path of await unmergedPaths(facts.root)) live.push({ path, regions: conflictBlockLines((await textAt(facts.root, path)) ?? '').length })
  if (live.length === 0) {
    await forgetMerge(facts)
    if (home.branch !== null) await placeOnBranch(facts, home.branch, laneTip)
    else await placeAt(facts, laneTip)
  }
  return live
}

async function changedBy(path: string, root: string, base: string | null, side: string | null): Promise<string[]> {
  if (side === null) return []
  const [before, after] = await Promise.all([symbolsOf(path, base ?? '', root), symbolsOf(path, side, root)])
  if (before === null || after === null) return []
  return symbolChanges(before, after).slice(0, SYMBOLS_NAMED).map(change => `${change.action} ${change.kind} ${change.name}`)
}

export async function conflictFacts(repository: string, root: string, conflicts: readonly Conflict[], live: readonly LiveConflict[]): Promise<ReconcileConflict[]> {
  const sides = new Map(conflicts.map(conflict => [conflict.path, conflict]))
  const text = (blob: string | null | undefined): Promise<string | null> => (blob === null || blob === undefined ? Promise.resolve(null) : blobText(repository, blob))
  const told: ReconcileConflict[] = []
  for (const { path } of live.slice(0, CONFLICTS_DESCRIBED)) {
    const regions = conflictBlockLines((await textAt(root, path)) ?? '').map(([startLine, endLine]) => ({ startLine, endLine }))
    const conflict = sides.get(path)
    const [base, target, lane] = await Promise.all([text(conflict?.base), text(conflict?.ours), text(conflict?.theirs)])
    const [byLane, byTarget] = await Promise.all([changedBy(path, root, base, lane), changedBy(path, root, base, target)]).catch(passedOverAs<[string[], string[]]>([[], []]))
    told.push({ path, regions, ...(byLane.length > 0 ? { lane: byLane } : {}), ...(byTarget.length > 0 ? { target: byTarget } : {}) })
  }
  return told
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
  before: { tree: string }
  request: ReconcileRequest
  reconcile: NonNullable<FoldPorts['reconcile']>
}

export async function reconcileRound(round: Round): Promise<Reconciled> {
  const { facts, repository } = round
  try {
    await round.reconcile(round.request)
  } catch (error) {
    return { failed: `the reconciler did not finish: ${errorMessage(error)}`, paths: round.live.map(conflict => conflict.path) }
  }
  const marked: string[] = []
  for (const { path } of round.live) if (conflictBlockLines((await textAt(facts.root, path)) ?? '').length > 0) marked.push(path)
  if (marked.length > 0) return { failed: 'the reconciler left conflict markers', paths: marked }
  const after = await laneSnapshot(facts)
  const inside = new Set(round.live.map(conflict => conflict.path))
  const strayed = (await changesBetween(repository, round.before.tree, after.tree)).map(change => change.path).filter(path => !inside.has(path))
  if (strayed.length > 0) return { failed: 'the reconciler changed files outside the conflict', paths: strayed }
  for (const conflict of round.conflicts) {
    if (!inside.has(conflict.path)) continue
    const fault = await tokensHeld(repository, facts.root, conflict)
    if (fault !== null) return { failed: fault, paths: [conflict.path] }
  }
  return { commit: await commitTree(repository, after.tree, [round.targetHead, round.laneTip], round.message), whole: after.whole }
}
