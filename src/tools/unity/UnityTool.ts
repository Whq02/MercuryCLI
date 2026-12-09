import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { z } from 'zod/v4'
import { buildTool } from '../kit/tool.js'
import { LeaseRefusedError } from '../../crew/leases/door.js'
import { leaseDenialForWrite } from '../../permissions/rules/filesystem.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { persistTestRun } from '../../integrations/ide/pythonTests.js'
import { findUnityProjectRoot } from '../../integrations/unity-protocol/unityProject.js'
import { unityTestResultsPath } from '../../integrations/unity-protocol/unityProject.js'
import { parseUnityTestResults, unityRunToRecord } from '../../integrations/ide/unityTests.js'
import { getUnityBridgeClient, unityBridgeHint } from '../../integrations/unity/bridgeClient.js'
import { unityBridgeVerb, unityBridgeVerbNames } from '../../integrations/unity-protocol/bridgeProtocol.js'
import { unityBridgePort } from '../../integrations/unity-protocol/bridgeGates.js'
import { UNITY_TOOL_NAME, getUnityToolDescription } from './prompt.js'
import {
  formatBridgeResult,
  renderBridgeToolResultMessage,
  renderBridgeToolUseErrorMessage,
  renderBridgeToolUseMessage,
  summarizeBridgeArgs,
} from '../kit/bridgeToolRows.js'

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
type Input = z.infer<SchemaType>
type Output = {
  op: string
  result: string
}

const LOCAL_OPS = new Set(['unity_status', 'unity_bridge_install', 'unity_bridge_uninstall'])
const LOCAL_MUTATES = new Set(['unity_bridge_install', 'unity_bridge_uninstall'])

let pendingBridgeRun: { mode: 'EditMode' | 'PlayMode'; selection: string } | null = null

async function persistBridgeRunRecord(data: unknown): Promise<string | null> {
  const root = findUnityProjectRoot()
  if (!root) return null
  const resultsPath = (data as { resultsPath?: unknown } | null)?.resultsPath
  if (typeof resultsPath !== 'string' || resultsPath.length === 0) return null
  let xml: string
  try {
    xml = readFileSync(resultsPath, 'utf8')
  } catch {
    return `test_run_finished: results file unreadable at ${resultsPath} — no store record written`
  }
  const parsed = parseUnityTestResults(xml)
  if (parsed.state !== 'ok') {
    return `test_run_finished: ${parsed.reason} — no store record written`
  }
  const memo = pendingBridgeRun
  pendingBridgeRun = null
  const mode =
    memo?.mode ?? (path.basename(resultsPath).startsWith('playmode') ? 'PlayMode' : 'EditMode')
  const record = unityRunToRecord(parsed, {
    root,
    mode,
    resultsPath,
    selection: memo?.selection ?? 'bridge-run (selection not recorded)',
  })
  await persistTestRun(root, record)
  return `test-run record ${record.id} persisted to the .mercury/test-runs store (framework unity)`
}

async function runLocalOp(op: string): Promise<string> {
  const installer = await import('../../integrations/unity/bridgeInstaller.js')
  const root = findUnityProjectRoot()
  if (!root) {
    return `no Unity project (Assets/ + ProjectSettings/) found from the working directory — open/cd into one first`
  }
  switch (op) {
    case 'unity_status':
      return installer.describeUnityBridgeStatus(root)
    case 'unity_bridge_install':
      return installer.applyUnityBridgeInstall(root)
    case 'unity_bridge_uninstall':
      return installer.applyUnityBridgeUninstall(root)
    default:
      return `unknown local op ${op}`
  }
}

async function runOp(input: Input): Promise<string> {
  if (LOCAL_OPS.has(input.op)) return runLocalOp(input.op)
  const spec = unityBridgeVerb(input.op)
  if (!spec) {
    return `unknown op "${input.op}" — the wire verbs: ${unityBridgeVerbNames().join(', ')}; local: unity_status, unity_bridge_install, unity_bridge_uninstall (the tool description carries the full catalog)`
  }
  const client = getUnityBridgeClient()
  if (!client) {
    return `the Unity bridge is not available here (flag off or no Unity project from cwd) — op:"unity_status" explains`
  }
  let args = input.args
  if (input.op === 'tests_run' && (!args || typeof args.resultsPath !== 'string')) {
    const root = findUnityProjectRoot()
    const mode = args?.mode === 'PlayMode' ? 'PlayMode' : 'EditMode'
    if (root) args = { ...(args ?? {}), resultsPath: unityTestResultsPath(root, mode) }
  }
  const r = await client.request(input.op, args, 30_000)
  if (input.op === 'tests_run' && r.ok) {
    const names = Array.isArray(args?.testNames)
      ? (args.testNames as unknown[]).filter((s): s is string => typeof s === 'string')
      : []
    const groups = Array.isArray(args?.groupNames)
      ? (args.groupNames as unknown[]).filter((s): s is string => typeof s === 'string')
      : []
    pendingBridgeRun = {
      mode: args?.mode === 'PlayMode' ? 'PlayMode' : 'EditMode',
      selection: names.length > 0 ? `nodes:${names.join(';')}` : groups.length > 0 ? `nodes:${groups.join(';')}` : 'all',
    }
  }
  let text: string
  if (r.ok) {
    text = formatBridgeResult(r.result)
  } else {
    text = `${input.op} failed: [${r.error.code}] ${r.error.message}${r.error.hint ? `\nhint: ${r.error.hint}` : ''}`
  }
  const events = client.drainEvents()
  if (events.length > 0) {
    const shown = events.slice(-8)
    text += `\n\nevents (${events.length}):\n` + shown.map(e => `· ${e.event}: ${formatBridgeResult(e.data).slice(0, 200)}`).join('\n')
    for (const e of events) {
      if (e.event === 'test_run_finished') {
        const note = await persistBridgeRunRecord(e.data)
        if (note) text += `\n${note}`
      }
    }
  }
  return text
}

export const UnityTool = buildTool({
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
  userFacingName: () => 'Unity',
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
  isReadOnly(input: Input) {
    return unityBridgeVerb(input.op)?.cls === 'read' || input.op === 'unity_status'
  },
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
  async call(input: Input) {
    let result: string
    try {
      result = await runOp(input)
    } catch (err) {
      if (err instanceof LeaseRefusedError) throw err
      result = `${input.op} failed: ${(err as Error).message}\nhint: ${unityBridgeHint(unityBridgePort())}`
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
