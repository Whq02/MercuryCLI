import {
  hasSyncSecurityConcerns,
  isReadOnlyCommand,
  resolveToCanonical,
  stripPowerShellQuotes,
} from '../../../platform/shell/powershell/readOnlyValidation.js'
import { POWERSHELL_TOOL_NAME } from '../names/powershell.js'
import { stringInputField } from '../tool.js'
import type { ToolMeta } from '../toolMeta.js'

export interface PowerShellMetaInput {
  command?: string
  description?: string
}

const NEUTRAL = new Set(['write-output', 'write-host'])
const SEARCH = new Set(['select-string', 'get-childitem', 'findstr', 'where.exe'])
const READ = new Set([
  'get-content',
  'get-item',
  'test-path',
  'resolve-path',
  'get-process',
  'get-service',
  'get-childitem',
  'get-location',
  'get-filehash',
  'get-acl',
  'format-hex',
])

export function isPowerShellSearchOrRead(command: string): { isSearch: boolean; isRead: boolean } {
  const trimmed = command.trim()
  if (trimmed === '') return { isSearch: false, isRead: false }
  if (hasSyncSecurityConcerns(trimmed)) return { isSearch: false, isRead: false }
  const unquoted = stripPowerShellQuotes(trimmed)
  const withoutSafeRedirects = unquoted.replace(/[0-9*]?>>?(?:&\d|[ \t]*\$null(?=$|[\s;|\r\n&]))/gi, '')
  if (withoutSafeRedirects.includes('>')) return { isSearch: false, isRead: false }
  let isSearch = false
  let isRead = false
  let sawReal = false
  for (const fragment of withoutSafeRedirects.split(/[;|\r\n]|&&|\|\|/)) {
    const first = fragment.trim().split(/\s+/)[0]
    if (!first) continue
    const lower = first.toLowerCase()
    const canonical = lower.includes('.') ? lower : resolveToCanonical(first)
    if (NEUTRAL.has(canonical)) continue
    if (!SEARCH.has(canonical) && !READ.has(canonical)) return { isSearch: false, isRead: false }
    sawReal = true
    if (SEARCH.has(canonical)) isSearch = true
    if (READ.has(canonical)) isRead = true
  }
  return sawReal ? { isSearch, isRead } : { isSearch: false, isRead: false }
}

export const POWERSHELL_TOOL_META: ToolMeta<PowerShellMetaInput> = {
  name: POWERSHELL_TOOL_NAME,
  userFacingName: () => POWERSHELL_TOOL_NAME,
  isReadOnly(input) {
    const command = stringInputField(input, 'command')
    if (!command) return false
    if (hasSyncSecurityConcerns(command)) return false
    return isReadOnlyCommand(command)
  },
  isSearchOrReadCommand(input) {
    const command = stringInputField(input, 'command')
    if (!command) return { isSearch: false, isRead: false }
    return isPowerShellSearchOrRead(command)
  },
}
