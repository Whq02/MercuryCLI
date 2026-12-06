
export {
  AUTO_REJECT_MESSAGE,
  CANCEL_MESSAGE,
  DENIAL_WORKAROUND_GUIDANCE,
  DONT_ASK_REJECT_MESSAGE,
  INTERRUPT_MESSAGE,
  INTERRUPT_MESSAGE_FOR_TOOL_USE,
  NO_RESPONSE_REQUESTED,
  REJECT_MESSAGE,
  REJECT_MESSAGE_WITH_REASON_PREFIX,
  CREWMATE_REJECT_MESSAGE,
  CREWMATE_REJECT_MESSAGE_WITH_REASON_PREFIX,
  SYNTHETIC_TOOL_RESULT_PLACEHOLDER,
  isTurnCutText,
  turnCutLine,
  turnCutOf,
  turnCutOfText,
  turnCutResultText,
  turnCutWhy,
  type TurnCut,
  type TurnCutKind,
} from '../message-shapes/rejectionText.js'

export { deriveShortMessageId, deriveUUID } from '../message-shapes/identity.js'

export {
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  createCommandAnswerMessage,
  createHookContextMessage,
  createModelSwitchBreadcrumbs,
  createProgressMessage,
  createSyntheticUserCaveatMessage,
  createToolResultStopMessage,
  createUserInterruptionMessage,
  createUserMessage,
  formatCommandInputTags,
  isSyntheticMessage,
  prepareUserContent,
  SYNTHETIC_MESSAGES,
  SYNTHETIC_MODEL,
} from '../message-shapes/factories.js'

export {
  extractTag,
  extractTextContent,
  getAssistantMessageText,
  getContentText,
  getUserMessageText,
  isEmptyMessageText,
  isNotEmptyMessage,
  stripPromptXMLTags,
  stripPromptXMLTagsKeepEdges,
  textForResubmit,
  wrapCommandText,
  wrapInSystemReminder,
  wrapMessagesInSystemReminder,
} from '../message-shapes/text.js'

export {
  isToolUseRequestMessage,
  isToolUseResultMessage,
  normalizeMessages,
} from '../message-shapes/normalize.js'

export {
  buildMessageLookups,
  buildNestedLookups,
  EMPTY_LOOKUPS,
  EMPTY_STRING_SET,
  getLastAssistantMessage,
  getProgressMessagesFromLookup,
  getSiblingToolUseIDs,
  getSiblingToolUseIDsFromLookup,
  getToolResultIDs,
  getToolUseID,
  getToolUseIDs,
  hasToolCallsInLastAssistantTurn,
  hasUnresolvedHooks,
  hasUnresolvedHooksFromLookup,
} from './lookups.js'

export { reorderMessagesInUI } from '../../screen/messages-list/chatRowOrder.js'

export {
  mergeAssistantMessages,
  mergeUserContentBlocks,
  mergeUserMessages,
  mergeUserMessagesAndToolResults,
} from './merge.js'

export {
  filterOrphanedThinkingOnlyMessages,
  filterUnresolvedToolUses,
  filterWhitespaceOnlyAssistantMessages,
  stripSignatureBlocks,
} from './apiFilters.js'

export {
  isSystemLocalCommandMessage,
  normalizeContentFromAPI,
  normalizeMessagesForAPI,
  reorderAttachmentsForAPI,
  stripCallerFieldFromAssistantMessage,
  stripToolReferenceBlocksFromUserMessage,
} from './apiView.js'

export {
  normalizeAttachmentForAPI,
} from './attachmentText.js'

export {
  countToolCalls,
  createAgentsKilledMessage,
  createApiMetricsMessage,
  createAwaySummaryMessage,
  createBusyRecoveryMessage,
  createModelTransitionMessage,
  createCommandInputMessage,
  createFoldBoundaryMessage,
  createMemorySavedMessage,
  createScheduledTaskFireMessage,
  createSystemAPIErrorMessage,
  createSeatReceiptMessage,
  createCloseUsageMessage,
  createStreamCutMessage,
  createThinkingDeadMessage,
  createThinkingNoteMessage,
  createSystemMessage,
  createTurnDurationMessage,
  findLastFoldBoundaryIndex,
  getMessagesAfterFoldBoundary,
  hasSuccessfulToolCall,
  isFoldBoundaryMessage,
  isThinkingMessage,
  shouldShowUserMessage,
} from '../message-shapes/systemMessages.js'

export {
  handleMessageFromStream,
  isDroppedLateStreamFrame,
  type StreamingThinking,
  type StreamingToolUse,
} from '../../screen/messages-list/streamToScreen.js'

export {
  ensureToolResultPairing,
  healWalkableForWire,
  isUnsignedThinkingBlock,
  orderToolResultsByUse,
  stripUnsignedThinkingBlocks,
} from './wirePairing.js'
