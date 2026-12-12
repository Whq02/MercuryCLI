import * as React from 'react'
import { useMemo, useRef, useState } from 'react'
import { useLoad } from '../../../screen/effects/effects.js'
import { Box, Text } from '../../../screen/themedRenderer.js'
import { viewMethodOf } from '../../../screen/tool-views/registry.js'
import { ConsentBodyText } from '../ConsentBodyText.js'
import { boundLines, consentBodyBudget, consentContentWidth } from '../consentBodyBudget.js'
import { drawnRows, reasonCutToFit, ROWS_ROUND_THE_CARD_TEXT } from '../consentReasonBudget.js'
import { useTerminalSize } from '../../../screen/fullscreen-layout/useTerminalSize.js'
import { Select } from '../../../screen/select/Select.js'
import { useKeybinding } from '../../../screen/keys/useKeybinding.js'
import { resolveThemeName } from '../resolveThemeName.js'
import { POWERSHELL_TOOL_NAME } from '../../../tools/kit/names/powershell.js'
import { isAllowlistedCommand } from '../../../platform/shell/powershell/readOnlyValidation.js'
import { getCompoundCommandPrefixesStatic } from '../../rules/shell-commands/staticPrefix.js'
import { shouldShowAlwaysAllowOptions } from '../../rules/permissionsLoader.js'
import type { Message } from '../../../engine/message-shapes/message.js'
import { PermissionDialog } from '../PermissionDialog.js'
import { PermissionDecisionDebugInfo } from '../PermissionDecisionDebugInfo.js'
import {
  PermissionExplainerContent,
  usePermissionExplainerUI,
} from '../PermissionExplanation.js'
import { PermissionRuleExplanation } from '../PermissionRuleExplanation.js'
import { usePermissionRequestLogging } from '../cardArrival.js'
import { useShellPermissionFeedback } from '../useShellPermissionFeedback.js'
import type { PermissionRequestProps } from '../PermissionRequest.js'
import {
  powershellAskOptions,
  type PowerShellAskOption,
} from './powershellAskOptions.js'
import { passedOver } from '../../../platform/errors/passedOver.js'

