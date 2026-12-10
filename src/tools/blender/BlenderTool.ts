import { z } from 'zod/v4'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { blenderBridgeVerbNames } from '../../integrations/blender-protocol/bridgeProtocol.js'
import { getBlenderToolDescription } from './prompt.js'
import type { ShownPart } from './show.js'
import { BLENDER_TOOL_META } from '../kit/meta/blender.js'
import { BLENDER_TOOL_NAME } from '../kit/names/blender.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.string().describe('Blender operation, from the ops list.'),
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
  shown?: ShownPart[]
}
export const LOCAL_OPS = new Set(['blender_status', 'blender_bridge_install', 'blender_bridge_uninstall'])

export const BlenderTool = listedTool({
  name: BLENDER_TOOL_NAME,
  get searchHint() {
    return 'Blender with no window, or a running one: run Python or a script, render a still, read the scene'
  },
  searchKeywords: ['headless', 'background'],
  maxResultSizeChars: 100_000,
  async description() {
    return 'Run Blender in the background with no window when no bridge answers, or drive a running Blender when one does: run Python or a script, render a still, read the scene and its objects, open a .blend, read the render state and the report tail'
  },
  async prompt() {
    return getBlenderToolDescription()
  },
  userFacingName: BLENDER_TOOL_META.userFacingName,
  shouldDefer: true,
  capability: {
    intents: [
      'inspect a blender scene: objects, render settings, reports',
      'open or verify a blend file in blender (bridge or headless -b)',
      'render a still frame from blender (bridge job or headless -b)',
      'run python with bpy inside blender (bridge or headless -b)',
      'check located blender, embedded python, and mercury bridge status',
    ],
    units: ['3d-scene'],
    class: 'mutation',
    operations: [...blenderBridgeVerbNames(), ...LOCAL_OPS],
    evidence: ['artifact'],
    cancellation: 'cooperative',
    latency: 'interactive',
    gate: 'MERCURY_BLENDER',
    conditions: [
      'a .blend file under the project, or a located Blender (MERCURY_BLENDER_BIN, a blender on PATH, the app bundle, Program Files)',
      'either a running Blender with the mercury_blender_bridge add-on installed and enabled, or a located Blender binary for the headless -b road (one process per call)',
    ],
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: BLENDER_TOOL_META.isReadOnly,
  checkPermissions: listedCheck(BLENDER_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(BLENDER_TOOL_NAME, 'validateInput'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseId: string) {
    if (output.shown !== undefined && output.shown.length > 0) {
      return {
        tool_use_id: toolUseId,
        type: 'tool_result' as const,
        content: [
          { type: 'text' as const, text: output.result },
          ...output.shown.flatMap(part =>
            part.kind === 'note'
              ? [{ type: 'text' as const, text: part.text }]
              : [
                  { type: 'text' as const, text: part.caption },
                  { type: 'image' as const, source: { type: 'base64' as const, media_type: part.mediaType, data: part.base64 } },
                ],
          ),
        ],
      }
    }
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
