import React, { useSyncExternalStore } from 'react'
import { Box, Text } from '../themedRenderer.js'
import { stringWidth } from '../renderer/stringWidth.js'
import type { ProgressMessage } from '../../engine/message-shapes/message.js'
import type { ToolUseBlockParam } from '../../engine/message-shapes/wire.js'
import type { SettledToolUseHead, Tool, Tools } from '../../tools/kit/tool.js'
import { filterToolProgressMessages } from '../../tools/kit/tool.js'
import { findToolForRender } from '../../tools/mcp/absentToolShim.js'
import { viewMethodOf, viewUserFacingName } from '../tool-views/registry.js'
import { BASH_TOOL_NAME } from '../../tools/kit/names/bash.js'
import { useAppStateMaybeOutsideOfProvider } from '../app-state/AppState.js'
import { logError } from '../../platform/logs/errorLog.js'
import type { MessageLookups } from '../../engine/messages/lookups.js'
import { isSchemaValidationRefusal } from '../../tools/kit/toolErrors.js'
import { summarizeToolResult } from './toolResultSummary.js'
import { settingsChangeDetector } from '../../platform/settings/changeDetector.js'
import { getSettingsSnapshot, settingsRevision } from '../../platform/settings/snapshot.js'
import { useFluxMountMark } from './useFluxMountMark.js'
import { useTerminalSize } from '../fullscreen-layout/useTerminalSize.js'
import { useTerminalFocus } from '../renderer/bindings/use-terminal-focus.js'
import { useActionAffordance } from '../keys/useShortcutDisplay.js'
import {
  BACKGROUND_HINT_ACTION,
  BACKGROUND_HINT_AFTER_MS,
  BACKGROUND_HINT_WORDS,
  useFocusedShellToolRunning,
} from '../../engine/connector/shellRunning.js'
import { useFocusedCallAsked, useFocusedCallStartedAt } from '../../engine/connector/focusedCall.js'
import { KeyboardShortcutHint } from '../theme/KeyboardShortcutHint.js'
import { useNowTick } from '../widgets/components.js'
import { toolCardCountColor } from '../widgets/toolCardMeta.js'
import { MessageResponse } from '../tool-views/kit/MessageResponse.js'
import { HookProgressMessage } from './HookProgressMessage.js'
import { ToolRowLead, toolRowStateOf } from './ToolRowLead.js'
import { TranscriptNameplate } from './TranscriptNameplate.js'
import { useSelectedMessageBg } from './messageActions.js'

const EDIT_META_TOOLS = new Set(['Edit', 'Write', 'MultiEdit'])
const ELAPSED_VISIBLE_MS = 10_000
const ELAPSED_TICK_MS = 960
const START_STAMP_BOUND = 256
const INLINE_SUMMARY_MAX_CELLS = 32


const toolStartStamps = new Map<string, number>()

function seedStamp(id: string, at: number): void {
  if (!toolStartStamps.has(id) && toolStartStamps.size >= START_STAMP_BOUND) {
    const oldest = toolStartStamps.keys().next().value
    if (oldest !== undefined) toolStartStamps.delete(oldest)
  }
  toolStartStamps.set(id, at)
}

function startStampOf(id: string, startedAtMs: number | null): number {
  if (startedAtMs !== null) {
    if (toolStartStamps.get(id) !== startedAtMs) seedStamp(id, startedAtMs)
  } else if (!toolStartStamps.has(id)) seedStamp(id, Date.now())
  return toolStartStamps.get(id) ?? Date.now()
}

function RunningToolElapsed({
  id,
  running,
}: {
  id: string
  running: boolean
}): React.ReactNode {
  const reducedMotion =
    useAppStateMaybeOutsideOfProvider(
      state => state.settings.view?.reducedMotion,
    ) ?? false
  const focused = useTerminalFocus()
  const startedAtMs = useFocusedCallStartedAt(id)
  const ticking = running && focused && !reducedMotion
  useNowTick(ticking ? ELAPSED_TICK_MS : null)

  if (!running) {
    toolStartStamps.delete(id)
    return null
  }
  const elapsedMs = Math.max(0, Date.now() - startStampOf(id, startedAtMs))
  if (elapsedMs < ELAPSED_VISIBLE_MS) return null
  return <Text dimColor> · {Math.floor(elapsedMs / 1000)}s</Text>
}

