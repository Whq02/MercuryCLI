import { z } from 'zod/v4'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { vulcanLiteMode } from '../../integrations/vulcan/vulcanGates.js'
import { getGodotToolDescription } from './prompt.js'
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

export type SchemaType = ReturnType<typeof inputSchema>
export type Output = {
  op: string
  result: string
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
  checkPermissions: listedCheck(GODOT_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(GODOT_TOOL_NAME, 'validateInput'),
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
