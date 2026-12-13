import type { Tool } from '../kit/tool.js'
import { expandLspFamily } from '../../integrations/lsp-family/toolFamily.js'
import { discoverRunnerProfiles, hasPythonSignal } from '../../integrations/ide/projectRunners.js'
import type { Message } from '../../engine/message-shapes/message.js'
import { deferralWireFormFor, type DeferralWireForm } from '../../models/roads/deferralWire.js'
import { qualifiedIdSpaceOf } from '../../models/roads/idSpaces.js'
import { localPromptProfileApplies } from '../../models/roads/localPromptProfile.js'
import { isUnattendedRun } from '../../engine/posture/runtimePosture.js'
import { TOOL_SEARCH_TOOL_NAME } from '../kit/names/toolSearch.js'
import {
  isSaturnExemptEnabled,
  SATURN_EXEMPT_TOOL,
} from '../schedule-wakeup/saturnExempt.js'

export { TOOL_SEARCH_TOOL_NAME }

function isMcpToolLike(tool: Tool): boolean {
  return 'isMcp' in tool && tool.isMcp === true
}

export function isDeferredTool(tool: Tool, permissionMode?: string): boolean {
  void permissionMode
  if (tool.alwaysLoad) return false
  if (isMcpToolLike(tool)) return true
  if (tool.name === TOOL_SEARCH_TOOL_NAME) return false
  if (tool.name === 'Test' && (discoverRunnerProfiles().profiles.some(profile => profile.kind === 'test') || hasPythonSignal())) return false
  if (tool.name === SATURN_EXEMPT_TOOL && isSaturnExemptEnabled()) return false
  return Boolean(tool.shouldDefer)
}

function onCloudRoute(model: string | undefined): boolean {
  if (model === undefined || model.trim() === '') return false
  return qualifiedIdSpaceOf(model)?.route !== 'local'
}

function loadsInFullFor(tool: Tool, model: string | undefined): boolean {
  return tool.loadInFullOnCloud === true && onCloudRoute(model)
}

const ECONOMY_DEFERRED: ReadonlySet<string> = new Set(['Crewmate', 'Skill', 'Test', 'LspRead', 'AstSearch'])

function isEconomyDeferred(tool: Pick<Tool, 'name'>): boolean {
  return ECONOMY_DEFERRED.has(tool.name)
}

function defersOnCloudFor(tool: Tool, model: string | undefined): boolean {
  return isEconomyDeferred(tool) && onCloudRoute(model)
}

