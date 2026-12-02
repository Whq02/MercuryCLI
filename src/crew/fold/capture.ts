import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { passedOverAs } from '../../platform/errors/passedOver.js'
import { readWorktreeBaseline, readWorktreeSpawnTree } from '../../platform/git/worktree/baseline.js'
import { isMercuryEphemeralLanePath } from '../../platform/git/worktree/delta.js'
import { laneBranchOf } from './contracts.js'
import { branchHead, changesBetween, commitOf, commitTree, commitsBeyond, isAncestor, mergeHeads, moveRef, parentsOf, snapshotWorktree, treeOf, unmergedPaths, worktreeFacts, type WorktreeFacts } from './git.js'

const CAPTURE_MARK = '.mercury-fold-capture-'

export type KeptCapture = { index: string; dropped: string[] }
type Captured = { laneTip: string; whole: string; kept: KeptCapture | null }
type CaptureRefusal = { reason: 'conflicts' | 'lane_unreadable'; paths: string[]; words: string }

export function captureIndexOf(facts: WorktreeFacts, seq: number): string {
  return `${facts.indexPath}${CAPTURE_MARK}${seq}`
}

export async function dropStaleCaptures(facts: WorktreeFacts, waiting: ReadonlySet<number>): Promise<void> {
  const folder = dirname(facts.indexPath)
  const mark = `${basename(facts.indexPath)}${CAPTURE_MARK}`
  for (const name of await readdir(folder).catch(passedOverAs<string[]>([]))) {
    if (name.startsWith(mark) && !waiting.has(Number(name.slice(mark.length)))) await rm(join(folder, name), { force: true })
  }
}

async function sameCapture(facts: WorktreeFacts, held: string | null, tree: string, parents: readonly string[]): Promise<boolean> {
  if (held === null) return false
  const [heldTree, heldParents] = await Promise.all([treeOf(facts.root, held), parentsOf(facts.root, held)])
  return heldTree === tree && heldParents.length === parents.length && heldParents.every((parent, at) => parent === parents[at])
}

async function keepLaneRef(facts: WorktreeFacts, laneId: string, laneTip: string, held: string | null): Promise<void> {
  const ref = `refs/heads/${laneBranchOf(laneId)}`
  if (held === laneTip) return
  if (held !== null && !(await isAncestor(facts.root, held, laneTip))) {
    const covered = await Promise.all((await parentsOf(facts.root, held)).map(parent => isAncestor(facts.root, parent, laneTip)))
    if (covered.length === 0 || covered.includes(false)) await moveRef(facts.root, `${ref}.${held.slice(0, 12)}`, held, null, `mercury fold: lane ${laneId} keeps an earlier capture`)
  }
  if (!(await moveRef(facts.root, ref, laneTip, held, `mercury fold: capture lane ${laneId}`))) {
    throw new Error(`the lane branch ${laneBranchOf(laneId)} moved while lane ${laneId} was being captured`)
  }
}

export async function laneSnapshot(facts: WorktreeFacts, keepIndexAt?: string): ReturnType<typeof snapshotWorktree> {
  const baseline = await readWorktreeBaseline(facts.root)
  const baseTree = baseline === null || (await commitOf(facts.root, baseline)) === null ? null : await treeOf(facts.root, baseline)
  return snapshotWorktree(facts, { spawnTree: await readWorktreeSpawnTree(facts.root), baseTree, leaveOut: isMercuryEphemeralLanePath, ...(keepIndexAt !== undefined ? { keepIndexAt } : {}) })
}

export async function captureLane(facts: WorktreeFacts, laneId: string, keepIndexAt?: string): Promise<Captured | CaptureRefusal> {
  const unmerged = await unmergedPaths(facts.root)
  if (unmerged.length > 0) {
    return { reason: 'conflicts', paths: unmerged, words: `${unmerged.length} file${unmerged.length === 1 ? ' in the lane\'s worktree still holds' : 's in the lane\'s worktree still hold'} an unresolved conflict` }
  }
  const snapshot = await laneSnapshot(facts, keepIndexAt)
  if (snapshot.nested.length > 0) {
    if (keepIndexAt !== undefined) await rm(keepIndexAt, { force: true })
    return { reason: 'lane_unreadable', paths: snapshot.nested, words: `The lane holds ${snapshot.nested.length === 1 ? 'a git repository of its own' : 'git repositories of their own'} at ${snapshot.nested.join(', ')}, which a commit cannot carry` }
  }
  const merging = await mergeHeads(facts)
  const parents = [facts.head, ...merging]
  const held = await branchHead(facts.root, laneBranchOf(laneId))
  const clean = merging.length === 0 && snapshot.tree === (await treeOf(facts.root, facts.head))
  const laneTip = clean
    ? facts.head
    : (await sameCapture(facts, held, snapshot.tree, parents))
      ? held!
      : await commitTree(facts.root, snapshot.tree, parents, `Capture lane ${laneId}`)
  await keepLaneRef(facts, laneId, laneTip, held)
  return { laneTip, whole: snapshot.whole, kept: keepIndexAt === undefined ? null : { index: keepIndexAt, dropped: snapshot.dropped } }
}

export async function leftBeyond(worktreePath: string, landed: string, laneTip: string | undefined): Promise<{ files: string[]; commits: number } | null> {
  const facts = await worktreeFacts(worktreePath)
  if (facts === null) return null
  const folded = facts.head === landed || laneTip === undefined ? landed : laneTip
  const now = await laneSnapshot(facts)
  const files = (await changesBetween(facts.root, folded, now.tree)).map(change => change.path)
  return { files, commits: await commitsBeyond(facts.root, landed, facts.head) }
}
