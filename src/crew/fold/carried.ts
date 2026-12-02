import type { LeaseHolder } from '../leases/door.js'
import { laneBranchOf, type LeaseDoor } from './contracts.js'
import { otherRefs, refsHolding, type TreeChange } from './git.js'

type LeaseFaults = { outside: string[]; held: ReturnType<LeaseDoor['heldElsewhere']> }

export function leaseFaults(door: LeaseDoor, lane: { root: string; leases: readonly string[] }, landing: readonly TreeChange[], holder?: LeaseHolder): LeaseFaults | null {
  if (landing.length === 0) return null
  const paths = landing.map(change => change.path)
  const outside = lane.leases.length === 0 ? [] : door.outside(lane.root, lane.leases, paths)
  const held = door.heldElsewhere(lane.root, paths, holder)
  return outside.length === 0 && held === null ? null : { outside, held }
}

type CarryingLane = { repository: string; laneId: string; target: string; home: string | null }

export async function carriedFrom(lane: CarryingLane, targetHead: string, landing: readonly TreeChange[], failing: readonly string[]): Promise<Map<string, string[]>> {
  const asked = new Set(failing)
  const wanted = new Map(landing.filter(change => asked.has(change.path)).map(change => [change.path, `${change.newMode} ${change.newBlob}`]))
  const laneRef = `refs/heads/${laneBranchOf(lane.laneId)}`
  const own = new Set([`refs/heads/${lane.target}`, laneRef, ...(lane.home !== null ? [`refs/heads/${lane.home}`] : [])])
  const earlier = `${laneRef}.`
  const refs = await otherRefs(lane.repository, ref => own.has(ref) || (ref.startsWith(earlier) && /^[0-9a-f]{12}$/.test(ref.slice(earlier.length))))
  return refsHolding(lane.repository, refs, targetHead, wanted)
}

export const shortRef = (ref: string): string => ref.replace(/^refs\/(heads|remotes)\//, '')
