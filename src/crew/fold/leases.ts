import { actingLeaseHolder, leaseRefusalFor, pathsOutsideLeases, projectLeaseHolder, releaseProjectLeases, settleLaneLeases, type LeaseHolder } from '../leases/door.js'
import type { LeaseDoor } from './contracts.js'

function heldBy(holder: LeaseHolder): LeaseDoor['heldElsewhere'] {
  return (root, paths) => {
    const refusals = paths.map(path => ({ path, refusal: leaseRefusalFor(root, [path], holder) })).filter(row => row.refusal !== null)
    const first = refusals[0]?.refusal
    if (first === undefined || first === null) return null
    return { unowned: refusals.every(row => row.refusal!.kind === 'unowned'), paths: refusals.map(row => row.path), words: first.message }
  }
}

export function laneLeaseDoor(agentId: string): LeaseDoor {
  const holder = projectLeaseHolder(agentId)
  return {
    outside: pathsOutsideLeases,
    heldElsewhere: heldBy(holder),
    handOver: async (root, paths) => {
      await releaseProjectLeases(root, holder, paths)
    },
    settle: root => settleLaneLeases(root, agentId),
  }
}

export function sessionLeaseDoor(): LeaseDoor {
  return { outside: pathsOutsideLeases, heldElsewhere: heldBy(actingLeaseHolder()), handOver: () => Promise.resolve(), settle: () => Promise.resolve() }
}
