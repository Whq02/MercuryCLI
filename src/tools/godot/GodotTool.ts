import type { UUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod/v4'
import { LeaseRefusedError, assertLeaseAllowsWrite } from '../../crew/leases/door.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { buildTool, type ToolUseContext } from '../kit/tool.js'
import type { AssistantMessage } from '../../engine/message-shapes/message.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { findGodotProjectRoot } from '../../integrations/lsp/godotLane.js'
import type { ChangeRecordRoad } from '../../integrations/vulcan/addonInstaller.js'
import { resolveVulcanClient, type VulcanResult } from '../../integrations/vulcan/vulcanClient.js'
import { fileHistoryEnabled, fileHistoryTrackEdit } from '../engines/change-transaction/fileHistory.js'
import { vulcanLiteMode } from '../../integrations/vulcan/vulcanGates.js'
import { VULCAN_STEP_WALL_MS_PER_FRAME, vulcanOp, vulcanCategories } from '../../integrations/vulcan-optable/optable.generated.js'
import { GODOT_TOOL_NAME, getGodotToolDescription } from './prompt.js'
import {
  formatBridgeResult,
  renderBridgeToolResultMessage,
  renderBridgeToolUseErrorMessage,
  renderBridgeToolUseMessage,
  summarizeBridgeArgs,
} from '../kit/bridgeToolRows.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.string().describe('Godot operation, from the ops list.'),
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('The operation\'s arguments.'),
  }),
)

type SchemaType = ReturnType<typeof inputSchema>
type Input = z.infer<SchemaType>
type Output = {
  op: string
  result: string
}

const UNREACHABLE_CODES = new Set(['HANDSHAKE_CLOSED', 'CONNECTION_LOST', 'CLIENT_CLOSED'])

const BRIDGE_FILE_MUTATES = new Set(['import_set', 'refactor_rename_signal', 'refactor_rename_export'])

function filesNamedBy(root: string, op: string, args: Record<string, unknown> | undefined): string[] {
  const placed = (value: unknown): string[] => (typeof value === 'string' && value.startsWith('res://') ? [join(root, value.slice('res://'.length))] : [])
  if (op === 'import_set') return placed(args?.path).map(asset => `${asset}.import`)
  return args?.dry_run === true ? [] : placed(args?.script)
}

function changeRecordRoad(context: ToolUseContext, parentMessage: AssistantMessage): ChangeRecordRoad {
  return {
    before: async file => {
      if (fileHistoryEnabled()) {
        await fileHistoryTrackEdit(context.updateFileHistoryState, file, parentMessage.uuid as UUID)
      }
    },
  }
}

async function staticCapsuleAnswer(input: Input): Promise<string> {
  const root = findGodotProjectRoot()
  if (!root) return `no project.godot found from the working directory — open/cd into a Godot project first`
  const [{ staticGodotCapsule }, { vulcanEditorPresence }] = await Promise.all([
    import('../../integrations/vulcan/godotCapsule.js'),
    import('../../integrations/vulcan/addonInstaller.js'),
  ])
  return formatBridgeResult(staticGodotCapsule(root, input.args?.budget, await vulcanEditorPresence(root)))
}

async function runLocalOp(
  op: string,
  args: Record<string, unknown> | undefined,
  context: ToolUseContext,
  parentMessage: AssistantMessage,
): Promise<string> {
  const installer = await import('../../integrations/vulcan/addonInstaller.js')
  const root = findGodotProjectRoot()
  if (!root) {
    return `no project.godot found from the working directory — open/cd into a Godot project first`
  }
  const { ENGINE_OPS, runEngineOp } = await import('../../integrations/vulcan/engine/ops.js')
  if (ENGINE_OPS.has(op)) {
    const { projectLeaseHolder } = await import('../../crew/leases/door.js')
    return runEngineOp(op, args, root, projectLeaseHolder(context.agentId))
  }
  switch (op) {
    case 'vulcan_status':
      return installer.describeVulcanStatus(root, args?.instance)
    case 'vulcan_install':
      return installer.applyVulcanInstall(root, changeRecordRoad(context, parentMessage), { instance: args?.instance })
    case 'vulcan_uninstall':
      return installer.applyVulcanUninstall(root, changeRecordRoad(context, parentMessage))
    case 'project_refresh_classes': {
      const { runProjectRefreshClasses } = await import('../../integrations/vulcan/classCache.js')
      return formatBridgeResult(await runProjectRefreshClasses(root, installer.vulcanInstallStatus(root), args?.instance))
    }
    default:
      return `unknown local op ${op}`
  }
}

