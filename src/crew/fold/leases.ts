import { logForDebugging } from '../../platform/logs/debugLog.js'
import { leaseRefusalFor, listProjectLeases, pathsOutsideLeases, projectLeaseHolder, releaseProjectLeases, settleLaneLeases, takeProjectLeases, type LeaseHolder } from '../leases/door.js'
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

function handOverBy(holder: LeaseHolder): LeaseDoor['handOver'] {
  return async (root, paths) => {
    const held = await listProjectLeases(root, { sessionId: holder.sessionId, agentId: holder.agentId })
    const covering = held.map(lease => lease.path).filter(leased => paths.some(path => pathsOutsideLeases(root, [leased], [path]).length === 0))
    if (covering.length === 0) return () => Promise.resolve()
    await releaseProjectLeases(root, holder, covering)
    return async () => {
      const back = await takeProjectLeases(root, covering, holder)
      if (!back.ok) logForDebugging(`fold: ${holder.agentId} could not take back the leases it handed to a reconciler (${covering.join(', ')})`, { level: 'warn' })
    }
  }
}

export function laneLeaseDoor(agentId: string): LeaseDoor {
  const holder = projectLeaseHolder(agentId)
  return { holder, outside: pathsOutsideLeases, heldElsewhere: heldBy(holder), handOver: handOverBy(holder), settle: root => settleLaneLeases(root, agentId) }
}

export function sessionLeaseDoor(agentId?: string): LeaseDoor {
  const holder = projectLeaseHolder(agentId)
  return { holder, outside: pathsOutsideLeases, heldElsewhere: heldBy(), handOver: handOverBy(holder), settle: () => Promise.resolve() }
}