const LOCAL_CORE: ReadonlySet<string> = new Set(['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'Glob', 'Grep', TOOL_SEARCH_TOOL_NAME, 'StructuredOutput'])

function defersOnLocalFor(tool: Pick<Tool, 'name' | 'alwaysLoad'>, model: string | undefined): boolean {
  if (LOCAL_CORE.has(tool.name) || tool.alwaysLoad === true) return false
  if (tool.name === SATURN_EXEMPT_TOOL && isSaturnExemptEnabled()) return false
  return localPromptProfileApplies(model)
}

type HistoryMarks = { model: string | undefined; length: number; marks: ReadonlyMap<string, boolean> | null; carried: ReadonlySet<string> }
const marksByHistory = new WeakMap<readonly Message[], HistoryMarks>()

function historyMarks(messages: readonly Message[], model: string | undefined): HistoryMarks {
  const cached = marksByHistory.get(messages)
  if (cached !== undefined && cached.model === model && cached.length === messages.length) return cached
  let marks: Map<string, boolean> | null = null
  const carried = new Set<string>()
  let first: string | null = null
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!
    if (first === null && (message.type === 'assistant' || (message.type === 'user' && message.isMeta !== true))) first = message.uuid
    if (message.type === 'system' && (message as { subtype?: string }).subtype === 'compact_boundary') {
      const names = (message as { compactMetadata?: { preCompactDiscoveredTools?: unknown } }).compactMetadata?.preCompactDiscoveredTools
      if (Array.isArray(names)) for (const name of names) if (typeof name === 'string') carried.add(name)
      continue
    }
    if (model === undefined || message.type !== 'attachment' || message.attachment.type !== 'bound_prefix') continue
    const record = message.attachment
    if (!record.boundKey.endsWith(`|${first ?? 'empty'}|${model}`)) continue
    marks = new Map(record.roster.flatMap(item => {
      const family = expandLspFamily(item.name)
      return family.map(name => [name, record.rosterEnabled && (family.length > 1 && name !== 'LspRead' ? true : item.deferred)] as const)
    }))
  }
  const computed = { model, length: messages.length, marks, carried }
  marksByHistory.set(messages, computed)
  return computed
}

export function deferredAtStart(tool: Tool, model: string | undefined, form: DeferralWireForm | undefined, permissionMode?: string): boolean {
  if (form === 'text-late') return false
  return (isDeferredTool(tool, permissionMode) && !loadsInFullFor(tool, model)) || defersOnCloudFor(tool, model) || defersOnLocalFor(tool, model)
}

export function isDeferredToolFor(tool: Tool, model: string | undefined, permissionMode?: string, messages: readonly Message[] = []): boolean {
  const history = messages.length > 0 ? historyMarks(messages, model) : undefined
  const recorded = history?.marks?.get(tool.name)
  if (recorded !== undefined) return recorded
  const form = model === undefined ? undefined : deferralWireFormFor(model).form
  if (history?.carried.has(tool.name) && form !== 'gemini-native') return false
  if (form === 'text-late' && history?.marks) return true
  return deferredAtStart(tool, model, form, permissionMode)
}

const ANNOUNCEMENT_LINE_HINT_LIMIT = 100

const ANNOUNCED_WITH_PURPOSE: ReadonlySet<string> = new Set([...ECONOMY_DEFERRED, 'Eval', 'ChangeSet'])

export function formatDeferredToolLine(tool: Tool, unattended: boolean = false, model?: string): string {
  const hint = (tool.searchHint ?? '').replace(/\s+/g, ' ').trim()
  if (hint === '' || ((unattended || localPromptProfileApplies(model)) && !ANNOUNCED_WITH_PURPOSE.has(tool.name))) return tool.name
  if (hint.length <= ANNOUNCEMENT_LINE_HINT_LIMIT) return `${tool.name} — ${hint}`
  const space = hint.lastIndexOf(' ', ANNOUNCEMENT_LINE_HINT_LIMIT)
  const cut = hint.slice(0, space === -1 ? ANNOUNCEMENT_LINE_HINT_LIMIT : space).replace(/[ ,;:—]+$/u, '')
  return `${tool.name} — ${cut}…`
}

export function getPrompt(wireForm: DeferralWireForm = 'block', unattended: boolean = isUnattendedRun()): string {
  if (wireForm === 'text-late') {
    return 'Your initial tools are already callable. Use ToolSearch only for tools announced later under "Deferred tools:". Load one by name with "select:<name>" or search by keyword. Matches are callable from the next request on.'
  }
  const head = `Loads the full definitions of deferred tools so they become callable.

`
  const location = unattended
    ? `Deferred tools are listed in <system-reminder> messages that begin "Deferred tools:", one name per line, optionally followed by a hint; keyword search matches names and descriptions even when only names are listed.`
    : `Deferred tools are listed in <system-reminder> messages that begin "Deferred tools:", one per line: the name, and what the tool is for when it declares one; keyword search also reads each tool's full description.`
  if (wireForm === 'text-append') {
    return head + location + ` The result names the admitted tools, and their complete definitions are appended to the conversation right after it, callable from then on, no different from the tools the prompt opened with.`
  }
  if (wireForm !== 'block') {
    return head + location + ` The result names the admitted tools, and from that request on their complete definitions are in your tool list, no different from the tools the prompt opened with.`
  }
  return head + location + ` The result carries the complete definition of each match inside a <functions> block, callable from then on, no different from the tools the prompt opened with.`
}
