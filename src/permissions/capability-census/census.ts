
import { getAllBaseTools } from '../../tools/kit/toolList.js'
import { toolMatchesName, type Tool } from '../../tools/kit/tool.js'
import { flagEnabled, getFlagSpec } from '../../platform/substrate/flagRegistry.js'
import {
  deriveCapabilityDescriptor,
  type CapabilityCategory,
  type CapabilityRisk,
} from '../capability/manifest.js'
import type { ToolCapability } from '../capability/contract.js'
import { declaredCapability } from '../capability/contract.js'
import { passedOver } from '../../platform/errors/passedOver.js'

export const CENSUS_VERSION = 1

export const CAPABILITY_UNITS = [
  'source-reading',
  'text-mutation',
  'structural-mutation',
  'code-intelligence',
  'debugging',
  'process-execution',
  'persistent-evaluation',
  'service-management',
  'resource-inspection',
  'task-coordination',
  'git-inspection',
  'git-transactions',
  'application-verification',
  'capability-discovery',
  'web-access',
  'memory',
  'operator-io',
  'scheduling',
  'game-engine',
  'browser-drive',
  'pixel-art',
  '3d-scene',
  'desktop-drive',
  'video-generation',
  'prose-rewriting',
] as const

type SupportState = 'available' | 'conditional' | 'degraded' | 'unavailable'

interface ToolCensusRow {
  name: string
  inCatalogNow: boolean
  category: CapabilityCategory
  risk: CapabilityRisk
  readOnlyProbe: boolean | null
  concurrencySafeProbe: boolean | null
  cancellation: 'cancel' | 'block'
  deferred: boolean
  operations: string[] | null
  declared: ToolCapability | null
  units: string[]
  proof: string | null
  enabledNow: boolean
  support: SupportState
}

interface ToolCensus {
  version: number
  rows: ToolCensusRow[]
  summary: {
    tools: number
    bySupport: Record<SupportState, number>
    byClass: { observation: number; mutation: number; execution: number; coordination: number; unclassified: number }
    declared: number
    operations: number
    unitsCovered: string[]
    unclassified: string[]
    withTransactionIntegration: number
    withExecutionIntegration: number
    withResourceOutputs: number
    withProof: number
  }
}

const PROOF_MAP: Record<string, string> = {
  Bash: 'scripts/tools/prove-stream-watchdog.ts',
  Read: 'scripts/project-services/prove-change-anchors.ts',
  Edit: 'scripts/project-services/prove-change-receipts.ts',
  Write: 'scripts/project-services/prove-change-receipts.ts',
  LspRead: 'scripts/lsp/run-all.sh',
  LspRename: 'scripts/lsp/run-all.sh',
  LspMoveSymbol: 'scripts/lsp/run-all.sh',
  LspMoveFile: 'scripts/lsp/run-all.sh',
  LspCodeAction: 'scripts/lsp/run-all.sh',
  LspFormat: 'scripts/lsp/run-all.sh',
  LspRequest: 'scripts/lsp/run-all.sh',
  Inspect: 'scripts/project-services/prove-resource-plane.ts',
  Service: 'scripts/project-services/prove-services.ts',
  Debug: 'scripts/ide/prove-native-debug.ts',
  Test: 'scripts/ide/prove-python-tests.ts',
  Launch: 'scripts/ide/prove-launch-profiles.ts',
  Transaction: 'scripts/ide/prove-closed-loop.ts',
  Structure: 'scripts/builtin-tools/prove-structure-query.ts',
  Git: 'scripts/builtin-tools/prove-git-graph.ts',
  Journey: 'scripts/builtin-tools/prove-journeys.ts',
  ToolSearch: 'scripts/tools/prove-toolsearch-cooccur.ts',
  Crewmate: 'scripts/tools/prove-tool-contracts.ts',
  SendMessage: 'scripts/crew/run-all.sh',
  ResumeCrewmate: 'scripts/crew/run-all.sh',
  Sleep: 'scripts/tools/prove-sleep-tool.ts',
  Godot: 'scripts/vulcan/run-all.sh',
}

