import { z } from 'zod/v4'
import { findToolByName, type ToolEffectOutcome, type ToolUseContext } from '../kit/tool.js'
import { listedTool } from '../kit/listedTool.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { parseOwnerKey } from '../../engine/run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
import { getDenyRuleForTool } from '../../permissions/rules/decision/rules.js'
import { isDapToolCatalogEnabled } from '../../integrations/debugger/dapClient.js'
import { getLaunchProfile, type LaunchProfile } from '../../integrations/ide/launchProfiles.js'
import { pythonTestsEnabled } from '../../integrations/ide/pythonTests.js'
import { DebugTool, type Input as DebugInput } from '../debug/DebugTool.js'
import { TestTool, type Input as TestInput } from '../test/TestTool.js'
import { LAUNCH_TOOL_META } from '../kit/meta/launch.js'

const OPS = ['list', 'inspect', 'debug', 'run', 'test', 'build', 'last'] as const

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.enum(OPS).describe('The launch-profile operation'),
    profile: z.string().optional().describe('The profile id (lp-…) from list; required for inspect, debug, run, test and build'),
    session: z.string().optional().describe('The debugger session for debug (default "main") or for a still-running run (default "launch")'),
    file: z.string().optional().describe('debug: the source file for breakpoints'),
    lines: z
      .array(semanticNumber(z.number().int().positive()))
      .optional()
      .describe('debug: breakpoint lines in file'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: Input['op']
  result: string
  outcome: ToolEffectOutcome
  route?: { tool: 'Debug' | 'Test'; input: Record<string, unknown> }
}

type OwnerTool = 'Debug' | 'Test'
export type Route =
  | { tool: 'Debug'; input: DebugInput; owners: OwnerTool[]; cwd?: string; env?: Record<string, string>; module?: string }
  | { tool: 'Test'; input: TestInput; owners: OwnerTool[] }
export type OpResult = Pick<Output, 'result' | 'outcome' | 'route'> & { details?: Record<string, unknown> }
type Resolution = { refuse: OpResult } | { own: 'run' | 'build' } | { route: Route }

type LastLaunchAction = { at: number; summary: string }

export const lastActions = new OwnerScopedStore<{ last: LastLaunchAction | null }>({
  name: 'launch-last-actions',
  retain: (_state, owner) => parseOwnerKey(owner).sessionId === parseOwnerKey(processMainOwner()).sessionId,
  create: () => ({ last: null }),
})
registerOwnerScopedStore(lastActions)

function profileOps(p: LaunchProfile): string {
  return p.debug ? 'op:"debug" or op:"run"' : p.test || (p.runnerRef && p.kind === 'test')
    ? 'op:"test"' : p.build || (p.runnerRef && p.kind === 'build') ? 'op:"build"' : `op:"${p.kind}"`
}

export function attachCall(p: LaunchProfile): string {
  const a = p.attach!
  return `Debug ${JSON.stringify({ op: 'attach', adapter: a.adapter, ...(a.port !== undefined ? { port: a.port } : {}), ...(a.host !== undefined ? { host: a.host } : {}), ...(a.pid !== undefined ? { pid: a.pid } : {}) })}`
}

