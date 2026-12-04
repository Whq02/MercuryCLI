import type { FoldPorts, FoldStage } from './contracts.js'
import { changesBetween, type TreeChange } from './git.js'
import { climb, type Stood } from './ladder.js'
import type { FoldRecord, FoldStore, StoredLane } from './store.js'

const DEFAULT_BATCH_SIZE = 5

export type Link = { seq: number; laneId: string; laneTip: string; commit: string; stage: FoldStage; baseSha: string; stood?: Stood }

const sameCheck = (one: FoldRecord, other: FoldRecord): boolean =>
  one.target === other.target &&
  (one.request.verifyCmd ?? '') === (other.request.verifyCmd ?? '') &&
  (one.request.verifyTimeoutMs ?? 0) === (other.request.verifyTimeoutMs ?? 0)

export async function waitingBehind(store: FoldStore, leader: StoredLane, record: FoldRecord): Promise<StoredLane[]> {
  const checked = record.request.verifyCmd !== undefined && record.request.verifyCmd.trim() !== ''
  const room = checked ? Math.max(1, record.request.batchSize ?? DEFAULT_BATCH_SIZE) - 1 : 0
  const behind: StoredLane[] = []
  for (const lane of store.unsettled()) {
    if (behind.length >= room) break
    if (lane.seq <= leader.seq || lane.record.prepared !== true || lane.record.laneTip === undefined || lane.record.stoppable === true || !sameCheck(record, lane.record)) continue
    if (await store.ownerLives(lane)) behind.push(lane)
  }
  return behind
}

export async function chainBehind(record: FoldRecord, first: Link, behind: readonly StoredLane[], ports: FoldPorts, admits: (lane: StoredLane, landing: readonly TreeChange[]) => boolean): Promise<Link[]> {
  const links = [first]
  for (const lane of behind) {
    const tip = links.at(-1)!.commit
    const rung = await climb({ repository: record.repository, commonDir: record.commonDir, laneId: lane.laneId, name: lane.record.request.name, target: record.target!, targetHead: tip, laneTip: lane.record.laneTip! }, { ...(ports.structuralMerge !== undefined ? { structuralMerge: ports.structuralMerge } : {}) })
    if (!('commit' in rung) || !admits(lane, lane.record.leased === true ? await changesBetween(record.repository, tip, rung.commit) : [])) continue
    const held = rung.stood.target.length + rung.stood.lane.length > 0
    links.push({ seq: lane.seq, laneId: lane.laneId, laneTip: lane.record.laneTip!, commit: rung.commit, stage: rung.stage, baseSha: rung.baseSha, ...(held ? { stood: rung.stood } : {}) })
  }
  return links
}
