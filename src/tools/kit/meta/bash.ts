import { splitCommandWithOperators } from '../../../permissions/rules/decision/commandAnalysis.js'
import { preparedBashReadsOnly } from '../../../platform/shell/bash/readOnlyValidation.js'
import { isSedInPlaceEdit, parseSedEditCommand } from '../../../platform/shell/bash/sedEditParser.js'
import { truncateForSummary } from '../commandDisplay.js'
import { BASH_TOOL_NAME } from '../names/bash.js'
import { stringInputField } from '../tool.js'
import type { ToolMeta } from '../toolMeta.js'
import { EDIT_TOOL_META } from './edit.js'

export interface BashMetaInput {
  command?: string
  description?: string
  _simulatedSedEdit?: unknown
}

const SEARCH_COMMANDS = new Set(['find', 'grep', 'rg', 'ag', 'ack', 'locate', 'which', 'whereis'])
const READ_COMMANDS = new Set([
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'wc',
  'stat',
  'file',
  'strings',
  'jq',
  'awk',
  'cut',
  'sort',
  'uniq',
  'tr',
])
const LIST_COMMANDS = new Set(['ls', 'tree', 'du'])
const NEUTRAL_COMMANDS = new Set(['echo', 'printf', 'true', 'false', ':'])
const REDIRECT_OPERATORS: ReadonlySet<string> = new Set(['>', '>>', '>&'])
const CONTROL_OPERATORS: ReadonlySet<string> = new Set(['||', '&&', '|', ';'])

export function classifyBashCommand(command: string): { isSearch: boolean; isRead: boolean; isList: boolean } {
  const parts = splitCommandWithOperators(command)
  if (parts.length === 0) return { isSearch: false, isRead: false, isList: false }
  let isSearch = false
  let isRead = false
  let isList = false
  let sawRecognized = false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === undefined) continue
    if (REDIRECT_OPERATORS.has(part)) {
      i++
      continue
    }
    if (CONTROL_OPERATORS.has(part)) continue
    const base = part.trim().split(/\s+/)[0]
    if (!base) continue
    if (NEUTRAL_COMMANDS.has(base)) continue
    const matchesSearch = SEARCH_COMMANDS.has(base)
    const matchesRead = READ_COMMANDS.has(base)
    const matchesList = LIST_COMMANDS.has(base)
    if (!matchesSearch && !matchesRead && !matchesList) {
      return { isSearch: false, isRead: false, isList: false }
    }
    sawRecognized = true
    if (matchesSearch) isSearch = true
    if (matchesRead) isRead = true
    if (matchesList) isList = true
  }
  return sawRecognized ? { isSearch, isRead, isList } : { isSearch: false, isRead: false, isList: false }
}

const fileEditUserFacingName = EDIT_TOOL_META.userFacingName

export const BASH_TOOL_META: ToolMeta<BashMetaInput> = {
  name: BASH_TOOL_NAME,
  userFacingName(input) {
    const command = stringInputField(input, 'command')
    if (!command) return BASH_TOOL_NAME
    if (isSedInPlaceEdit(command)) {
      const info = parseSedEditCommand(command)
      if (info) {
        return fileEditUserFacingName({ file_path: info.filePath, old_string: '' })
      }
    }
    return BASH_TOOL_NAME
  },
  getToolUseSummary(input) {
    const command = stringInputField(input, 'command')
    if (!command) return null
    return input?.description ?? truncateForSummary(command)
  },
  getActivityDescription(input) {
    const command = stringInputField(input, 'command')
    if (!command) return 'Running a shell command'
    const summary = input?.description ?? truncateForSummary(command)
    return `Running ${summary}`
  },
  isReadOnly(input) {
    return preparedBashReadsOnly((input ?? { command: '' }) as { command: string; _simulatedSedEdit?: unknown })
  },
  isSearchOrReadCommand(input) {
    const command = stringInputField(input, 'command')
    if (!command) return { isSearch: false, isRead: false, isList: false }
    return classifyBashCommand(command)
  },
}