function extractOperations(tool: Tool): string[] | null {
  try {
    const schema = tool.inputSchema as Tool['inputSchema'] & {
      shape?: Record<string, unknown> | (() => Record<string, unknown>)
    }
    const shapeRaw = schema?.shape
    const shape = typeof shapeRaw === 'function' ? shapeRaw() : shapeRaw
    let node = shape?.op as
      | { options?: unknown; unwrap?: () => unknown; _def?: { innerType?: unknown } }
      | undefined
    for (let i = 0; i < 4 && node; i++) {
      if (Array.isArray(node.options)) {
        const ops = node.options.filter((o): o is string => typeof o === 'string')
        return ops.length > 0 ? ops : null
      }
      node = (node._def?.innerType ?? node.unwrap?.()) as typeof node
    }
    return null
  } catch (error) {
    passedOver(error)
    return null
  }
}

function probe(fn: ((input: Record<string, never>) => boolean) | undefined): boolean | null {
  if (typeof fn !== 'function') return null
  try {
    return fn({} as Record<string, never>) === true
  } catch (error) {
    passedOver(error)
    return null
  }
}

function liveSupport(declared: ToolCapability | null, enabledNow: boolean): SupportState {
  if (enabledNow) {
    return declared?.conditions?.length ? 'conditional' : 'available'
  }
  return 'conditional'
}

function unitsFor(declared: ToolCapability | null): string[] {
  if (declared?.units && declared.units.length > 0) return [...declared.units]
  return ['unclassified']
}

function buildToolCensusRow(tool: Tool, inCatalogNow: boolean): ToolCensusRow {
  const descriptor = deriveCapabilityDescriptor(tool)
  const declared = declaredCapability(tool)
  let enabledNow = false
  try {
    enabledNow = inCatalogNow && tool.isEnabled()
  } catch {
    enabledNow = false
  }
  return {
    name: tool.name,
    inCatalogNow,
    category: descriptor.category,
    risk: descriptor.risk,
    readOnlyProbe: probe(tool.isReadOnly),
    concurrencySafeProbe: probe(tool.isConcurrencySafe),
    cancellation: tool.interruptBehavior?.() ?? 'block',
    deferred: tool.shouldDefer === true,
    operations: declared?.operations ? [...declared.operations] : extractOperations(tool),
    declared,
    units: unitsFor(declared),
    proof: declared?.proof ?? PROOF_MAP[tool.name] ?? null,
    enabledNow,
    support: inCatalogNow ? liveSupport(declared, enabledNow) : 'unavailable',
  }
}

function supplementalTools(): Tool[] {
  const loaders: Array<() => Tool> = [
    () => require('../../tools/glob/GlobTool.js').GlobTool,
    () => require('../../tools/grep/GrepTool.js').GrepTool,
    () => require('../../tools/debug/DebugTool.js').DebugTool,
    () => require('../../tools/task-create/TaskCreateTool.js').TaskCreateTool,
    () => require('../../tools/task-get/TaskGetTool.js').TaskGetTool,
    () => require('../../tools/task-update/TaskUpdateTool.js').TaskUpdateTool,
    () => require('../../tools/task-list/TaskListTool.js').TaskListTool,
    () => require('../../tools/godot/GodotTool.js').GodotTool,
    () => require('../../tools/aseprite/AsepriteTool.js').AsepriteTool,
    () => require('../../tools/computer/ComputerTool.js').ComputerTool,
    () => require('../../tools/video/VideoTool.js').VideoTool,
    () => require('../../tools/copyedit/CopyeditTool.js').CopyeditTool,
    () => require('../../tools/tool-search/ToolSearchTool.js').ToolSearchTool,
    () => require('../../tools/memory/MemoryTools.js').RetainTool,
    () => require('../../tools/memory/MemoryTools.js').RecallTool,
    () => require('../../tools/memory/MemoryTools.js').ReflectTool,
    () => require('../../tools/memory/MemoryTools.js').CorrectTool,
    () => require('../../tools/journal/JournalTool.js').JournalTool,
    () => require('../../tools/powershell/PowerShellTool.js').PowerShellTool,
    () => require('../../tools/jev-eval/JevEvalTool.js').JevEvalTool,
    () => require('../../tools/ask-advisor/AskAdvisorTool.js').AskAdvisorTool,
    () => require('../../crew/board/seam.js').swarmCensusTool(),
  ]
  const out: Tool[] = []
  for (const load of loaders) {
    try {
      const tool = load()
      if (tool && typeof tool.name === 'string') out.push(tool)
    } catch (error) {
      passedOver(error)
    }
  }
  return out
}

