import type { FoldPorts, FoldStage } from './contracts.js'
import { changesBetween, commitTree, mergeBaseOf, mergeTrees, treeWith, treeWithResolutions, versionsBetween, type Conflict, type TreeChange, type Unmergeable } from './git.js'

export type Stood = { target: string[]; lane: string[] }
type Candidate = { commit: string; stage: FoldStage; baseSha: string; stood: Stood }
export type Blocked = { blocked: Conflict[]; baseSha: string | null; stood: Stood; contributes: TreeChange[]; unmergeable?: Unmergeable }
type NothingToLand = { nothing: true; baseSha: string }

type Rungs = { repository: string; commonDir: string; laneId: string; name?: string | undefined; target: string; targetHead: string; laneTip: string }

const NAME_CHARS = 60

export function foldSubject(laneId: string, name: string | undefined, target: string): string {
  const named = name === undefined ? '' : name.replace(/\s+/g, ' ').trim().slice(0, NAME_CHARS)
  return `Fold lane ${laneId}${named !== '' && named !== laneId ? ` (${named})` : ''} into ${target}`
}
type Sides = { ours: string; theirs: string; stood: Stood; contributes: TreeChange[] }

async function structurally(rungs: Rungs, conflicts: readonly Conflict[], tree: string | null, merge: FoldPorts['structuralMerge']): Promise<string | null> {
  if (merge === undefined || tree === null || conflicts.length === 0) return null
  const resolutions: Array<{ conflict: Conflict; blob: string }> = []
  for (const conflict of conflicts) {
    const answer = await merge({ path: conflict.path, base: conflict.base, ours: conflict.ours, theirs: conflict.theirs })
    if (answer === null || (answer.outcome !== 'PROVEN' && answer.outcome !== 'VERIFIED')) return null
    resolutions.push({ conflict, blob: answer.blob })
  }
  return treeWithResolutions(rungs.repository, rungs.commonDir, tree, resolutions)
}

const version = (mode: string, blob: string): string => `${mode} ${blob}`

async function olderCopies(repository: string, baseSha: string, targetHead: string, laneTip: string): Promise<{ stood: Stood; differing: TreeChange[] }> {
  const stood: Stood = { target: [], lane: [] }
  const lane = await versionsBetween(repository, baseSha, laneTip)
  const differing = (await changesBetween(repository, targetHead, laneTip)).filter(change => lane.has(change.path))
  if (differing.length === 0) return { stood, differing }
  const target = await versionsBetween(repository, baseSha, targetHead, differing.map(change => change.path))
  for (const change of differing) {
    const targetHad = target.get(change.path)?.has(version(change.newMode, change.newBlob)) === true
    const laneHad = lane.get(change.path)?.has(version(change.oldMode, change.oldBlob)) === true
    if (targetHad && !laneHad) stood.target.push(change.path)
    else if (laneHad && !targetHad) stood.lane.push(change.path)
  }
  return { stood, differing }
}

async function sidesOf(rungs: Rungs, baseSha: string): Promise<Sides> {
  const { stood, differing } = await olderCopies(rungs.repository, baseSha, rungs.targetHead, rungs.laneTip)
  const side = async (onto: string, from: string, paths: readonly string[]): Promise<string | null> => {
    if (paths.length === 0) return onto
    const tree = await treeWith(rungs.repository, rungs.commonDir, onto, from, paths)
    return tree === null ? null : commitTree(rungs.repository, tree, [onto], `Lane ${rungs.laneId}: the newer side of what both hold`)
  }
  const ours = await side(rungs.targetHead, rungs.laneTip, stood.lane)
  const theirs = await side(rungs.laneTip, rungs.targetHead, stood.target)
  if (ours === null) stood.lane = []
  if (theirs === null) stood.target = []
  const left = new Set(stood.target)
  return { ours: ours ?? rungs.targetHead, theirs: theirs ?? rungs.laneTip, stood, contributes: differing.filter(change => !left.has(change.path)) }
}

export async function climb(rungs: Rungs, ports: FoldPorts): Promise<Candidate | Blocked | NothingToLand> {
  const baseSha = await mergeBaseOf(rungs.repository, rungs.targetHead, rungs.laneTip)
  if (baseSha === null) return { blocked: [], baseSha: null, stood: { target: [], lane: [] }, contributes: [] }
  if (baseSha === rungs.laneTip) return { nothing: true, baseSha }
  if (baseSha === rungs.targetHead) return { commit: rungs.laneTip, stage: 'fast_forward', baseSha, stood: { target: [], lane: [] } }
  const { ours, theirs, stood, contributes } = await sidesOf(rungs, baseSha)
  const merged = await mergeTrees(rungs.repository, rungs.commonDir, baseSha, ours, theirs)
  const message = foldSubject(rungs.laneId, rungs.name, rungs.target)
  if ('unmergeable' in merged) return { blocked: [], baseSha, stood, contributes, unmergeable: merged.unmergeable }
  if ('conflicts' in merged) {
    const settled = await structurally(rungs, merged.conflicts, merged.tree, ports.structuralMerge)
    if (settled === null) return { blocked: merged.conflicts, baseSha, stood, contributes }
    return { commit: await commitTree(rungs.repository, settled, [rungs.targetHead, rungs.laneTip], message), stage: 'line_merge', baseSha, stood }
  }
  return { commit: await commitTree(rungs.repository, merged.tree, [rungs.targetHead, rungs.laneTip], message), stage: merged.textual ? 'line_merge' : 'disjoint', baseSha, stood }
}
