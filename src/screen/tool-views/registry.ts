import type { Tool } from '../../tools/kit/tool.js'
import type { ToolView, ToolViewTarget } from './contract.js'
import { apolloReviewToolView } from './apolloReview.js'
import { asepriteToolView } from './aseprite.js'
import { askAdvisorToolView } from './askAdvisor.js'
import { askUserQuestionToolView } from './askUserQuestion.js'
import { astEditToolView } from './astEdit.js'
import { astSearchToolView } from './astSearch.js'
import { bashToolView } from './bash.js'
import { blenderToolView } from './blender.js'
import { browserToolView } from './browser.js'
import { changeSetToolView } from './changeSet.js'
import { checkpointToolView } from './checkpoint.js'
import { computerToolView } from './computer.js'
import { contextLeftToolView } from './contextLeft.js'
import { copyeditToolView } from './copyedit.js'
import { crewBoardToolView } from './crewBoard.js'
import { crewmateToolView } from './crewmate.js'
import { cronCreateToolView, cronDeleteToolView, cronListToolView } from './cron.js'
import { debugToolView } from './debug.js'
import { documentToolView } from './document.js'
import { editToolView } from './edit.js'
import { enterWorktreeToolView } from './enterWorktree.js'
import { evalToolView } from './eval.js'
import { exitWorktreeToolView } from './exitWorktree.js'
import { gitToolView } from './git.js'
import { globToolView } from './glob.js'
import { godotToolView } from './godot.js'
import { grepToolView } from './grep.js'
import { inspectToolView } from './inspect.js'
import { jevEvalToolView } from './jevEval.js'
import { journalToolView } from './journal.js'
import { journeyToolView } from './journey.js'
import { launchToolView } from './launch.js'
import { listMcpResourcesToolView } from './listMcpResources.js'
import { lspToolViews } from './lsp.js'
import { mcpToolView } from './mcp.js'
import { mcpAuthToolViewOf } from './mcpAuth.js'
import {
  correctToolView,
  recallToolView,
  reflectToolView,
  retainToolView,
} from './memory.js'
import { monitorToolView } from './monitor.js'
import { notebookEditToolView } from './notebookEdit.js'
import { powershellToolView } from './powershell.js'
import { readMcpResourceToolView } from './readMcpResource.js'
import { readToolView } from './read.js'
import { recordConventionToolView } from './recordConvention.js'
import { resumeCrewmateToolView } from './resumeCrewmate.js'
import { rewindToolView } from './rewind.js'
import { scheduleWakeupToolView } from './scheduleWakeup.js'
import { serviceToolView } from './service.js'
import { skillToolView } from './skill.js'
import { sleepToolView } from './sleep.js'
import { structureToolView } from './structure.js'
import { structuredOutputToolView } from './structuredOutput.js'
import { taskCreateToolView } from './taskCreate.js'
import { taskGetToolView } from './taskGet.js'
import { taskListToolView } from './taskList.js'
import { taskStopToolView } from './taskStop.js'
import { taskUpdateToolView } from './taskUpdate.js'
import { testToolView } from './test.js'
import { testingPermissionToolView } from './testingPermission.js'
import { toolSearchToolView } from './toolSearch.js'
import { transactionToolView } from './transaction.js'
import { unityToolView } from './unity.js'
import { videoToolView } from './video.js'
import { webFetchToolView } from './webFetch.js'
import { providerSearchToolView, webSearchToolView } from './webSearch.js'
import { writeToolView } from './write.js'
export function buildToolViewIndex(views: readonly ToolView[]): {
  exact: ReadonlyMap<string, ToolView>
  folded: ReadonlyMap<string, ToolView>
} {
  const exact = new Map<string, ToolView>()
  const folded = new Map<string, ToolView>()
  for (const view of views) {
    const keys = [view.name, ...(view.aliases ?? [])]
    for (const key of keys) {
      if (exact.has(key)) {
        throw new Error(`Duplicate ToolView key "${key}" (conflicts with "${exact.get(key)!.name}")`)
      }
      const lower = key.toLowerCase()
      if (folded.has(lower)) {
        throw new Error(`Case-folded ToolView key collision "${key}" (conflicts with "${folded.get(lower)!.name}")`)
      }
      exact.set(key, view)
      folded.set(lower, view)
    }
  }
  return { exact, folded }
}

