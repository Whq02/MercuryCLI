import { getSessionId } from '../../boot/process-state/processState.js'
import { getProcessStartToken, getProcessStartTokenCachedOrRefresh } from '../../daemon/control/ownerWatch.js'
import { getOwnerContext, withOwnerContext, type LeaseHolder, type LeaseScope } from '../../engine/run-owner/ownerContext.js'
import { procStartToken } from '../../platform/processes/processLiveness.js'
import { holderAlive } from '../../platform/substrate/pidLock.js'

export const MAIN_AGENT = 'main'

export function projectLeaseHolder(agentId?: string): LeaseHolder {
  return { sessionId: getSessionId(), agentId: agentId ?? MAIN_AGENT, pid: process.pid, procStart: procStartToken(process.pid) }
}

export function actingLeaseHolder(): LeaseHolder {
  return getOwnerContext()?.leaseHolder ?? projectLeaseHolder()
}

export function actingLeaseScope(): LeaseScope | undefined {
  return getOwnerContext()?.leaseScope
}

export function asActingLeaseHolder<T>(agentId: string | undefined, work: () => T, acting: { seat?: string; requireOwned?: boolean; scratchpad?: () => string }): T {
  const holder = projectLeaseHolder(agentId)
  if (acting.seat) holder.seat = acting.seat
  return withOwnerContext({ leaseHolder: holder, leaseScope: { requireOwned: acting.requireOwned === true, scratchpad: acting.scratchpad, shellShown: new Map() } }, work)
}

export function validateHolder(holder: LeaseHolder): void {
  if (!holder.sessionId || !holder.agentId || !Number.isInteger(holder.pid) || holder.pid <= 1) throw new Error('a lease needs a trusted session, agent and process holder')
}

export function sameHolder(a: LeaseHolder, b: LeaseHolder): boolean {
  return a.sessionId === b.sessionId && a.agentId === b.agentId && a.pid === b.pid && (!a.procStart || !b.procStart || a.procStart === b.procStart)
}

export function holderKey(root: string, holder: LeaseHolder): string {
  return JSON.stringify([root, holder.sessionId, holder.agentId])
}

export function crewmateKey(holder: LeaseHolder): string {
  return JSON.stringify([holder.sessionId, holder.agentId, holder.pid])
}

export function holderName(holder: LeaseHolder): string {
  return holder.seat && holder.seat !== holder.agentId ? `${holder.seat} (agent ${holder.agentId})` : holder.agentId
}

export function otherProcessHolderAlive(holder: LeaseHolder): boolean {
  const record = { owner: holder.sessionId, pid: holder.pid, procStart: holder.procStart, acquiredAt: 0 }
  if (!holder.procStart) return holderAlive(record, 'assume-alive')
  const read = procStartToken(holder.pid)
  if (read !== undefined) return holderAlive(record, 'assume-alive', read)
  const remembered = getProcessStartTokenCachedOrRefresh(holder.pid, undefined, holder.procStart)
  if (remembered !== null && !holderAlive(record, 'assume-alive', remembered)) return false
  return holderAlive(record, 'assume-alive', getProcessStartToken(holder.pid, holder.procStart))
}
