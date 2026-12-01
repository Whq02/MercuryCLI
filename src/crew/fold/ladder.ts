import type { FoldPorts, FoldStage } from './contracts.js'
import { commitTree, mergeBaseOf, mergeTrees, treeWithResolutions, type Conflict } from './git.js'

export type Candidate = { commit: string; stage: FoldStage; baseSha: string }
export type Blocked = { blocked: Conflict[]; baseSha: string | null }
export type NothingToLand = { nothing: true; baseSha: string }

type Rungs = { repository: string; commonDir: string; laneId: string; target: string; targetHead: string; laneTip: string }

async function structurally(rungs: Rungs, conflicts: readonly Conflict[], tree: string | null, merge: FoldPorts['structuralMerge']): Promise<string | null> {
  if (merge === undefined || tree === null || conflicts.length === 0) return null
  const resolutions: Array<{ conflict: Conflict; blob: string }> = []
  for (const conflict of conflicts) {
    const answer = await merge({ path: conflict.path, base: conflict.base, ours: conflict.ours, theirs: conflict.theirs })
    if (answer === null) return null
    resolutions.push({ conflict, blob: answer.blob })
  }
  return treeWithResolutions(rungs.repository, rungs.commonDir, tree, resolutions)
}

export async function climb(rungs: Rungs, ports: FoldPorts): Promise<Candidate | Blocked | NothingToLand> {
  const baseSha = await mergeBaseOf(rungs.repository, rungs.targetHead, rungs.laneTip)
  if (baseSha === null) return { blocked: [], baseSha: null }
  if (baseSha === rungs.laneTip) return { nothing: true, baseSha }
  if (baseSha === rungs.targetHead) return { commit: rungs.laneTip, stage: 'fast_forward', baseSha }
  const merged = await mergeTrees(rungs.repository, rungs.commonDir, baseSha, rungs.targetHead, rungs.laneTip)
  const message = `Fold lane ${rungs.laneId} into ${rungs.target}`
  if ('conflicts' in merged) {
    const settled = await structurally(rungs, merged.conflicts, merged.tree, ports.structuralMerge)
    if (settled === null) return { blocked: merged.conflicts, baseSha }
    return { commit: await commitTree(rungs.repository, settled, [rungs.targetHead, rungs.laneTip], message), stage: 'line_merge', baseSha }
  }
  return { commit: await commitTree(rungs.repository, merged.tree, [rungs.targetHead, rungs.laneTip], message), stage: merged.textual ? 'line_merge' : 'disjoint', baseSha }
}
