import { listedCheck, listedTool } from '../kit/listedTool.js'
import { startedCommandText } from '../../platform/shell/bash/ast.js'
import { mercuryGodotEnabled } from '../../integrations/lsp/godotLane.js'
import { gdbProbeFromMemo } from '../../integrations/debugger/dapClient.js'
import { DEBUG_TOOL_NAME, DEBUG_WIRE_DESCRIPTION, getDebugToolDescription } from './prompt.js'
import { DEBUG_TOOL_META } from '../kit/meta/debug.js'
import { type Input, type OpResult, type Output, type SchemaType, inputSchema } from './ops/schema.js'
export type { Input, OpResult, Output } from './ops/schema.js'

const INSPECT_OPS = new Set<Input['op']>([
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

export const DebugTool = listedTool({
  name: DEBUG_TOOL_NAME,
  keepEmptyInputs: ['lines', 'breakpoints', 'functions', 'dataBreakpoints', 'instructionBreakpoints'],
  straightQuoteInputs: ['program', 'file', 'expression', 'name', 'value', 'text', 'functions'],
  searchHint: 'drive a real debugger over DAP: launch or attach, breakpoints, stepping, stacks, variables, memory',
  get searchKeywords() {
    return [
      'debugger', 'DAP', 'launch', 'attach', 'breakpoints', 'conditional', 'hit-count', 'logpoints', 'function breakpoints', 'data breakpoints', 'instruction breakpoints',
      'stepping', 'stack traces', 'scopes', 'variables', 'evaluate', 'disassemble', 'readMemory', 'writeMemory', 'restart', 'python', 'debugpy', 'native', 'lldb',
      ...(gdbProbeFromMemo().viable ? ['gdb'] : []),
      ...(mercuryGodotEnabled() ? ['godot', 'godot editor'] : []),
    ]
  },
  maxResultSizeChars: 100_000,
  async description() {
    return 'Drive a real debugger over DAP: breakpoints, stepping, stacks, scopes, variables, evaluate'
  },
  wireDescription() {
    return DEBUG_WIRE_DESCRIPTION
  },
  async prompt() {
    return getDebugToolDescription()
  },
  userFacingName: DEBUG_TOOL_META.userFacingName,
  shouldDefer: true,
  shellCommandOf: (input: unknown) => {
    const call = input as Partial<Input> | null
    return call?.op === 'launch' ? startedCommandText(call.program, call.args) : undefined
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: DEBUG_TOOL_META.isReadOnly,
  checkPermissions: listedCheck(DEBUG_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(DEBUG_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  extractSearchText({ result }) {
    return result ?? ''
  },
})
