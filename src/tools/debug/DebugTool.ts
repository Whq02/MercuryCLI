import { whichSync } from '../../platform/processes/which.js'
import type { ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { startedCommandVerdict } from '../shell/bashPermissions.js'
import { startedCommandText } from '../../platform/shell/bash/ast.js'
import { runtimeProcessRefusal } from '../../permissions/rules/runtimeProtection.js'
import { debuggerShellCommand } from '../../permissions/rules/flowLaw.js'
import { evalCodePermission } from '../../permissions/rules/shellProtectedPaths.js'
import { getCwd } from '../../platform/files/cwd.js'
import { expandPath } from '../../platform/files/path.js'
import { mercuryGodotEnabled } from '../../integrations/lsp/godotLane.js'
import { findUnityProjectRoot, mercuryUnityEnabled } from '../../integrations/unity-protocol/unityProject.js'
import { adapterKeyForExtension, gdbProbeFromMemo, probeGdbDap } from '../../integrations/debugger/dapClient.js'
import { DEBUG_TOOL_NAME, DEBUG_WIRE_DESCRIPTION, getDebugToolDescription } from './prompt.js'
import { DEBUG_TOOL_META } from '../kit/meta/debug.js'
import * as path from 'node:path'
import { existsSync } from 'node:fs'
import type { PermissionResult } from '../../permissions/rules/permissionResult.js'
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

function lldbDapOnPath(): boolean {
  return whichSync('lldb-dap') !== null
}

export function inferAdapter(program: string, cwd = getCwd()): string {
  if (program.endsWith('.py')) return 'python'
  const ext = path.extname(program).toLowerCase()
  if (mercuryUnityEnabled()) {
    const isProjectDir =
      existsSync(path.join(program, 'Assets')) &&
      existsSync(path.join(program, 'ProjectSettings'))
    if (
      isProjectDir ||
      (ext === '.cs' &&
        findUnityProjectRoot(path.dirname(path.resolve(program))) !== undefined)
    ) {
      return 'unity'
    }
  }
  const declared = adapterKeyForExtension(ext, expandPath(program, cwd))
  if (declared) return declared
  if (
    mercuryGodotEnabled() &&
    (program.endsWith('project.godot') ||
      program.endsWith('.tscn') ||
      program.endsWith('.gd') ||
      existsSync(path.join(program, 'project.godot')))
  ) {
    return 'godot'
  }
  if (!lldbDapOnPath() && probeGdbDap().viable) return 'gdb'
  return 'lldb'
}

const DEBUGGEE_TEXT_FIELDS: ReadonlySet<string> = new Set(['expression', 'value', 'condition', 'hitCondition', 'logMessage'])

function customRequestArguments(body: string | undefined): unknown {
  if (body === undefined) return {}
  try {
    return JSON.parse(body)
  } catch {
    return { expression: body }
  }
}

function textsTheDebuggeeRuns(input: unknown): string[] {
  const texts: string[] = []
  const visit = (value: unknown, field: string | null): void => {
    if (typeof value === 'string') {
      if (field !== null && DEBUGGEE_TEXT_FIELDS.has(field)) texts.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, field)
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, item] of Object.entries(value)) visit(item, key)
    }
  }
  visit(input, null)
  return texts
}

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
  async checkPermissions(input: Input, context: ToolUseContext) {
    const approvalNeeded = (message: string) => ({ behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } })
    if (input.op === 'launch') {
      const own = approvalNeeded(`Debug launch: ${input.program ?? '?'}${input.args?.length ? ` ${input.args.join(' ')}` : ''} (adapter ${input.adapter ?? inferAdapter(input.program ?? '')})`)
      const started = startedCommandText(input.program, input.args)
      return started === undefined ? own : startedCommandVerdict([{ command: started }], context, own)
    }
    if (input.op === 'attach') {
      const ownProcess = input.pid === undefined ? null : await runtimeProcessRefusal([['kill', String(input.pid)]])
      const named = path.basename(input.program ?? '')
      const ownImage = ownProcess !== null || named === '' ? null : await runtimeProcessRefusal([['killall', named]])
      if (ownProcess !== null || ownImage !== null) {
        const message = `Debug attach to ${ownProcess !== null ? `pid ${input.pid}` : input.program} is refused: it is Mercury’s own process or daemon.`
        return { behavior: 'deny' as const, message, decisionReason: { type: 'other' as const, reason: message } }
      }
      const target =
        input.program ??
        (input.pid !== undefined
          ? `pid ${input.pid}`
          : input.port !== undefined
            ? `${input.host ?? '127.0.0.1'}:${input.port}`
            : '?')
      const adapter =
        input.adapter ??
        (input.program ? inferAdapter(input.program) : input.port !== undefined ? 'python' : 'lldb')
      return approvalNeeded(`Debug attach: ${target} (adapter ${adapter})`)
    }
    const own = input.op === 'customRequest' ? approvalNeeded(`Debug custom request: ${input.method ?? '?'}${input.body ? ` ${input.body.slice(0, 120)}` : ''}`) : null
    let held: PermissionResult | null = null
    for (const text of textsTheDebuggeeRuns(input.op === 'customRequest' ? customRequestArguments(input.body) : input)) {
      const floor = await evalCodePermission(text, getCwd())
      if (floor !== null) return floor
      const command = debuggerShellCommand(text)
      if (command === undefined) {
        const console = /^\s*`?\s*!\s*(?=\S)([\s\S]+)$/.exec(text)?.[1]
        const refused = console === undefined ? null : await startedCommandVerdict([{ command: console }], context, approvalNeeded(text), false)
        if (refused?.behavior === 'deny') return refused
        continue
      }
      const verdict = await startedCommandVerdict([{ command }], context, approvalNeeded(`Debug ${input.op} runs a shell command: ${command.slice(0, 120)}`))
      if (verdict.behavior === 'deny') return verdict
      held ??= verdict
    }
    return held ?? own ?? { behavior: 'allow' as const, updatedInput: input }
  },
  async validateInput(input: Input) {
    if (input.op === 'launch' && !input.program) {
      return { result: false as const, message: 'launch requires program', errorCode: 1 }
    }
    if (input.op === 'attach' && !input.program && input.pid === undefined && input.port === undefined) {
      return { result: false as const, message: 'attach requires pid, port, or program', errorCode: 1 }
    }
    if (input.op === 'customRequest' && !input.method) {
      return { result: false as const, message: 'customRequest requires method', errorCode: 1 }
    }
    if (input.op === 'breakpoints' && (!input.file || (input.lines === undefined && input.breakpoints === undefined))) {
      return { result: false as const, message: 'breakpoints requires file + lines (or the rich breakpoints array); an empty array clears the file\'s breakpoints', errorCode: 1 }
    }
    if (input.op === 'functionBreakpoints' && !input.functions) {
      return { result: false as const, message: 'functionBreakpoints requires functions (empty array clears)', errorCode: 1 }
    }
    if ((input.op === 'disassemble' || input.op === 'readMemory') && !input.memoryReference) {
      return { result: false as const, message: `${input.op} requires memoryReference (a stack frame's [ip …])`, errorCode: 1 }
    }
    if (input.op === 'dataBreakpoints' && !input.dataBreakpoints) {
      return { result: false as const, message: 'dataBreakpoints requires dataBreakpoints (empty array clears)', errorCode: 1 }
    }
    if (input.op === 'instructionBreakpoints' && !input.instructionBreakpoints) {
      return { result: false as const, message: 'instructionBreakpoints requires instructionBreakpoints (empty array clears)', errorCode: 1 }
    }
    if (input.op === 'writeMemory' && (!input.memoryReference || input.data === undefined)) {
      return { result: false as const, message: 'writeMemory requires memoryReference + data (base64)', errorCode: 1 }
    }
    if (input.op === 'evaluate' && !input.expression) {
      return { result: false as const, message: 'evaluate requires expression', errorCode: 1 }
    }
    if (input.op === 'variables' && input.variablesReference === undefined) {
      return { result: false as const, message: 'variables requires variablesReference', errorCode: 1 }
    }
    return { result: true as const }
  },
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