async function classCacheHint(args: Record<string, unknown> | undefined): Promise<string> {
  const root = findGodotProjectRoot()
  if (!root) return ''
  const { classCacheReport, classCacheUnreadableNote } = await import('../../integrations/vulcan/classCache.js')
  const report = classCacheReport(root, 10)
  const lines: string[] = []
  if (report.state !== 'fresh') {
    const pathArg = typeof args?.path === 'string' ? args.path : undefined
    const own = pathArg ? report.stale.find(s => s.path === pathArg) : undefined
    lines.push(`class cache: ${report.hint}${own ? ` (this script's ${own.class}: ${own.reason})` : ''}`)
  }
  const unreadable = classCacheUnreadableNote(report.unreadable)
  if (unreadable) lines.push(`class cache: ${unreadable}`)
  return lines.length > 0 ? `\n${lines.join('\n')}` : ''
}

export function vulcanDeclaredBudgetMs(op: string, args: Record<string, unknown> | undefined): number {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0)
  const declared = (a: Record<string, unknown> | undefined): number =>
    num(a?.duration_ms) +
    num(a?.settle_ms) +
    num(a?.attach_timeout_ms) +
    num(a?.timeout_ms) +
    num(a?.ms) +
    num(a?.wait_ms) +
    num(a?.step_ms) +
    (num(a?.frames) + num(a?.step_frames)) * VULCAN_STEP_WALL_MS_PER_FRAME
  let total = declared(args)
  if (op === 'input_sequence' && Array.isArray(args?.steps)) {
    for (const step of args.steps as unknown[]) {
      if (step && typeof step === 'object') total += declared(step as Record<string, unknown>)
    }
  }
  return total
}

async function runOp(input: Input, context: ToolUseContext, parentMessage: AssistantMessage): Promise<string> {
  const spec = vulcanOp(input.op)
  if (!spec) {
    return `unknown op "${input.op}" — categories: ${vulcanCategories().join(', ')} (the tool description carries the full catalog)`
  }
  if (vulcanLiteMode() && !spec.lite && spec.category !== 'frontier') {
    return `op "${input.op}" is outside the lite subset (MERCURY_GODOT_TOOLS_LITE is on) — use a core op, or unset the lite flag for the full surface`
  }
  if (spec.side === 'mercury') return runLocalOp(input.op, input.args, context, parentMessage)

  const resolved = resolveVulcanClient(undefined, input.args?.instance)
  if (!resolved.ok) {
    if (resolved.reason === 'unreadable') return resolved.message
    if (input.op === 'project_capsule' && input.args?.instance === undefined) return staticCapsuleAnswer(input)
    return `no unique Godot instance is available for this call — op:"vulcan_status" lists instances; pass args.instance with an id or role. The operator's editor is never selected implicitly`
  }
  const client = resolved.client
  const baseMs = input.op === 'playtest_run' ? 120_000 : 30_000
  const { instance: _instance, ...wireArgs } = input.args ?? {}
  const r: VulcanResult = await client.request(input.op, wireArgs, baseMs + vulcanDeclaredBudgetMs(input.op, input.args))
  if (!r.ok && input.op === 'project_capsule' && UNREACHABLE_CODES.has(r.error.code)) {
    return staticCapsuleAnswer(input)
  }
  let text: string
  if (r.ok) {
    text = formatBridgeResult(r.result)
  } else {
    text = `${input.op} failed: [${r.error.code}] ${r.error.message}${r.error.hint ? `\nhint: ${r.error.hint}` : ''}`
  }
  if (r.instance) text += `\ninstance: ${formatBridgeResult(r.instance)}`
  if (r.via) text += `\nvia: ${formatBridgeResult(r.via)}`
  if (input.op === 'script_validate') text += await classCacheHint(input.args)
  const events = client.drainEvents()
  if (events.length > 0) {
    const shown = events.slice(-8)
    text += `\n\nevents (${events.length}):\n` + shown.map(e => `· ${e.event}: ${formatBridgeResult(e.data).slice(0, 200)}`).join('\n')
  }
  return text
}

export const GodotTool = buildTool({
  name: GODOT_TOOL_NAME,
  get searchHint() {
    return (
      'Godot editor control (VULCAN): scenes, nodes, scripts, resources, animation, physics, audio, tilemap, shaders, play-test, runtime inspection, input simulation, profiling, export' +
      (vulcanLiteMode() ? ' (lite subset)' : '')
    )
  },
  maxResultSizeChars: 100_000,
  async description() {
    return 'Drive the running Godot editor: scene/node/resource editing (undoable), play-testing, runtime inspection, input simulation'
  },
  async prompt() {
    return getGodotToolDescription()
  },
  userFacingName: () => 'Godot',
  shouldDefer: true,
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly(input: Input) {
    return vulcanOp(input.op)?.cls === 'read'
  },
  async checkPermissions(input: Input) {
    const spec = vulcanOp(input.op)
    if (!spec || spec.cls === 'read') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    if (input.op === 'project_refresh_classes') {
      return {
        behavior: 'ask' as const,
        message: `Godot exec: project_refresh_classes — rebuilds the class cache: the editor's rescan over the bridge when one is up, else runs godot --headless --import --path <project> (bounded, no editor running)`,
      }
    }
    if (spec.side === 'mercury') {
      const { engineOpPermissionMessage } = await import('../../integrations/vulcan/engine/ops.js')
      const message = engineOpPermissionMessage(input.op, input.args)
      if (message) return { behavior: 'ask' as const, message }
    }
    if (spec.cls === 'exec') {
      return {
        behavior: 'ask' as const,
        message: `Godot exec: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} — runs code / drives input in the ${input.op.startsWith('runtime_') || input.op.startsWith('input_') ? 'running game' : 'editor'}`,
      }
    }
    if (input.op === 'vulcan_install' || input.op === 'vulcan_uninstall') {
      const root = findGodotProjectRoot()
      const { vulcanInstallerWrites } = await import('../../integrations/vulcan/addonInstaller.js')
      const leased = root ? leaseDenialForWrite(vulcanInstallerWrites(root, input.op === 'vulcan_uninstall')) : null
      if (leased !== null) return leased
      return {
        behavior: 'ask' as const,
        message: `Godot mutate: ${input.op} — writes addons/mercury_vulcan/ and project.godot rows (each row receipted; no editor undo step)${input.op === 'vulcan_install' ? '; with a bridge already up it reloads the editor plugin' : ''}`,
      }
    }
    if (BRIDGE_FILE_MUTATES.has(input.op)) {
      const root = findGodotProjectRoot()
      const leased = root ? leaseDenialForWrite(filesNamedBy(root, input.op, input.args)) : null
      if (leased !== null) return leased
      return {
        behavior: 'ask' as const,
        message: `Godot mutate: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} — writes project files; the receipt lists previous values (no editor undo step)`,
      }
    }
    return {
      behavior: 'ask' as const,
      message: `Godot mutate: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} — one undo step in the editor (Ctrl+Z reverts)`,
    }
  },
  async validateInput(input: Input) {
    if (!input.op || input.op.trim().length === 0) {
      return { result: false as const, message: 'op is required', errorCode: 1 }
    }
    return { result: true as const }
  },
  async call(input: Input, context: ToolUseContext, _canUseTool, parentMessage: AssistantMessage) {
    const root = BRIDGE_FILE_MUTATES.has(input.op) ? findGodotProjectRoot() : null
    if (root) assertLeaseAllowsWrite(root, filesNamedBy(root, input.op, input.args))
    let result: string
    try {
      result = await runOp(input, context, parentMessage)
    } catch (err) {
      if (err instanceof LeaseRefusedError) throw err
      result = `${input.op} failed: ${(err as Error).message}\nhint: op:"vulcan_status" lists available instances; name the intended instance explicitly`
    }
    const output: Output = { op: input.op, result }
    return { data: output }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    return {
      tool_use_id: toolUseId,
      type: 'tool_result' as const,
      content: output.result,
    }
  },
  renderToolUseMessage: renderBridgeToolUseMessage,
  renderToolUseErrorMessage: renderBridgeToolUseErrorMessage,
  renderToolResultMessage: renderBridgeToolResultMessage,
  extractSearchText({ result }) {
    return result ?? ''
  },
})
