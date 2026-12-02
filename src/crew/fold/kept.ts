import { isMercuryEphemeralLanePath } from '../../platform/git/worktree/delta.js'
import { laneSnapshot } from './capture.js'
import { blobsAt, changesBetween, commitOf, commitTree, forgetMerge, keepRef, removeEntry, standingUnder, type WorktreeFacts } from './git.js'
import type { FoldRecord } from './store.js'

export async function keepStrays(record: FoldRecord, facts: WorktreeFacts): Promise<void> {
  const { placed } = record
  if (placed === undefined) return
  const standing = await standingUnder(facts.root, facts.indexPath)
  const moved = standing.head !== null && standing.head !== placed
  if (!moved && ![...standing.touched, ...standing.staged].some(path => !isMercuryEphemeralLanePath(path))) return
  const now = await laneSnapshot(facts)
  const written = (await changesBetween(record.repository, placed, now.tree)).filter(change => change.status !== 'D')
  const whole = record.lane?.whole ?? record.handover?.whole
  const held = whole === undefined ? new Map<string, string>() : await blobsAt(record.repository, whole, written.map(change => change.path))
  const strays = written.filter(change => held.get(change.path) !== change.newBlob)
  if (strays.length === 0 && !moved) return
  const ref = `refs/mercury-fold/verify/${record.laneId}`
  const earlier = await commitOf(record.repository, ref)
  const parents = [placed, ...(moved ? [standing.head!] : []), ...(earlier === null ? [] : [earlier])]
  const kept = await commitTree(record.repository, now.tree, parents, `Kept from lane ${record.laneId}: what changed in its worktree while it was verified`)
  await keepRef(record.repository, ref, kept, `mercury fold: lane ${record.laneId} keeps what changed while it was verified`)
  record.strays = { ref, files: strays.length, ...(moved ? { commit: true } : {}) }
  for (const stray of strays) if (stray.status === 'A' && !held.has(stray.path)) await removeEntry(facts.root, stray.path)
}

export async function putRoundAway(record: FoldRecord, facts: WorktreeFacts): Promise<void> {
  const { handover, laneTip } = record
  if (handover?.before === undefined || laneTip === undefined) return
  const now = await laneSnapshot(facts)
  const changed = await changesBetween(record.repository, handover.before, now.whole)
  if (changed.length > 0) {
    const ref = `refs/mercury-fold/reconcile/${record.laneId}`
    const earlier = await commitOf(record.repository, ref)
    const kept = await commitTree(record.repository, now.whole, [laneTip, ...(earlier === null ? [] : [earlier])], `Kept from lane ${record.laneId}: what its reconciler wrote in a round that did not land`)
    await keepRef(record.repository, ref, kept, `mercury fold: lane ${record.laneId} keeps a reconciler round that did not land`)
    record.tried = ref
    for (const change of changed) if (change.status === 'A') await removeEntry(facts.root, change.path)
  }
  await forgetMerge(facts)
  delete handover.before
}
