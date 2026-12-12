import type { Forwarder } from './seam.ts'
import { standingOfPeer, type GateNeeds, type PeerStanding } from '../control/controlGate.js'
import type { PeerProcess } from '../../platform/processes/operatorCaller.js'
import { holdersOfOtherEnd, type OtherEndReader, SYSTEM_READER } from './otherEnd.ts'

export type Admitted = { readonly forwarder?: Forwarder; readonly holders: readonly PeerProcess[]; readonly unnamed: string | null }
export type Judged = { readonly admit: true; readonly admitted: Admitted } | { readonly admit: false; readonly words: string }
export type Judge = (doorPort: number, remotePort: number) => Promise<Judged>

const NOT_TAKEN = 'The phone’s door acts for the operator, so it did not take this connection'
const REMEDY = 'Open the door’s address in a browser of your own or on your phone'
const NOBODY_OF_YOURS = 'no process of this user holds its other end, so it cannot be told apart from a Mercury session'

function whyNot(standing: Exclude<PeerStanding, { stands: 'outside' }>): string {
  switch (standing.stands) {
    case 'unread':
      return `${standing.why}, so it cannot be told apart from a Mercury session`
    case 'daemon':
      return `it comes from this daemon itself, process ${standing.pid}`
    case 'runner':
      return `it comes from runner ${standing.short} of this daemon`
    case 'service':
      return `it comes from ${standing.name}, a service this daemon started`
    case 'inside':
      return `process ${standing.pid} cannot be the operator — ${standing.why}`
  }
}

const notTaken = (why: string): string => `${NOT_TAKEN}: ${why}. ${REMEDY}.`

export function fenceOf(needs: Pick<GateNeeds, 'runnerOf' | 'serviceOf'>, reader: OtherEndReader = SYSTEM_READER): Judge {
  return async (doorPort, remotePort) => {
    const end = await holdersOfOtherEnd(doorPort, remotePort, reader)
    if ('unread' in end) return { admit: false, words: notTaken(whyNot({ stands: 'unread', why: end.unread })) }
    for (const holder of end.holders) {
      const standing = await standingOfPeer(needs, holder)
      if (standing.stands !== 'outside') return { admit: false, words: notTaken(whyNot(standing)) }
    }
    return { admit: true, admitted: { holders: end.holders, unnamed: end.holders.length === 0 ? notTaken(NOBODY_OF_YOURS) : null } }
  }
}
