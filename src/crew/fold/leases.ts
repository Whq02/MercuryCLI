import { leaseRefusalFor, pathsOutsideLeases, projectLeaseHolder, releaseProjectLeases, settleLaneLeases, type LeaseHolder } from '../leases/door.js'
import type { LeaseDoor } from './contracts.js'

function heldBy(own?: LeaseHolder): LeaseDoor['heldElsewhere'] {
  return (root, paths, holder) => {
    const refusals = paths.map(path => ({ path, refusal: leaseRefusalFor(root, [path], holder ?? own) })).filter(row => row.refusal !== null)
    const first = refusals[0]?.refusal
    if (first === undefined || first === null) return null
    const holders = [...new Set(refusals.map(row => row.refusal!.holder).filter(named => named !== undefined).map(named => named.seat ?? named.agentId))]
    return { unowned: refusals.every(row => row.refusal!.kind === 'unowned'), paths: refusals.map(row => row.path), words: first.message, holders }
  }
}

export function laneLeaseDoor(agentId: string): LeaseDoor {
  const holder = projectLeaseHolder(agentId)
  return {
    holder,
    outside: pathsOutsideLeases,
    heldElsewhere: heldBy(holder),
    handOver: async (root, paths) => {
      await releaseProjectLeases(root, holder, paths)
    },
    settle: root => settleLaneLeases(root, agentId),
  }
}

export function sessionLeaseDoor(agentId?: string): LeaseDoor {
  return { holder: projectLeaseHolder(agentId), outside: pathsOutsideLeases, heldElsewhere: heldBy(), handOver: () => Promise.resolve(), settle: () => Promise.resolve() }
}