export function resolveRequest(p: LaunchProfile, input: Input): Resolution {
  const engineRefusal = operatorRunRefusal(p)
  if (engineRefusal) return { refuse: engineRefusal }
  if (p.attach) {
    return { refuse: input.op === 'debug'
      ? { result: `profile ${p.id} (${p.label}) is an attach configuration — the program is already running, so attach with the Debug tool: ${attachCall(p)}${p.preLaunchTask ? ` (its preLaunchTask '${p.preLaunchTask.label}' is yours to run first)` : ''}`, outcome: 'no-change' }
      : { result: `profile ${p.id} (${p.label}) is an attach configuration — nothing to ${input.op}; attach with the Debug tool: ${attachCall(p)}`, outcome: 'no-change' } }
  }
  const breakpoints = input.file && input.lines?.length ? { file: input.file, lines: input.lines } : undefined
  switch (input.op) {
    case 'debug': {
      const session = input.session ?? 'main'
      if (p.debug) {
        return { route: {
          tool: 'Debug',
          input: {
            op: 'launch', program: p.debug.program, adapter: p.debug.adapter,
            ...(p.debug.args?.length ? { args: p.debug.args } : {}),
            ...(breakpoints ?? { stopOnEntry: true }),
            ...(session !== 'main' ? { session } : {}),
          },
          owners: ['Debug'],
          ...(p.debug.cwd !== undefined ? { cwd: p.debug.cwd } : {}),
          ...(p.debug.env !== undefined ? { env: p.debug.env } : {}),
          ...(p.debug.module !== undefined ? { module: p.debug.module } : {}),
        } }
      }
      if (p.source === 'python-tests' && p.test?.selectionLabel === 'rerun-failed' && p.test.selection.length) {
        return { route: {
          tool: 'Test',
          input: { op: 'debug', node: p.test.selection[0], framework: p.test.framework, ...breakpoints, session },
          owners: ['Test', 'Debug'],
        } }
      }
      if (p.kind === 'test') {
        return { refuse: {
          result: `profile ${p.id} runs a whole test suite — debug one test with Test {"op":"debug","node":"<test id>"} (Test {"op":"discover"} lists the ids), or run the suite with op:"test"`,
          outcome: 'no-change',
        } }
      }
      return { refuse: { result: `profile ${p.id} is a ${p.kind} profile — it has no debug/run payload (use op:"${p.kind}")`, outcome: 'no-change' } }
    }
    case 'run':
      return p.debug ? { own: 'run' } : { refuse: {
        result: `profile ${p.id} is a ${p.kind} profile — it has no debug/run payload (use op:"${p.kind}")`, outcome: 'no-change',
      } }
    case 'test':
      if (p.runnerRef && p.kind === 'test') {
        return { route: { tool: 'Test', input: { op: 'run', profile: p.runnerRef.profileId }, owners: ['Test'] } }
      }
      if (p.test) {
        return { route: {
          tool: 'Test',
          input: p.test.selectionLabel === 'rerun-failed' ? { op: 'rerunFailed' } : { op: 'run', framework: p.test.framework },
          owners: ['Test'],
        } }
      }
      return { refuse: { result: `profile ${p.id} is a ${p.kind} profile — it has no test payload (use ${profileOps(p)})`, outcome: 'no-change' } }
    default:
      return p.build || (p.runnerRef && p.kind === 'build') ? { own: 'build' } : { refuse: {
        result: `profile ${p.id} is a ${p.kind} profile — it has no build payload (use ${profileOps(p)})`, outcome: 'no-change',
      } }
  }
}

export function ownersOf(request: Resolution): OwnerTool[] {
  return 'route' in request ? request.route.owners : 'own' in request && request.own === 'run' ? ['Debug'] : []
}

export function ownerBlocked(name: OwnerTool, context: ToolUseContext): boolean {
  const permissions = context?.getAppState?.()?.toolPermissionContext
  return permissions !== undefined && getDenyRuleForTool(permissions, { name }) !== null
}

export function ownerAvailable(name: OwnerTool, context: ToolUseContext): boolean {
  const tools = context?.options?.tools
  return tools !== undefined ? findToolByName(tools, name) !== undefined : name === 'Debug' ? isDapToolCatalogEnabled() : pythonTestsEnabled()
}

export function ownerRefusal(op: Input['op'], name: OwnerTool, blocked: boolean): string {
  return `Launch ${op} runs through the ${name} tool, which ${blocked ? 'a deny rule blocks' : 'is not available'} in this session — nothing ran. If the task needs ${name}, say so to the user.`
}

function operatorRunRefusal(p: LaunchProfile): { result: string; outcome: ToolEffectOutcome } | null {
  const payload = p.unityHeadless ?? p.blenderHeadless
  if (!payload) return null
  const engine = p.unityHeadless ? 'unity' : 'blender'
  return {
    result:
      `${engine} headless profiles are operator-run in this build — run it yourself:\n` +
      `  ${payload.commandLine}\n` +
      `${payload.note}` +
      (p.unityHeadless && p.kind === 'test'
        ? `\n(after the run, the results XML lands at the path in the command — the Test surfaces read it from there)`
        : ''),
    outcome: 'no-change',
  }
}

