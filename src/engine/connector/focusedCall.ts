import { useSyncExternalStore } from 'react'
import { getFocusedSessionConnector, subscribeThroughFocused } from './focusedConnector.js'
import { hasSeatLive } from './seatLive.js'

const subscribeFocusedLive = subscribeThroughFocused((connector, listener) =>
  hasSeatLive(connector) ? connector.subscribeLive(listener) : () => {},
)

const subscribeFocusedAsks = subscribeThroughFocused((connector, listener) => connector.subscribeAsks(listener))

function focusedCallStartedAt(id: string): number | null {
  const connector = getFocusedSessionConnector()
  return hasSeatLive(connector) ? connector.live().toolStartedAtMs.get(id) ?? null : null
}

function focusedCallAsked(id: string): boolean {
  return getFocusedSessionConnector().asks().some(ask => ask.confirm.toolUseID === id)
}

export function useFocusedCallStartedAt(id: string): number | null {
  const read = (): number | null => focusedCallStartedAt(id)
  return useSyncExternalStore(subscribeFocusedLive, read, read)
}

export function useFocusedCallAsked(id: string): boolean {
  const read = (): boolean => focusedCallAsked(id)
  return useSyncExternalStore(subscribeFocusedAsks, read, read)
}
