import { swarmPayloadNotice } from '../board/seam.js'
import type { ObservedPayload } from '../payloads/contracts.js'
import { noteObservedPayloads } from './observedLedger.js'

const MAIN_AGENT = 'main'

export function announceObservedPayloads(args: { fromAgent: string; toAgent: string; text: string; payloads: readonly ObservedPayload[] }): { board: boolean } {
  for (const agentId of new Set([args.fromAgent, args.toAgent])) {
    if (agentId !== MAIN_AGENT) noteObservedPayloads(agentId, args.payloads)
  }
  return { board: swarmPayloadNotice(args.fromAgent, args.toAgent, args.text, args.payloads) }
}