export function RunningShellBackgroundHint({ id }: { id: string }): React.ReactNode {
  const reducedMotion =
    useAppStateMaybeOutsideOfProvider(
      state => state.settings.view?.reducedMotion,
    ) ?? false
  const focused = useTerminalFocus()
  const shellHere = useFocusedShellToolRunning(id)
  const startedAtMs = useFocusedCallStartedAt(id)
  useSyncExternalStore(settingsChangeDetector.subscribe, settingsRevision, settingsRevision)
  const affordance = useActionAffordance(BACKGROUND_HINT_ACTION, 'Chat')
  const chord = affordance.kind === 'bound' ? affordance.chord : null
  const offered = shellHere && chord !== null && getSettingsSnapshot().settings.view?.backgroundKey !== false
  useNowTick(offered && focused && !reducedMotion ? ELAPSED_TICK_MS : null)
  if (!offered || chord === null) return null
  if (Date.now() - startStampOf(id, startedAtMs) < BACKGROUND_HINT_AFTER_MS) return null
  return (
    <Box paddingLeft={4}>
      <Text dimColor>
        <KeyboardShortcutHint shortcut={chord} action={BACKGROUND_HINT_WORDS} />
      </Text>
    </Box>
  )
}

function waitingForWords(id: string, inProgressToolUseIDs: ReadonlySet<string>, lookups: MessageLookups, tools: Tools): string | null {
  const names: string[] = []
  for (const other of inProgressToolUseIDs) {
    if (other === id) continue
    const block = lookups.toolUseByToolUseID.get(other)
    if (block === undefined) continue
    const name = viewUserFacingName(findToolForRender(tools, block.name), block.input, block.name)
    names.push(name === '' ? block.name : name)
  }
  if (names.length === 0) return null
  if (names.length === 1) return `waiting for ${names[0]} to finish`
  if (names.length === 2) return `waiting for ${names[0]} and ${names[1]} to finish`
  return `waiting for ${names[0]} and ${names.length - 1} more to finish`
}

function WaitingCallLine({
  id,
  inProgressToolUseIDs,
  lookups,
  tools,
}: {
  id: string
  inProgressToolUseIDs: ReadonlySet<string>
  lookups: MessageLookups
  tools: Tools
}): React.ReactNode {
  const asked = useFocusedCallAsked(id)
  const words = asked ? 'waiting for your answer' : waitingForWords(id, inProgressToolUseIDs, lookups, tools)
  if (words === null) return null
  return (
    <MessageResponse height={1}>
      <Text dimColor>{words}</Text>
    </MessageResponse>
  )
}


function editMetaCounts(
  rawResult: unknown,
): { added: number; removed: number } | null {
  const patch = (rawResult as { structuredPatch?: Array<{ lines?: string[] }> })
    ?.structuredPatch
  if (!Array.isArray(patch)) return null
  let added = 0
  let removed = 0
  for (const hunk of patch) {
    for (const line of hunk.lines ?? []) {
      if (line.startsWith('+')) added += 1
      else if (line.startsWith('-')) removed += 1
    }
  }
  if (added === 0 && removed === 0) return null
  return { added, removed }
}

function checkedOutputOf(tool: Tool, rawResult: unknown): unknown {
  if (rawResult === undefined || !tool.outputSchema) return rawResult
  const parsed = tool.outputSchema.safeParse(rawResult)
  return parsed.success ? parsed.data : undefined
}

function settledHeadOf(tool: Tool, input: unknown, rawResult: unknown): SettledToolUseHead | null {
  const settledToolUseHead = viewMethodOf(tool, 'settledToolUseHead')
  if (typeof settledToolUseHead !== 'function') return null
  const output = checkedOutputOf(tool, rawResult)
  if (output === undefined) return null
  try {
    return settledToolUseHead(input, output)
  } catch (error) {
    logError(error)
    return null
  }
}

function toolResultContentOf(
  resultRow: ReturnType<MessageLookups['toolResultByToolUseID']['get']>,
  toolUseId: string,
): unknown {
  if (!resultRow || resultRow.type !== 'user') return undefined
  if (resultRow.toolUseResult !== undefined) return resultRow.toolUseResult
  const content = resultRow.message.content
  if (!Array.isArray(content)) return undefined
  const block = content.find(
    item => item.type === 'tool_result' && item.tool_use_id === toolUseId,
  )
  return block && block.type === 'tool_result' ? block.content : undefined
}

const HEAD_RESERVATION_CELLS = 38

