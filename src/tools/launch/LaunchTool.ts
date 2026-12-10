import { z } from 'zod/v4'
import type { ToolEffectOutcome } from '../kit/tool.js'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { processMainOwner } from '../../engine/run-owner/resolveOwner.js'
import { parseOwnerKey } from '../../engine/run-owner/ownerKey.js'
import { registerOwnerScopedStore } from '../../engine/run-owner/ownerLifecycle.js'
import { OwnerScopedStore } from '../../engine/run-owner/ownerScopedStore.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { semanticNumber } from '../kit/semanticNumber.js'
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

type LastLaunchAction = { at: number; summary: string }

export const lastActions = new OwnerScopedStore<{ last: LastLaunchAction | null }>({
  name: 'launch-last-actions',
  retain: (_state, owner) => parseOwnerKey(owner).sessionId === parseOwnerKey(processMainOwner()).sessionId,
  create: () => ({ last: null }),
})
registerOwnerScopedStore(lastActions)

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
  checkPermissions: listedCheck('Launch', 'checkPermissions'),
  validateInput: listedCheck('Launch', 'validateInput'),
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

