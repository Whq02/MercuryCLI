import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLoad, usePublish } from '../effects/effects.js';
import type { CompactWorkControls } from '../tasks/CompactWorkSummary.js';
import { settleAbsentChat } from '../routes/surfaceRoute.js';
import { rekeyCommandQueueToSession } from '../../engine/command-queue/commandQueue.js';
import * as pendingInput from '../composer/input-core/pending-input.js';
import {
  enteringWarmth,
  entryLoadingLineOf,
  evictSessionWarmth,
  paintedTranscriptOf,
  sessionWarmthVersion,
  settleEntryWarmth,
  subscribeSessionWarmth,
} from '../concourse-model/sessionWarmth.js';
import { hasFocusedSession, subscribeFocusedSessionConnector } from '../../engine/connector/focusedConnector.js';
import type { EngineConnectorV1 } from '../../engine/connector/types.js';
import type { AppState } from '../app-state/AppStateStore.js';
import type { SetToolJSXFn } from '../../tools/kit/tool.js';
import type { Message } from '../../engine/message-shapes/message.js';
import { isFullscreenEnvEnabled } from '../fullscreen-layout/fullscreen.js';
export function useChatConversation(focusedConnector: EngineConnectorV1) {
  const [conversationId, setConversationId] = useState<string>(() => focusedConnector.sessionId());
  return { conversationId, setConversationId };
}

export function useChatSession({
  focusedConnector,
  messages,
  compactWork,
  unseen,
  repinToBottom,
  setConversationId,
  setToolJSX,
  localJsx,
  landing,
  armedMessage,
  chatSurfaceCovered,
  inVirtualTranscript,
  transcriptMessages,
}: {
  focusedConnector: EngineConnectorV1;
  messages: Message[];
  compactWork: CompactWorkControls;
  unseen: { onRepin: () => void };
  repinToBottom: () => void;
  setConversationId: (id: string) => void;
  setToolJSX: SetToolJSXFn;
  localJsx: boolean;
  landing: boolean;
  armedMessage: AppState['initialMessage'];
  chatSurfaceCovered: boolean;
  inVirtualTranscript: boolean;
  transcriptMessages: Message[];
}) {
  const warmthVersion = useSyncExternalStore(subscribeSessionWarmth, sessionWarmthVersion, sessionWarmthVersion);
  const focusedSessionId = focusedConnector.sessionId();
  const paintedMessages = useMemo(
    () => paintedTranscriptOf(messages, enteringWarmth(), focusedSessionId),
    [messages, warmthVersion, focusedSessionId],
  );
  const entryLoadingLine = entryLoadingLineOf(enteringWarmth(), messages.length === 0, focusedSessionId);
  usePublish(() => {
    const warmth = enteringWarmth();
    if (warmth === null) return;
    const focusedId = focusedConnector.sessionId();
    if (messages.length > 0 && focusedId === warmth.sessionId) {
      evictSessionWarmth(warmth.sessionId);
      settleEntryWarmth(warmth.sessionId);
    } else if (hasFocusedSession() && focusedId !== warmth.sessionId && focusedId !== warmth.coveredSessionId) {
      settleEntryWarmth(warmth.sessionId);
    }
  }, [messages, focusedConnector, warmthVersion]);
  const displayedMessages = inVirtualTranscript ? transcriptMessages : paintedMessages;

  const rekeyedSessionRef = useRef(focusedSessionId);
  useLoad(() => {
    compactWork.set('composer');
    unseen.onRepin();
    repinToBottom();
    setConversationId(focusedSessionId);
    const landing = rekeyedSessionRef.current === '' && focusedSessionId !== '';
    if (!landing) setToolJSX(null);
    if (rekeyedSessionRef.current !== focusedSessionId) {
      rekeyedSessionRef.current = focusedSessionId;
      void pendingInput.rekeyToSession(focusedSessionId === '' ? null : focusedSessionId, { landing });
      rekeyCommandQueueToSession(focusedSessionId === '' ? null : focusedSessionId, { landing });
    }
  }, [focusedSessionId]);
  const slotHasSession = useSyncExternalStore(subscribeFocusedSessionConnector, hasFocusedSession, hasFocusedSession);
  usePublish(() => {
    if (slotHasSession || landing || chatSurfaceCovered || localJsx || armedMessage !== null) return;
    if (!isFullscreenEnvEnabled()) return;
    settleAbsentChat();
  }, [slotHasSession, landing, chatSurfaceCovered, localJsx, armedMessage]);
  return { warmthVersion, paintedMessages, entryLoadingLine, displayedMessages, slotHasSession };
}
