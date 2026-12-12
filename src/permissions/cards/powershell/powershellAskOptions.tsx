import { Text } from '../../../screen/themedRenderer.js'
import { POWERSHELL_TOOL_NAME } from '../../../tools/kit/names/powershell.js'
import type { PermissionUpdate } from '../../rules/permissions.js'
import type { OptionWithDescription } from '../../../screen/select/Select.js'
import { editedRuleLabel, generateShellSuggestionsLabel } from '../shellAskParts.js'

export type PowerShellAskOption = 'yes' | 'yes-apply-suggestions' | 'yes-edited-prefix' | 'no'

type Row = OptionWithDescription<PowerShellAskOption>

type AmendableRole = Extract<PowerShellAskOption, 'yes' | 'no'>

const AMENDABLE_WORDS: Record<AmendableRole, { label: string; placeholder: string }> = {
  yes: { label: 'Yes', placeholder: 'tell Mercury what to do next' },
  no: { label: 'No, and tell Mercury what to do differently (esc)', placeholder: 'tell Mercury what to do differently' },
}

function amendableRow(role: AmendableRole, open: boolean | undefined, onChange: (text: string) => void): Row {
  const { label, placeholder } = AMENDABLE_WORDS[role]
  return open ? { type: 'input', label, value: role, onChange, placeholder, allowEmptySubmitToCancel: true } : { label, value: role }
}

const onlyPowerShellRules = (suggestions: PermissionUpdate[]): boolean =>
  suggestions.some(
    update =>
      update.type === 'addRules' &&
      update.rules.some(rule => rule.toolName === POWERSHELL_TOOL_NAME && (rule.ruleContent ?? '').trim() !== ''),
  ) &&
  suggestions.every(update => update.type === 'addRules' && update.rules.every(rule => rule.toolName === POWERSHELL_TOOL_NAME))

function editedPrefixRow(initialValue: string, isPrefix: boolean, onChange: (prefix: string) => void): Row {
  return {
    type: 'input',
    label: editedRuleLabel(isPrefix),
    value: 'yes-edited-prefix',
    placeholder: 'Get-Process *',
    initialValue,
    onChange,
    showLabelWithValue: true,
    labelValueSeparator: ': ',
    resetCursorOnUpdate: true,
  }
}

function applySuggestionsRow(suggestions: PermissionUpdate[]): Row | null {
  const label = generateShellSuggestionsLabel(suggestions, POWERSHELL_TOOL_NAME)
  if (!label) return null
  return { label: <Text>{label}</Text>, value: 'yes-apply-suggestions' }
}

function alwaysAllowRow(
  suggestions: PermissionUpdate[] | undefined,
  editablePrefix: string | undefined,
  editableIsPrefix: boolean,
  onEditablePrefixChange: ((prefix: string) => void) | undefined,
): Row | null {
  if (!suggestions?.length) return null
  const editable = onlyPowerShellRules(suggestions) && editablePrefix !== undefined && onEditablePrefixChange !== undefined
  return editable ? editedPrefixRow(editablePrefix, editableIsPrefix, onEditablePrefixChange) : applySuggestionsRow(suggestions)
}

export function powershellAskOptions({
  suggestions,
  onRejectFeedbackChange,
  onAcceptFeedbackChange,
  yesInputMode,
  noInputMode,
  editablePrefix,
  editableIsPrefix,
  onEditablePrefixChange,
}: {
  suggestions?: PermissionUpdate[]
  onRejectFeedbackChange: (feedback: string) => void
  onAcceptFeedbackChange: (feedback: string) => void
  yesInputMode?: boolean
  noInputMode?: boolean
  editablePrefix?: string
  editableIsPrefix: boolean
  onEditablePrefixChange?: (prefix: string) => void
}): Row[] {
  const rows: Row[] = [amendableRow('yes', yesInputMode, onAcceptFeedbackChange)]
  const alwaysAllow = alwaysAllowRow(suggestions, editablePrefix, editableIsPrefix, onEditablePrefixChange)
  if (alwaysAllow) rows.push(alwaysAllow)
  rows.push(amendableRow('no', noInputMode, onRejectFeedbackChange))
  return rows
}
