import { getFocusedSessionConnector, hasFocusedSession } from '../../engine/connector/focusedConnector.js'
import { hasSeatLive } from '../../engine/connector/seatLive.js'
import type { LspFactsV1 } from '../../engine/connector/types.js'
import { getInitializationStatus, getLspServerManager, lastLspStartFailure } from './serverManagerLifecycle.js'

export function processLspFacts(): LspFactsV1 {
  const init = getInitializationStatus()
  const manager = init.status === 'not-started' ? undefined : getLspServerManager()
  const startError = lastLspStartFailure()?.message
  return {
    manager: init.status,
    servers: manager === undefined ? [] : [...manager.getAllServers()].map(([name, server]) => ({
      name,
      state: server.state,
      ...(server.lastError !== undefined ? { error: server.lastError.message } : {}),
      restarts: server.restartCount,
      generation: server.generation,
    })),
    ...(startError !== undefined ? { startError } : {}),
  }
}

export function sessionLspFacts(): LspFactsV1 {
  const focused = hasFocusedSession() ? getFocusedSessionConnector() : null
  const seat = focused !== null && hasSeatLive(focused) ? focused : null
  return seat?.lspFacts?.() ?? processLspFacts()
}

export function isLspToolMounted(): boolean {
  const facts = sessionLspFacts()
  return facts.manager !== 'failed' && facts.servers.length > 0
}