export const LaunchTool = listedTool({
  name: 'Launch',
  searchHint: 'list and run the project\'s launch profiles: debug, run, test or build one by id',
  maxResultSizeChars: 60_000,
  async description() {
    return 'Discover launch profiles and run them — debug through Debug, tests through Test'
  },
  async prompt() {
    return `Lists and runs the project's launch profiles: .vscode/launch.json configurations, the detected Python tests and a rerun of their last failures, CMake presets, Godot scenes, package.json, Cargo.toml and go.mod test and build scripts, and Unity and Blender headless recipes (printed, never run). A profile's id (lp-…) follows its content, so a changed source gives a new id. list returns every profile and the skipped launch.json configurations with why; inspect returns a profile's payload, origin, dropped fields and the call it runs as; debug starts it under its debugger in a debugger session that replaces a live session of the same name, with breakpoints from file and lines; run starts it without a debugger, and a program still running after 15 s stays in a debugger session; test runs its tests; build runs its CMake configure and build or the runner's build script; last returns this session's last Launch action. debug and test return the run's own result with the call it ran as.`
  },
  userFacingName: LAUNCH_TOOL_META.userFacingName,
  shouldDefer: true,
  straightQuoteInputs: ['file'],
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: LAUNCH_TOOL_META.isReadOnly,
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.op === 'list' || input.op === 'inspect' || input.op === 'last') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    const approvalNeeded = (message: string) => ({ behavior: 'passthrough' as const, message, decisionReason: { type: 'other' as const, reason: message } })
    const ask = approvalNeeded(`Launch ${input.op}: profile ${input.profile ?? '?'} (executes project code/builds)`)
    const p = input.profile ? await getLaunchProfile(input.profile) : null
    if (!p) return ask
    const request = resolveRequest(p, input)
    const owners = ownersOf(request)
    const blocked = owners.find(name => ownerBlocked(name, context))
    if (blocked) {
      const message = ownerRefusal(input.op, blocked, true)
      return { behavior: 'deny' as const, message, decisionReason: { type: 'other' as const, reason: message } }
    }
    if ('refuse' in request || owners.some(name => !ownerAvailable(name, context))) {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    if ('route' in request) {
      const route = request.route
      const ownerAsk = route.tool === 'Debug'
        ? await DebugTool.checkPermissions(route.input, context)
        : await TestTool.checkPermissions(route.input, context)
      if (ownerAsk.behavior === 'allow') return { behavior: 'allow' as const, updatedInput: input }
      const taskNote = p.preLaunchTask && !('refused' in p.preLaunchTask) ? ` — runs preLaunchTask '${p.preLaunchTask.label}' first: ${p.preLaunchTask.argv.join(' ')}` : ''
      return approvalNeeded(`Launch ${input.op} ${p.id} (${p.label})${taskNote} → ${ownerAsk.message}`)
    }
    if (p.preLaunchTask && !('refused' in p.preLaunchTask)) {
      return approvalNeeded(`${ask.message} — runs preLaunchTask '${p.preLaunchTask.label}' first: ${p.preLaunchTask.argv.join(' ')}`)
    }
    return ask
  },
  async validateInput(input: Input) {
    if ((input.op === 'inspect' || input.op === 'debug' || input.op === 'run' || input.op === 'test' || input.op === 'build') && !input.profile) {
      return { result: false as const, message: `${input.op} requires profile (an lp-… id from op:"list")`, errorCode: 1 }
    }
    if (input.op === 'debug' && (input.file !== undefined || input.lines !== undefined) && (!input.file || !input.lines?.length)) {
      return { result: false as const, message: 'debug breakpoints need file and lines together — pass both, or neither to stop at the program\'s first line', errorCode: 1 }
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
    return result
  },
})