export function buildToolCensus(): ToolCensus {
  const catalog = getAllBaseTools().filter(t => t.name !== 'TestingPermission')
  const rows = [
    ...catalog.map(t => buildToolCensusRow(t, true)),
    ...supplementalTools()
      .filter(s => !catalog.some(t => toolMatchesName(t, s.name)))
      .map(t => buildToolCensusRow(t, false)),
  ].sort((a, b) => a.name.localeCompare(b.name))

  const bySupport: Record<SupportState, number> = {
    available: 0,
    conditional: 0,
    degraded: 0,
    unavailable: 0,
  }
  const byClass = { observation: 0, mutation: 0, execution: 0, coordination: 0, unclassified: 0 }
  const unitsCovered = new Set<string>()
  const unclassified: string[] = []
  let declared = 0
  let operations = 0
  let withTransactionIntegration = 0
  let withExecutionIntegration = 0
  let withResourceOutputs = 0
  let withProof = 0

  for (const row of rows) {
    bySupport[row.support]++
    const cls = row.declared?.class ?? (row.readOnlyProbe === true ? 'observation' : null)
    if (cls && cls in byClass) byClass[cls as keyof typeof byClass]++
    else byClass.unclassified++
    for (const u of row.units) {
      if (u === 'unclassified') unclassified.push(row.name)
      else unitsCovered.add(u)
    }
    if (row.declared) declared++
    operations += row.operations?.length ?? 1
    if (row.declared?.transaction) withTransactionIntegration++
    if (row.declared?.execution) withExecutionIntegration++
    if (row.declared?.resources?.length) withResourceOutputs++
    if (row.proof) withProof++
  }

  return {
    version: CENSUS_VERSION,
    rows,
    summary: {
      tools: rows.length,
      bySupport,
      byClass,
      declared,
      operations,
      unitsCovered: [...unitsCovered].sort(),
      unclassified: [...new Set(unclassified)].sort(),
      withTransactionIntegration,
      withExecutionIntegration,
      withResourceOutputs,
      withProof,
    },
  }
}

export const CENSUS_NO_REASON = 'no reason declared — declare gate/conditions in the tool’s capability contract'

interface CensusGapLine {
  support: 'conditional' | 'unavailable'
  tools: string[]
  reason: string
}

export function censusGapLines(
  census: ToolCensus,
  flagKind: (env: string) => string | undefined = env => getFlagSpec(env)?.kind,
  flagOn: (env: string) => boolean = flagEnabled,
): CensusGapLine[] {
  const groups = new Map<string, CensusGapLine>()
  for (const row of census.rows) {
    if (row.support !== 'conditional' && row.support !== 'unavailable') continue
    const conditions = row.declared?.conditions ?? []
    const gate = row.declared?.gate
    const parts: string[] = []
    if (row.support === 'unavailable' && gate !== undefined) {
      const kind = flagKind(gate)
      if (kind === 'opt-in') parts.push(`${gate} ${flagOn(gate) ? 'turned on' : 'unset (an opt-in flag)'}`)
      else if (kind !== 'default-on') parts.push(`${gate} off`)
      else if (!flagOn(gate)) parts.push(`${gate} turned off`)
    }
    if (conditions.length > 0) parts.push(`needs ${conditions.join(' · ')}`)
    const reason = parts.length > 0 ? parts.join(' · ') : CENSUS_NO_REASON
    const key = `${row.support}|${reason}`
    const line = groups.get(key) ?? { support: row.support, tools: [], reason }
    line.tools.push(row.support === 'conditional' && !row.enabledNow ? `${row.name} (off right now)` : row.name)
    groups.set(key, line)
  }
  return [...groups.values()]
}

interface StableCensusRow {
  name: string
  category: CapabilityCategory
  risk: CapabilityRisk
  cancellation: 'cancel' | 'block'
  deferred: boolean
  operations: string[] | null
  units: string[]
  proof: string | null
  declared: ToolCapability | null
}

export function stableCensus(census: ToolCensus): StableCensusRow[] {
  return census.rows.map(r => ({
    name: r.name,
    category: r.category,
    risk: r.risk,
    cancellation: r.cancellation,
    deferred: r.deferred,
    operations: r.operations,
    units: r.units,
    proof: r.proof,
    declared: r.declared,
  }))
}