const REGISTERED_VIEWS: readonly ToolView[] = [
  grepToolView,
  globToolView,
  readToolView,
  editToolView,
  writeToolView,
  notebookEditToolView,
  bashToolView,
  powershellToolView,
  monitorToolView,
  taskStopToolView,
  webFetchToolView,
  webSearchToolView,
  providerSearchToolView,
  listMcpResourcesToolView,
  readMcpResourceToolView,
  enterWorktreeToolView,
  exitWorktreeToolView,
  scheduleWakeupToolView,
  debugToolView,
  testToolView,
  launchToolView,
  serviceToolView,
  inspectToolView,
  journeyToolView,
  transactionToolView,
  journalToolView,
  structureToolView,
  astEditToolView,
  gitToolView,
  browserToolView,
  recordConventionToolView,
  retainToolView,
  recallToolView,
  reflectToolView,
  correctToolView,
  cronCreateToolView,
  cronDeleteToolView,
  cronListToolView,
  asepriteToolView,
  checkpointToolView,
  rewindToolView,
  sleepToolView,
  testingPermissionToolView,
  structuredOutputToolView,
  videoToolView,
  apolloReviewToolView,
  astSearchToolView,
  taskCreateToolView,
  taskGetToolView,
  taskListToolView,
  taskUpdateToolView,
  toolSearchToolView,
  documentToolView,
  evalToolView,
  contextLeftToolView,
  askAdvisorToolView,
  jevEvalToolView,
  copyeditToolView,
  blenderToolView,
  godotToolView,
  unityToolView,
  computerToolView,
  resumeCrewmateToolView,
  changeSetToolView,
  askUserQuestionToolView,
  ...lspToolViews,
  skillToolView,
  crewmateToolView,
]
const TOOL_VIEW_INDEX = buildToolViewIndex(REGISTERED_VIEWS)

export const TOOL_VIEWS: ReadonlyMap<string, ToolView> = TOOL_VIEW_INDEX.exact

export function registeredToolViews(): readonly ToolView[] {
  return REGISTERED_VIEWS
}

export function findRegisteredToolView(name: string): ToolView | undefined {
  return TOOL_VIEW_INDEX.exact.get(name) ?? TOOL_VIEW_INDEX.folded.get(name.toLowerCase())
}

function makeGenericView(target: string | ToolViewTarget): ToolView {
  const name = typeof target === 'string' ? target : target.name
  const fallbackTarget: ToolViewTarget = typeof target === 'string' ? { name } : target
  return {
    ...mcpToolView,
    name,
    userFacingName(input?: unknown, tool?: ToolViewTarget): string {
      return mcpToolView.userFacingName!(input, tool ?? fallbackTarget)
    },
  }
}

function findSpecialToolView(target: string | ToolViewTarget): ToolView | undefined {
  const name = typeof target === 'string' ? target : target.name
  const lower = name.toLowerCase()
  if (lower === 'crewboard') return crewBoardToolView
  const mcpAuthView = typeof target === 'string' ? undefined : mcpAuthToolViewOf(target)
  if (mcpAuthView !== undefined) return mcpAuthView
  if (
    (typeof target === 'object' && target !== null && target.isMcp === true) ||
    lower === 'mcp' ||
    lower === 'paraphrase' ||
    lower === 'paraphrasestatus'
  ) {
    return makeGenericView(target)
  }
  return undefined
}

export function findToolView(target: string | ToolViewTarget): ToolView {
  const name = typeof target === 'string' ? target : target.name
  return findRegisteredToolView(name) ?? findSpecialToolView(target) ?? makeGenericView(target)
}

function legacyToolFallback<K extends keyof ToolView>(
  tool: Tool,
  key: K,
): ToolView[K] | undefined {
  return (tool as unknown as ToolView)[key]
}

export function viewMethodOf<K extends keyof ToolView>(
  tool: Tool | undefined,
  key: K,
): ToolView[K] | undefined {
  if (!tool) return undefined
  const registered = findRegisteredToolView(tool.name)
  if (registered) return registered[key]
  const special = findSpecialToolView(tool)
  if (special) return special[key]
  return legacyToolFallback(tool, key)
}

export function viewUserFacingName(
  tool: Tool | undefined,
  input?: unknown,
  fallback?: string,
): string {
  if (!tool) return fallback ?? ''
  const view = findToolView(tool)
  if (typeof view.userFacingName === 'function') {
    try {
      const value = view.userFacingName(input as never, tool)
      if (typeof value === 'string') return value
    } catch {
      return fallback ?? tool.name
    }
  }
  const legacy = legacyToolFallback(tool, 'userFacingName')
  if (typeof legacy === 'function') {
    try {
      const value = legacy(input as never)
      if (typeof value === 'string') return value
    } catch {
      return fallback ?? tool.name
    }
  }
  return fallback ?? tool.name
}
