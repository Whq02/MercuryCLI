import * as path from 'node:path'
import { z } from 'zod/v4'
import { listedTool } from '../kit/listedTool.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { findUnityProjectRoot } from '../../integrations/unity-protocol/unityProject.js'
import { unityBridgeVerb, unityBridgeVerbNames } from '../../integrations/unity-protocol/bridgeProtocol.js'
import { getUnityToolDescription } from './prompt.js'
import { summarizeBridgeArgs } from '../kit/bridgeText.js'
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

type SchemaType = ReturnType<typeof inputSchema>
export type Input = z.infer<SchemaType>
export type Output = {
  op: string
  result: string
}
const LOCAL_MUTATES = new Set(['unity_bridge_install', 'unity_bridge_uninstall'])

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
  async checkPermissions(input: Input) {
    if (LOCAL_MUTATES.has(input.op)) {
      const root = findUnityProjectRoot()
      const leased = root ? leaseDenialForWrite([path.join(root, 'Packages', 'com.mercury.unity-bridge', path.sep), path.join(root, 'ProjectSettings', 'MercuryUnityBridge.json'), path.join(root, 'Library', 'mercury-unity-bridge-token')]) : null
      if (leased !== null) return leased
      return {
        behavior: 'ask' as const,
        message:
          input.op === 'unity_bridge_install'
            ? `Unity mutate: ${input.op} — writes the bridge package into Packages/com.mercury.unity-bridge/, the token file, and the port-alignment file`
            : `Unity mutate: ${input.op} — removes the bridge package, token, and port-alignment file from the project`,
      }
    }
    const spec = unityBridgeVerb(input.op)
    if (!spec || spec.cls === 'read') {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    if (spec.cls === 'exec') {
      return {
        behavior: 'ask' as const,
        message: `Unity exec: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} — ${
          input.op === 'tests_run'
            ? 'runs tests in the editor (results land at the .mercury results door)'
            : 'changes the editor play state (a domain reload drops + reconnects the bridge by design)'
        }`,
      }
    }
    return {
      behavior: 'ask' as const,
      message: `Unity mutate: ${input.op}${summarizeBridgeArgs(input.args) ? ` (${summarizeBridgeArgs(input.args)})` : ''} switches the open scene (no undo step; refuses with SCENE_DIRTY if there are unsaved changes)`,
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
