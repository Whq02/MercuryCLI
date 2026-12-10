import { z } from 'zod/v4'
import type { ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { startedCommandVerdict } from '../shell/bashPermissions.js'
import { startedProgramIsShell } from '../shell/denyRuleReach.js'
import { evalCodePermission } from '../../permissions/rules/shellProtectedPaths.js'
import { shellCommandText } from '../../permissions/rules/decision/commandAnalysis.js'
import { serviceInputAsSent, serviceInputKey, serviceInputSoFar } from '../../permissions/rules/serviceInputHistory.js'
import { servicesEnabled } from '../engines/project-services/contracts.js'
import { readRecord } from '../engines/project-services/serviceManager.js'
import { startedCommandText } from '../../platform/shell/bash/ast.js'
import { scriptSentToProgram } from '../../permissions/wards/wardsShellRead.js'
import { getCwd } from '../../platform/files/cwd.js'
import { getOriginalCwd } from '../../boot/process-state/processState.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { SERVICE_TOOL_META } from '../kit/meta/service.js'

const SERVICE_TOOL_NAME = 'Service' as const

const OPS = ['start', 'list', 'describe', 'wait', 'logs', 'input', 'stop', 'restart'] as const

export const WAIT_DEFAULT_MS = 30_000
export const WAIT_MIN_MS = 100
export const WAIT_MAX_MS = 300_000
export const INPUT_WAIT_DEFAULT_MS = 500
export const INPUT_WAIT_MIN_MS = 100
export const INPUT_WAIT_MAX_MS = 30_000

const readinessSchema = () =>
  z.union([
    z.strictObject({ kind: z.literal('log'), regex: z.string() }),
    z.strictObject({ kind: z.literal('tcp'), host: z.string().optional(), port: z.number().int().min(1).max(65535) }),
    z.strictObject({
      kind: z.literal('http'),
      url: z.string(),
      method: z.string().optional(),
      status: z.number().int().optional(),
      bodyRegex: z.string().optional(),
    }),
    z.strictObject({ kind: z.literal('file'), path: z.string(), contentRegex: z.string().optional() }),
    z.strictObject({ kind: z.literal('stable'), ms: z.number().int().min(100).max(60_000) }),
  ])

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS).describe('restart reuses saved start spec'),
    name: z.string().optional().describe('Project service name (all ops except list)'),
    command: z.string().optional().describe('start: executable (argv[0], no shell)'),
    args: z.array(z.string()).optional().describe('start: argv'),
    cwd: z.string().optional().describe('start: working directory (default session cwd)'),
    env: z.record(z.string(), z.string()).optional().describe('start: extra env vars'),
    readiness: z.array(readinessSchema()).max(8).optional().describe('start: readiness conditions — log regex · tcp port (host 127.0.0.1) · http url (GET, status 200) · file path · stable ms (the process alive that long).'),
    readinessMode: z.enum(['all', 'any']).optional().describe('start: default "all"'),
    restart: z.enum(['never', 'on-failure']).optional().describe('start: default "never" (on-failure uses bounded backoff; stop suppresses)'),
    lifecycle: z.enum(['session', 'project']).optional().describe('start: "session" (default, ends with session) or "project" (survives; any project session can stop)'),
    pty: z.boolean().optional().describe('start: pseudo-terminal (screen bytes logged; input sends keystrokes; default false uses pipes)'),
    mode: z.enum(['write', 'submit', 'eof']).optional().describe('input: write sends raw bytes; submit adds Enter (default); eof closes stdin'),
    timeoutMs: semanticNumber(z.number().int().min(0).optional()).describe(`wait: ms deadline (default ${WAIT_DEFAULT_MS}, ${WAIT_MIN_MS}–${WAIT_MAX_MS}); input: reply wait in ms (default ${INPUT_WAIT_DEFAULT_MS}, ${INPUT_WAIT_MIN_MS}–${INPUT_WAIT_MAX_MS}); clamped outside bounds`),
    cursor: semanticNumber(z.number().int().min(0).optional()).describe('logs: byte cursor from prior read (omit for tail)'),
    limitLines: semanticNumber(z.number().int().min(1).max(1000).optional()).describe('logs/input: max lines (default 100)'),
    filterRegex: z.string().optional().describe('logs: line regex filter'),
    text: z.string().optional().describe('input: stdin text (spawning session only)'),
  }),
)
type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: Input['op']
  result: string
  state?: string
  name?: string
}

export const MUTATING_OPS = new Set<Input['op']>(['start', 'stop', 'restart', 'input'])

