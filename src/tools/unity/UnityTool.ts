import { z } from 'zod/v4'
import { listedCheck, listedTool } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { unityBridgeVerbNames } from '../../integrations/unity-protocol/bridgeProtocol.js'
import { getUnityToolDescription } from './prompt.js'
import { UNITY_TOOL_META } from '../kit/meta/unity.js'
import { UNITY_TOOL_NAME } from '../kit/names/unity.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.string().describe('Unity operation, from the ops list.'),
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

export const UnityTool = listedTool({
  name: UNITY_TOOL_NAME,
  get searchHint() {
    return 'Unity editor control (the Mercury bridge): play mode, scenes, hierarchy, console, Test Runner runs'
  },
  maxResultSizeChars: 100_000,
  async description() {
    return 'Drive the running Unity editor: play-mode control, scenes, hierarchy reads, console tail, Test Runner runs'
  },
  async prompt() {
    return getUnityToolDescription()
  },
  userFacingName: UNITY_TOOL_META.userFacingName,
  shouldDefer: true,
  capability: {
    intents: [
      'drive the running unity editor',
      'inspect unity scenes hierarchy and console',
      'control unity play mode and run unity test runner',
    ],
    units: ['game-engine'],
    class: 'mutation',
    operations: [...unityBridgeVerbNames(), 'unity_status', 'unity_bridge_install', 'unity_bridge_uninstall'],
    cancellation: 'cooperative',
    latency: 'interactive',
    gate: 'MERCURY_UNITY',
    conditions: ['a Unity project root (Assets/ and ProjectSettings/)', 'the mercury_unity_bridge package listening on loopback'],
  },
  get inputSchema(): SchemaType {
    return inputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly: UNITY_TOOL_META.isReadOnly,
  checkPermissions: listedCheck(UNITY_TOOL_NAME, 'checkPermissions'),
  validateInput: listedCheck(UNITY_TOOL_NAME, 'validateInput'),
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
