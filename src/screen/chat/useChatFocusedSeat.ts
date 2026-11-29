import { useRef, useSyncExternalStore } from 'react';
import { getFocusedSessionConnector, subscribeFocusedSessionConnector, subscribeThroughFocused } from '../../engine/connector/focusedConnector.js';
import { hasSeatLive, IDLE_LIVE, type SessionLiveV1 } from '../../engine/connector/seatLive.js';

const subscribeFocusedSeatLive = subscribeThroughFocused((connector, listener) =>
  hasSeatLive(connector) ? connector.subscribeLive(listener) : () => {},
);
export const getFocusedSeatLive = (): SessionLiveV1 => {
  const connector = getFocusedSessionConnector();
  return hasSeatLive(connector) ? connector.live() : IDLE_LIVE;
};
const subscribeFocusedModel = subscribeThroughFocused((connector, listener) => connector.subscribeModel(listener));
const getFocusedEffectiveModel = (): string => getFocusedSessionConnector().modelFacts().effective;
const subscribeFocusedTail = subscribeThroughFocused((connector, listener) =>
  hasSeatLive(connector) ? connector.tail().subscribe(listener) : () => {},
);
const getFocusedTailActive = (): boolean => {
  const connector = getFocusedSessionConnector();
  return hasSeatLive(connector) ? connector.tail().getSnapshot() !== null : false;
};
const getFocusedSendingSince = (): number | null => {
  const connector = getFocusedSessionConnector();
  return hasSeatLive(connector) ? (connector.sendingSinceMs?.() ?? null) : null;
};
const getFocusedInterrupting = (): boolean => {
  const connector = getFocusedSessionConnector();
  return hasSeatLive(connector) ? connector.status().interrupting : false;
};
const getFocusedStuck = (): boolean => {
  const connector = getFocusedSessionConnector();
  return hasSeatLive(connector) ? connector.status().stuck : false;
};

export function useChatFocusedSeat() {
  const focusedConnector = useSyncExternalStore(subscribeFocusedSessionConnector, getFocusedSessionConnector, getFocusedSessionConnector);
  const seatLive = useSyncExternalStore(subscribeFocusedSeatLive, getFocusedSeatLive, getFocusedSeatLive);
  const focusedEffectiveModel = useSyncExternalStore(subscribeFocusedModel, getFocusedEffectiveModel, getFocusedEffectiveModel);
  const textActive = useSyncExternalStore(subscribeFocusedTail, getFocusedTailActive, getFocusedTailActive);
  const isStopping = useSyncExternalStore(subscribeFocusedSeatLive, getFocusedInterrupting, getFocusedInterrupting);
  useSyncExternalStore(subscribeFocusedSeatLive, getFocusedStuck, getFocusedStuck);
  const interruptingKey = isStopping ? '1' : '0';
  const sendingSinceMs = useSyncExternalStore(subscribeFocusedSeatLive, getFocusedSendingSince, getFocusedSendingSince);
  const focusedTail = hasSeatLive(focusedConnector) ? focusedConnector.tail() : null;
  const isLoading = seatLive.inFlight;
  const isLoadingRef = useRef(isLoading);
  isLoadingRef.current = isLoading;
  return { focusedConnector, seatLive, focusedEffectiveModel, textActive, interruptingKey, isStopping, sendingSinceMs, focusedTail, isLoading, isLoadingRef };
}
