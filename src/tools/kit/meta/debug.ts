import { DEBUG_TOOL_NAME } from '../names/debug.js'
import type { ToolMeta } from '../toolMeta.js'

const DEBUG_INSPECT_OPS = new Set([
  'threads',
  'stack',
  'scopes',
  'variables',
  'output',
  'status',
  'loadedSources',
  'modules',
  'source',
  'completions',
  'disassemble',
  'readMemory',
])

export const DEBUG_TOOL_META: ToolMeta<{ op?: string }> = {
  name: DEBUG_TOOL_NAME,
  userFacingName: () => 'Debug',
  isReadOnly(input) {
    return typeof input?.op === 'string' && DEBUG_INSPECT_OPS.has(input.op)
  },
}
