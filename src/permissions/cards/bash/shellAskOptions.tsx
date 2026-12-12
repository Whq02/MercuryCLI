import { Text } from '../../../screen/themedRenderer.js'
import type { OptionWithDescription } from '../../../screen/select/Select.js'
import { BASH_TOOL_NAME } from '../../../tools/kit/names/bash.js'
import { extractOutputRedirections } from '../../../platform/shell/bash/commands.js'
import { editedRuleLabel, generateShellSuggestionsLabel } from '../shellAskParts.js'
import type { PermissionDecisionReason, PermissionUpdate } from '../../rules/permissions.js'

export type ShellAskOption = 'yes' | 'yes-apply-suggestions' | 'yes-edited-prefix' | 'no'

function stripRedirections(command: string): string {
  const extracted = extractOutputRedirections(command)
  return extracted.redirections.length > 0 ? extracted.commandWithoutRedirections : command
}

function editableCanRepresent(suggestions: PermissionUpdate[]): boolean {
  return (
    suggestions.some(
      update =>
        update.type === 'addRules' &&
        update.rules.some(rule => rule.toolName === BASH_TOOL_NAME && (rule.ruleContent ?? '').trim() !== ''),
    ) &&
    suggestions.every(
      update =>
        update.type === 'addRules' && update.rules.every(rule => rule.toolName === BASH_TOOL_NAME),
    )
  )
}

function bashRuleCount(suggestions: PermissionUpdate[]): number {
  let count = 0
  for (const update of suggestions) {
    if (update.type !== 'addRules') continue
    for (const rule of update.rules) {
      if (rule.toolName === BASH_TOOL_NAME && rule.ruleContent) count++
    }
  }
  return count
}

export function shellAskOptions({
  suggestions,
  decisionReason,
  onRejectFeedbackChange,
  onAcceptFeedbackChange,
  yesInputMode,
  noInputMode,
  editablePrefix,
  editableIsPrefix,
  onEditablePrefixChange,
}: {
  suggestions?: PermissionUpdate[]
  decisionReason?: PermissionDecisionReason
  onRejectFeedbackChange: (feedback: string) => void
  onAcceptFeedbackChange: (feedback: string) => void
  yesInputMode?: boolean
  noInputMode?: boolean
  editablePrefix?: string
  editableIsPrefix: boolean
  onEditablePrefixChange?: (prefix: string) => void
}): OptionWithDescription<ShellAskOption>[] {
  const options: OptionWithDescription<ShellAskOption>[] = [
    yesInputMode
      ? {
          type: 'input',
          label: 'Yes',
          value: 'yes',
          onChange: onAcceptFeedbackChange,
          placeholder: 'tell Mercury what to do next',
          allowEmptySubmitToCancel: true,
        }
      : {
          label: 'Yes',
          value: 'yes',
        },
  ]

  if (suggestions && suggestions.length > 0) {
    const canEdit =
      editableCanRepresent(suggestions) &&
      (decisionReason?.type !== 'subcommandResults' || bashRuleCount(suggestions) <= 1) &&
      editablePrefix !== undefined &&
      onEditablePrefixChange !== undefined
    if (canEdit) {
      options.push({
        type: 'input',
        label: editedRuleLabel(editableIsPrefix),
        value: 'yes-edited-prefix',
        initialValue: editablePrefix,
        placeholder: 'npm run *',
        onChange: onEditablePrefixChange,
        showLabelWithValue: true,
        labelValueSeparator: ': ',
        resetCursorOnUpdate: true,
      })
    } else {
      const label = generateShellSuggestionsLabel(suggestions, BASH_TOOL_NAME, stripRedirections)
      if (label !== null) {
        options.push({
          label: <Text>{label}</Text>,
          value: 'yes-apply-suggestions',
        })
      }
    }
  }

  options.push(
    noInputMode
      ? {
          type: 'input',
          label: 'No, and tell Mercury what to do differently (esc)',
          value: 'no',
          onChange: onRejectFeedbackChange,
          placeholder: 'tell Mercury what to do differently',
          allowEmptySubmitToCancel: true,
        }
      : {
          label: 'No, and tell Mercury what to do differently (esc)',
          value: 'no',
        },
  )

  return options
}
