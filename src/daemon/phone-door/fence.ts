import { standingOfPeer, type GateNeeds, type PeerStanding } from '../control/controlGate.js'
import type { PeerProcess } from '../../platform/processes/operatorCaller.js'
import { holdersOfOtherEnd, type OtherEndReader, SYSTEM_READER } from './otherEnd.ts'
import type { Via } from './seam.ts'

export type Admitted = { readonly via: Via; readonly holders: readonly PeerProcess[] }
export type Judged = { readonly admit: true; readonly admitted: Admitted } | { readonly admit: false; readonly words: string }
export type Judge = (doorPort: number, remotePort: number) => Promise<Judged>

const NOT_TAKEN = 'The phone’s door acts for the operator, so it did not take this connection'
const REMEDY = 'Open the door’s address in a browser of your own or on your phone'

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

const refused = (why: string): Judged => ({ admit: false, words: `${NOT_TAKEN}: ${why}. ${REMEDY}.` })

export function fenceOf(needs: Pick<GateNeeds, 'runnerOf' | 'serviceOf'>, reader: OtherEndReader = SYSTEM_READER): Judge {
  return async (doorPort, remotePort) => {
    const end = await holdersOfOtherEnd(doorPort, remotePort, reader)
    if ('unread' in end) return refused(whyNot({ stands: 'unread', why: end.unread }))
    for (const holder of end.holders) {
      const standing = await standingOfPeer(needs, holder)
      if (standing.stands !== 'outside') return refused(whyNot(standing))
    }
    return { admit: true, admitted: { via: 'local', holders: end.holders } }
  }
}