function shellTextOf(input: unknown): string | undefined {
  const call = (input ?? {}) as { op?: unknown; name?: unknown; command?: unknown; args?: unknown; text?: unknown; mode?: unknown }
  if (call.op !== 'input') return startedCommandText(call.command, call.args)
  if (typeof call.name !== 'string' || typeof call.text !== 'string' || call.mode === 'eof') return undefined
  const record = readRecord(getOriginalCwd(), call.name)
  return record === null ? undefined : scriptSentToProgram([record.spec.command, ...(Array.isArray(record.spec.args) ? record.spec.args : [])], serviceInputSoFar(serviceInputKey(getOriginalCwd(), call.name), call.text, runOf(record)))
}

export function runOf(record: { pid: number | null; startedAt: number | null } | null): string {
  return `${record?.pid ?? ''}:${record?.startedAt ?? ''}`
}

function startedUnderEnvironment(started: string, env: Record<string, string> | undefined): string[] {
  const entries = Object.entries(env ?? {})
  if (entries.length === 0) return []
  const readings = [`${entries.map(([name, value]) => `${name}=${shellCommandText([value])}`).join(' ')} ${started}`]
  const home = env?.HOME
  if (home !== undefined && home !== '') {
    const moved = started.replace(/(^|[\s'"=:(])~(?=$|[/\s'"])/g, (_, before: string) => `${before}${home}`).replace(/\$\{HOME\}|\$HOME\b/g, home)
    if (moved !== started) readings.push(moved)
  }
  return readings
}

export const ServiceTool = listedTool({
  shouldDefer: true,
  name: SERVICE_TOOL_NAME,
  shellCommandOf: shellTextOf,
  searchHint: 'manage long-running project processes, their readiness, logs and input',
  searchKeywords: ['services', 'start', 'observe', 'wait', 'stop', 'long-lived', 'web servers', 'watch builds', 'local APIs'],
  maxResultSizeChars: 100_000,
  strict: true,
  straightQuoteInputs: ['command', 'cwd'],
  isEnabled() {
    return servicesEnabled()
  },
  async description() {
    return 'Run and observe named long-lived project processes with readiness + cursored logs'
  },
  async prompt() {
    return 'Manage named long-running project processes and their readiness, logs and input. Returns current state and cursored output from one ordered stdout/stderr log; wait reports readiness or unmet conditions.'
  },
  userFacingName: SERVICE_TOOL_META.userFacingName,
  getToolUseSummary: SERVICE_TOOL_META.getToolUseSummary,
  isReadOnly: SERVICE_TOOL_META.isReadOnly,
  isConcurrencySafe(input: Input) {
    return !MUTATING_OPS.has(input.op)
  },
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.op === 'start' || input.op === 'restart') {
      const own = {
        behavior: 'ask' as const,
        message: `Service ${input.op}: ${input.name ?? '?'}${input.command ? ` — ${input.command} ${(input.args ?? []).join(' ')}` : ''}`,
      }
      const spec = input.op === 'start' ? input : input.name === undefined ? undefined : readRecord(getOriginalCwd(), input.name)?.spec
      const started = spec === undefined ? undefined : startedCommandText(spec.command, spec.args)
      if (started === undefined) return own
      const folder = spec?.cwd
      const readings = [started, ...startedUnderEnvironment(started, spec?.env)]
      return startedCommandVerdict(readings.map(command => (folder === undefined ? { command } : { command, cwd: folder })), context, own)
    }
    if (input.op === 'input') {
      const own = {
        behavior: 'ask' as const,
        message: `Service input → ${input.name ?? '?'}: ${input.mode === 'eof' ? '(end of input)' : (input.text?.slice(0, 80) ?? '')}`,
      }
      if (input.mode === 'eof' || input.text === undefined || input.text.trim() === '') return own
      const record = input.name === undefined ? null : readRecord(getOriginalCwd(), input.name)
      const folder = record?.spec.cwd
      const shell = record === null || startedProgramIsShell(record.spec.command, record.spec.args)
      const code = shell ? null : await evalCodePermission(input.text, folder ?? getCwd())
      if (code !== null) return code
      const sent = input.name === undefined ? input.text : await serviceInputAsSent(serviceInputKey(getOriginalCwd(), input.name), input.text, runOf(record))
      const readings = [...new Set([input.text, sent])].flatMap(text => [text, ...startedUnderEnvironment(text, record?.spec.env)])
      return startedCommandVerdict(readings.map(command => (folder === undefined ? { command } : { command, cwd: folder })), context, own, shell)
    }
    return { behavior: 'allow' as const, updatedInput: input }
  },
  async validateInput(input: Input) {
    if (input.op !== 'list' && !input.name) {
      return { result: false as const, message: `${input.op} requires name`, errorCode: 1 }
    }
    if (input.op === 'start' && !input.command) {
      return { result: false as const, message: 'start requires command', errorCode: 1 }
    }
    if (input.op === 'input' && input.text === undefined && input.mode !== 'eof') {
      return { result: false as const, message: 'input requires text', errorCode: 1 }
    }
    return { result: true as const }
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  extractSearchText({ result }) {
    return result
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
})