export function AssistantToolUseMessage({
  param,
  addMargin = false,
  tools,
  verbose = false,
  inProgressToolUseIDs,
  progressMessagesForMessage = [],
  shouldAnimate = false,
  shouldShowDot = false,
  inProgressToolCallCount = 1,
  lookups,
  isTranscriptMode = false,
}: {
  param: ToolUseBlockParam
  addMargin?: boolean
  tools: Tools
  commands?: unknown
  verbose?: boolean
  inProgressToolUseIDs: Set<string>
  progressMessagesForMessage?: ProgressMessage[]
  shouldAnimate?: boolean
  shouldShowDot?: boolean
  inProgressToolCallCount?: number
  lookups: MessageLookups
  isTranscriptMode?: boolean
}): React.ReactNode {
  useFluxMountMark(`tool-row:${param.id}`)
  const { columns, rows } = useTerminalSize()
  const selectedBg = useSelectedMessageBg()

  if (tools.length === 0) {
    logError(new Error('AssistantToolUseMessage rendered with no tools'))
    return null
  }

  const tool = findToolForRender(tools, param.name)
  const resolved = lookups.resolvedToolUseIDs.has(param.id)
  const errored = lookups.erroredToolUseIDs.has(param.id)
  const denied = lookups.deniedToolUseIDs.has(param.id)
  const isInProgress = inProgressToolUseIDs.has(param.id)
  const isQueued = !resolved && !isInProgress
  const isRunning = isInProgress && !resolved
  if (!isRunning) {
    toolStartStamps.delete(param.id)
  }

  const displayName = viewUserFacingName(tool, param.input, param.name)
  if (displayName === '') {
    return null
  }

  const renderProgressBlock = (): React.ReactNode => {
    const hookNode = (
      <HookProgressMessage
        hookEvent="tool.before"
        toolUseID={param.id}
        lookups={lookups}
        progress={progressMessagesForMessage}
        isTranscriptMode={isTranscriptMode}
      />
    )
    let toolProgress: React.ReactNode = null
    const renderProgress = viewMethodOf(tool, 'renderToolUseProgressMessage')
    if (renderProgress) {
      try {
        const filtered = filterToolProgressMessages(progressMessagesForMessage)
        toolProgress = renderProgress(filtered, {
          tools,
          verbose,
          terminalSize: { columns, rows },
          inProgressToolCallCount,
          isTranscriptMode,
          toolUseID: param.id,
        })
      } catch (error) {
        logError(error)
        toolProgress = null
      }
    }
    const wrappedProgress =
      toolProgress === null || toolProgress === undefined || toolProgress === false
        ? null
        : React.isValidElement(toolProgress)
          ? toolProgress
          : <Text>{toolProgress}</Text>
    return (
      <>
        {hookNode}
        {wrappedProgress}
      </>
    )
  }

  if (tool.isTransparentWrapper?.()) {
    if (!isRunning) return null
    return (
      <Box flexDirection="column" marginTop={addMargin ? 1 : 0}>
        {renderProgressBlock()}
      </Box>
    )
  }

  const resultRow = lookups.toolResultByToolUseID.get(param.id)
  const rawResult =
    resultRow && resultRow.type === 'user' ? resultRow.toolUseResult : undefined
  const showInvalidInput =
    resolved &&
    errored &&
    !verbose &&
    !isTranscriptMode &&
    isSchemaValidationRefusal(tool.name, toolResultContentOf(resultRow, param.id))

  let parsedInput: unknown = param.input
  let inputValid = true
  if (tool.inputSchema?.safeParse) {
    const parsed = tool.inputSchema.safeParse(param.input)
    if (!parsed.success) {
      if (!showInvalidInput) {
        return null
      }
      inputValid = false
    } else {
      parsedInput = parsed.data
    }
  }

  let toolUseMessage: React.ReactNode | string | null = ''
  if (inputValid) {
    const renderUse = viewMethodOf(tool, 'renderToolUseMessage')
    if (typeof renderUse !== 'function') {
      if (!showInvalidInput) return null
    } else {
      try {
        toolUseMessage = renderUse(parsedInput, {
          verbose,
          theme: undefined,
          output: checkedOutputOf(tool, rawResult),
        })
      } catch (error) {
        logError(error)
        toolUseMessage = ''
      }
      if (toolUseMessage === null || toolUseMessage === undefined) {
        if (!showInvalidInput) return null
        toolUseMessage = ''
      }
    }
  }

  let toolUseTag: React.ReactNode | string | null = null
  const renderTag = viewMethodOf(tool, 'renderToolUseTag')
  if (inputValid && renderTag) {
    try {
      toolUseTag = renderTag(parsedInput, { verbose })
    } catch (error) {
      logError(error)
      toolUseTag = null
    }
  }

  let nameBgColor: string | undefined
  const bgColorFn = viewMethodOf(tool, 'userFacingNameBackgroundColor')
  if (inputValid && bgColorFn) {
    try {
      nameBgColor = bgColorFn(parsedInput)
    } catch (error) {
      logError(error)
      nameBgColor = undefined
    }
  }

  const rowState = toolRowStateOf({ resolved, errored, denied })
  const showCompactMeta =
    resolved && !errored && !verbose && !isTranscriptMode && rawResult !== undefined

  const editCounts =
    showCompactMeta && EDIT_META_TOOLS.has(tool.name)
      ? editMetaCounts(rawResult)
      : null
  const editMetaText =
    editCounts !== null ? ` · +${editCounts.added}/-${editCounts.removed}` : null
  const settledHead =
    showCompactMeta && inputValid ? settledHeadOf(tool, parsedInput, rawResult) : null
  const showEditMeta =
    editMetaText !== null &&
    (settledHead !== null || HEAD_RESERVATION_CELLS + stringWidth(editMetaText) <= columns)

  const resultSummary = showInvalidInput
    ? '· invalid input'
    : showCompactMeta
      ? summarizeToolResult(tool.name, rawResult, parsedInput)
      : null
  const summaryWidth = resultSummary !== null ? stringWidth(resultSummary) : 0
  const showInlineSummary =
    resultSummary !== null &&
    summaryWidth <= INLINE_SUMMARY_MAX_CELLS &&
    HEAD_RESERVATION_CELLS + 1 + summaryWidth <= columns
  const showBlockSummary = resultSummary !== null && !showInlineSummary

  const hasTarget =
    toolUseMessage !== '' &&
    toolUseMessage !== false
  const hasTag =
    toolUseTag !== null &&
    toolUseTag !== undefined &&
    toolUseTag !== '' &&
    toolUseTag !== false

  return (
    <Box
      flexDirection="column"
      marginTop={addMargin ? 1 : 0}
      backgroundColor={selectedBg}
    >
      <Box>
        <Box flexShrink={0}>
          <ToolRowLead state={rowState} />
        </Box>
        {shouldShowDot ? (
          <Box flexShrink={0}>
            <TranscriptNameplate />
          </Box>
        ) : null}
        <Text wrap="truncate-middle">
          {nameBgColor !== undefined ? (
            <Text bold backgroundColor={nameBgColor} color="inverseText">
              {settledHead?.verb ?? displayName}
            </Text>
          ) : (
            <Text bold>{settledHead?.verb ?? displayName}</Text>
          )}
          {settledHead?.count !== undefined ? (
            <Text>
              {' '}
              <Text bold color={toolCardCountColor()}>{settledHead.count}</Text>
            </Text>
          ) : null}
          {settledHead?.words ? <Text> {settledHead.words}</Text> : null}
          {hasTarget ? <Text color="subtle"> {toolUseMessage}</Text> : null}
          {isRunning && shouldAnimate ? (
            <RunningToolElapsed
              id={param.id}
              running={true}
            />
          ) : null}
          {showEditMeta && editCounts !== null ? (
            <Text>
              <Text dimColor> · </Text>
              <Text color="success">+{editCounts.added}</Text>
              <Text dimColor>/</Text>
              <Text color="error">-{editCounts.removed}</Text>
            </Text>
          ) : null}
          {settledHead?.note ? (
            <Text>
              <Text dimColor> · </Text>
              {settledHead.note}
            </Text>
          ) : null}
          {showInlineSummary && resultSummary !== null ? (
            <Text dimColor> {resultSummary}</Text>
          ) : null}
          {hasTag ? <Text> {toolUseTag}</Text> : null}
        </Text>
      </Box>
      {(showBlockSummary && resultSummary !== null) ||
      isRunning ||
      isQueued ? (
        <Box flexDirection="column" paddingLeft={2}>
          {showBlockSummary && resultSummary !== null ? (
            <MessageResponse height={1}>
              <Text dimColor wrap="truncate">
                {resultSummary}
              </Text>
            </MessageResponse>
          ) : null}
          {isRunning ? renderProgressBlock() : null}
          {isRunning &&
          shouldAnimate &&
          !isTranscriptMode &&
          tool.name === BASH_TOOL_NAME ? (
            <RunningShellBackgroundHint id={param.id} />
          ) : null}
          {isQueued ? (
            <>
              <HookProgressMessage
                hookEvent="tool.before"
                toolUseID={param.id}
                lookups={lookups}
                progress={progressMessagesForMessage}
                isTranscriptMode={isTranscriptMode}
              />
              <WaitingCallLine
                id={param.id}
                inProgressToolUseIDs={inProgressToolUseIDs}
                lookups={lookups}
                tools={tools}
              />
            </>
          ) : null}
        </Box>
      ) : null}
    </Box>
  )
}