type PowerShellCardInput = { command: string }
export function PowerShellPermissionRequest({
  toolUseConfirm,
  onDone,
  onReject,
}: PermissionRequestProps): React.ReactNode {
  const { command }: PowerShellCardInput = (toolUseConfirm.tool.inputSchema as { parse: (v: unknown) => PowerShellCardInput }).parse(toolUseConfirm.input)
  const description = toolUseConfirm.description

  usePermissionRequestLogging(toolUseConfirm)
  const feedback = useShellPermissionFeedback({ toolUseConfirm, onDone, onReject })
  const [debugMode, setDebugMode] = useState(false)

  useKeybinding(
    'permission:toggleDebug',
    () => setDebugMode(prev => !prev),
    { context: 'Confirmation' },
  )

  const messages: Message[] | undefined = toolUseConfirm.toolUseContext?.messages
  const explainer = usePermissionExplainerUI({
    toolName: POWERSHELL_TOOL_NAME,
    toolInput: toolUseConfirm.input,
    toolDescription: description,
    messages,
  })

  const suggestions = useMemo(
    () =>
      shouldShowAlwaysAllowOptions() && toolUseConfirm.permissionResult.behavior === 'ask'
        ? (toolUseConfirm.permissionResult.suggestions ?? [])
        : [],
    [toolUseConfirm.permissionResult],
  )

  const isSingleLine = !command.includes('\n') && !command.includes('\r')
  const [editablePrefix, setEditablePrefix] = useState<string | undefined>(() =>
    isSingleLine ? command : undefined,
  )
  const [isWildcard, setIsWildcard] = useState(false)
  const userEditedRef = useRef(false)

  useLoad(signal => {
    if (!isSingleLine) return
    return getCompoundCommandPrefixesStatic(command, element => isAllowlistedCommand(element, command))
      .then(prefixes => {
        if (signal.aborted || userEditedRef.current) return
        const prefix = prefixes.length === 1 ? prefixes[0] : undefined
        if (prefix) {
          setEditablePrefix(prefix.includes('*') ? prefix : `${prefix} *`)
          setIsWildcard(true)
        }
      })
      .catch(passedOver)
  }, [command, isSingleLine])

  const handleEditablePrefixChange = React.useCallback((next: string): void => {
    userEditedRef.current = true
    setEditablePrefix(next)
  }, [])

  const options = useMemo(
    () =>
      powershellAskOptions({
        suggestions,
        onRejectFeedbackChange: feedback.setRejectFeedback,
        onAcceptFeedbackChange: feedback.setAcceptFeedback,
        yesInputMode: feedback.yesInputMode,
        noInputMode: feedback.noInputMode,
        editablePrefix,
        editableIsPrefix: isWildcard,
        onEditablePrefixChange: handleEditablePrefixChange,
      }),
    [
      suggestions,
      feedback.setRejectFeedback,
      feedback.setAcceptFeedback,
      feedback.yesInputMode,
      feedback.noInputMode,
      editablePrefix,
      isWildcard,
      handleEditablePrefixChange,
    ],
  )

  const handleSelect = (value: PowerShellAskOption): void => {
    toolUseConfirm.onUserInteraction()
    switch (value) {
      case 'yes': {
        const trimmed = feedback.acceptFeedback.trim()
        toolUseConfirm.onAllow(toolUseConfirm.input, [], trimmed || undefined)
        onDone()
        return
      }
      case 'yes-apply-suggestions': {
        toolUseConfirm.onAllow(toolUseConfirm.input, suggestions)
        onDone()
        return
      }
      case 'yes-edited-prefix': {
        const trimmed = (editablePrefix ?? '').trim()
        if (trimmed === '') {
          toolUseConfirm.onAllow(toolUseConfirm.input, [])
          onDone()
          return
        }
        const ruleContent = isWildcard && !trimmed.includes('*') ? `${trimmed} *` : trimmed
        toolUseConfirm.onAllow(toolUseConfirm.input, [
          {
            type: 'addRules',
            rules: [{ toolName: POWERSHELL_TOOL_NAME, ruleContent }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ])
        onDone()
        return
      }
      case 'no': {
        feedback.handleReject(feedback.rejectFeedback)
        return
      }
    }
  }

  const inputCommand = toolUseConfirm.input.command
  const canAmend =
    (feedback.focusedOption === 'yes' && !feedback.yesInputMode) ||
    (feedback.focusedOption === 'no' && !feedback.noInputMode)
  const { columns, rows } = useTerminalSize()
  const width = consentContentWidth(columns)
  const preview = typeof inputCommand === 'string' ? boundLines(inputCommand.split('\n'), width, consentBodyBudget(rows)) : null
  const rowsBesideTheReason =
    (preview === null ? 1 : drawnRows(preview.lines.join('\n'), width) + (preview.hiddenLines > 0 ? 1 : 0)) +
    (explainer.visible ? 0 : drawnRows(description, width)) +
    (toolUseConfirm.crewmate ? 1 : 0) +
    options.length
  const cutReason = reasonCutToFit(toolUseConfirm.permissionResult.decisionReason, width, rows - ROWS_ROUND_THE_CARD_TEXT - rowsBesideTheReason)
  return (
    <Box flexDirection="column">
      <PermissionDialog title="PowerShell command">
        <Box flexDirection="column">
          <Box flexDirection="column">
            {typeof inputCommand === 'string' ? (
              <ConsentBodyText
                text={inputCommand}
                tail=" (the whole command runs)"
                dimColor={explainer.visible}
              />
            ) : (
              <Text dimColor={explainer.visible}>
                {viewMethodOf(toolUseConfirm.tool, 'renderToolUseMessage')?.(toolUseConfirm.input, {
                  theme: resolveThemeName(),
                  verbose: true,
                }) ?? null}
              </Text>
            )}
            {explainer.visible ? null : <Text dimColor>{description}</Text>}
            {toolUseConfirm.crewmate ? (
              <Text dimColor wrap="truncate-end">
                {toolUseConfirm.crewmate}
              </Text>
            ) : null}
          </Box>
          <PermissionExplainerContent
            visible={explainer.visible}
            promise={explainer.promise}
            fallback={<Text dimColor>{description}</Text>}
          />
          {debugMode ? (
            <PermissionDecisionDebugInfo
              permissionResult={toolUseConfirm.permissionResult}
              toolName="PowerShell"
            />
          ) : (
            <>
              <PermissionRuleExplanation
                permissionResult={cutReason === null ? toolUseConfirm.permissionResult : { ...toolUseConfirm.permissionResult, decisionReason: cutReason }}
              />
              <Text bold>Do you want to proceed?</Text>
              <Select
                scrollMovesFocus={false}
                options={options}
                onChange={handleSelect}
                onCancel={() => feedback.handleReject(undefined)}
                onFocus={feedback.handleFocus}
                onInputModeToggle={feedback.handleInputModeToggle}
              />
            </>
          )}
        </Box>
      </PermissionDialog>
      <Box marginTop={1} justifyContent="space-between">
        <Text color="subtle">
          esc cancel
          {canAmend ? ' · tab amend' : ''}
          {explainer.enabled ? ` · ctrl+e ${explainer.visible ? 'hide' : 'explain'}` : ''}
        </Text>
        {toolUseConfirm.toolUseContext?.options?.debug ? (
          <Text color="subtle">ctrl+d debug</Text>
        ) : null}
      </Box>
    </Box>
  )
}
