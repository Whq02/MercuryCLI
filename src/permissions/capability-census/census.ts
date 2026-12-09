
import { baseToolCatalogEntries, getAllBaseTools } from '../../tools/kit/toolList.js'
import { DEFAULT_TOOL_IS_ENABLED, toolMatchesName, type Tool } from '../../tools/kit/tool.js'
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
  }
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
    },
  }
}

export const CENSUS_NO_REASON = 'no reason declared — declare gate/conditions in the tool’s capability contract'

interface CensusGapLine {
  support: 'conditional' | 'unavailable'
  tools: string[]
  reason: string
}

function gapReasonFor(
  row: Pick<ToolCensusRow, 'enabledNow' | 'declared'>,
  flagKind: (env: string) => string | undefined,
  flagOn: (env: string) => boolean,
): string {
  const conditions = row.declared?.conditions ?? []
  const gate = row.declared?.gate
  const parts: string[] = []
  if (!row.enabledNow && gate !== undefined) {
    const kind = flagKind(gate)
    if (kind === 'opt-in') parts.push(`${gate} ${flagOn(gate) ? 'turned on' : 'unset (an opt-in flag)'}`)
    else if (kind !== 'default-on') parts.push(`${gate} off`)
    else if (!flagOn(gate)) parts.push(`${gate} turned off`)
  }
  if (conditions.length > 0) parts.push(`needs ${conditions.join(' · ')}`)
  return parts.length > 0 ? parts.join(' · ') : CENSUS_NO_REASON
}

function isAlwaysEnabled(tool: Tool): boolean {
  return tool.isEnabled === DEFAULT_TOOL_IS_ENABLED
}

export function auditOffCapableTools(
  flagKind: (env: string) => string | undefined = env => getFlagSpec(env)?.kind,
): { undeclared: string[]; reasonlessOff: string[] } {
  const seen = new Map<string, { tool: Tool; alwaysInCatalog: boolean }>()
  for (const entry of baseToolCatalogEntries()) {
    for (const tool of entry.tools) {
      if (tool.name === 'TestingPermission') continue
      seen.set(tool.name, { tool, alwaysInCatalog: entry.alwaysInCatalog })
    }
  }
  for (const tool of supplementalTools()) {
    if (tool.name === 'TestingPermission' || seen.has(tool.name)) continue
    seen.set(tool.name, { tool, alwaysInCatalog: false })
  }
  const undeclared: string[] = []
  const reasonlessOff: string[] = []
  for (const { tool, alwaysInCatalog } of seen.values()) {
    const declared = declaredCapability(tool)
    if (declared === null) {
      undeclared.push(tool.name)
      continue
    }
    if (alwaysInCatalog && isAlwaysEnabled(tool)) continue
    const reason = gapReasonFor({ enabledNow: false, declared }, flagKind, () => false)
    if (reason === CENSUS_NO_REASON || (declared.gate !== undefined && flagKind(declared.gate) === undefined)) {
      reasonlessOff.push(tool.name)
    }
  }
  return { undeclared: undeclared.sort(), reasonlessOff: reasonlessOff.sort() }
}

export function censusGapLines(
  census: ToolCensus,
  flagKind: (env: string) => string | undefined = env => getFlagSpec(env)?.kind,
  flagOn: (env: string) => boolean = flagEnabled,
): CensusGapLine[] {
  const groups = new Map<string, CensusGapLine>()
  for (const row of census.rows) {
    if (row.support !== 'conditional' && row.support !== 'unavailable') continue
    const reason = gapReasonFor(row, flagKind, flagOn)
    const key = `${row.support}|${reason}`
    const line = groups.get(key) ?? { support: row.support, tools: [], reason }
    line.tools.push(row.support === 'conditional' && !row.enabledNow ? `${row.name} (off right now)` : row.name)
    groups.set(key, line)
  }
  return [...groups.values()]
}
