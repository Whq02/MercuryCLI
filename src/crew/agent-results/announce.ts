import { swarmPayloadNotice } from '../board/seam.js'
import { crewPayloadGroups, type ObservedPayload } from '../payloads/contracts.js'
import { noteObservedPayloads } from './observedLedger.js'

const MAIN_AGENT = 'main'

export function announceObservedPayloads(args: { fromAgent: string; toAgent: string; postedBy?: string; text: string; payloads: readonly ObservedPayload[] }): { board: boolean } {
  const parties = [...new Set([args.fromAgent, args.toAgent])]
  for (const agentId of parties) {
    if (agentId !== MAIN_AGENT) noteObservedPayloads(agentId, args.payloads)
  }
  const poster = args.postedBy ?? args.fromAgent
  const receivers = parties.filter(agentId => agentId !== poster)
  const groups = crewPayloadGroups(args.payloads)
  let board = groups.length > 0
  for (const [index, group] of groups.entries()) {
    if (!swarmPayloadNotice(poster, receivers, groups.length === 1 ? args.text : `${args.text} (${index + 1} of ${groups.length})`, group)) board = false
  }
  return { board }
}
