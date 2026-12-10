import { join } from 'node:path'
import { z } from 'zod/v4'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { findGodotProjectRoot } from '../../integrations/lsp/godotLane.js'
import { vulcanLiteMode } from '../../integrations/vulcan/vulcanGates.js'
import { vulcanOp } from '../../integrations/vulcan-optable/optable.generated.js'
import { getGodotToolDescription } from './prompt.js'
import { summarizeBridgeArgs } from '../kit/bridgeText.js'
import { GODOT_TOOL_META } from '../kit/meta/godot.js'
import { GODOT_TOOL_NAME } from '../kit/names/godot.js'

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
export type Input = z.infer<SchemaType>
export type Output = {
  op: string
  result: string
}

export const BRIDGE_FILE_MUTATES = new Set(['import_set', 'refactor_rename_signal', 'refactor_rename_export'])

export function filesNamedBy(root: string, op: string, args: Record<string, unknown> | undefined): string[] {
  const placed = (value: unknown): string[] => (typeof value === 'string' && value.startsWith('res://') ? [join(root, value.slice('res://'.length))] : [])
  if (op === 'import_set') return placed(args?.path).map(asset => `${asset}.import`)
  return args?.dry_run === true ? [] : placed(args?.script)
}

export const GodotTool = listedTool({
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
  userFacingName: GODOT_TOOL_META.userFacingName,
  shouldDefer: true,
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: GODOT_TOOL_META.isReadOnly,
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
