import { swarmPayloadNotice } from '../board/seam.js'
import type { ObservedPayload } from '../payloads/contracts.js'
import { noteObservedPayloads } from './observedLedger.js'

const MAIN_AGENT = 'main'

export function announceObservedPayloads(args: { fromAgent: string; toAgent: string; postedBy?: string; text: string; payloads: readonly ObservedPayload[] }): { board: boolean } {
  const parties = [...new Set([args.fromAgent, args.toAgent])]
  for (const agentId of parties) {
    if (agentId !== MAIN_AGENT) noteObservedPayloads(agentId, args.payloads)
  }
  const poster = args.postedBy ?? args.fromAgent
  return { board: swarmPayloadNotice(poster, parties.filter(agentId => agentId !== poster), args.text, args.payloads) }
}
