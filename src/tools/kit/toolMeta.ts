import type { SearchOrReadClassification } from './tool.js'
import { APOLLO_REVIEW_TOOL_META } from './meta/apolloReview.js'
import { ASEPRITE_TOOL_META } from './meta/aseprite.js'
import { AST_EDIT_TOOL_META } from './meta/astEdit.js'
import { AST_SEARCH_TOOL_META } from './meta/astSearch.js'
import { BASH_TOOL_META } from './meta/bash.js'
import { BROWSER_TOOL_META } from './meta/browser.js'
import { CHECKPOINT_TOOL_META } from './meta/checkpoint.js'
import { CRON_CREATE_TOOL_META, CRON_DELETE_TOOL_META, CRON_LIST_TOOL_META } from './meta/cron.js'
import { DEBUG_TOOL_META } from './meta/debug.js'
import { EDIT_TOOL_META } from './meta/edit.js'
import { ENTER_WORKTREE_TOOL_META } from './meta/enterWorktree.js'
import { EXIT_WORKTREE_TOOL_META } from './meta/exitWorktree.js'
import { GIT_TOOL_META } from './meta/git.js'
import { GLOB_TOOL_META } from './meta/glob.js'
import { GREP_TOOL_META } from './meta/grep.js'
import { INSPECT_TOOL_META } from './meta/inspect.js'
import { JOURNAL_TOOL_META } from './meta/journal.js'
import { JOURNEY_TOOL_META } from './meta/journey.js'
import { LAUNCH_TOOL_META } from './meta/launch.js'
import { LIST_MCP_RESOURCES_TOOL_META } from './meta/listMcpResources.js'
import {
  CORRECT_TOOL_META,
  RECALL_TOOL_META,
  REFLECT_TOOL_META,
  RETAIN_TOOL_META,
} from './meta/memory.js'
import { MONITOR_TOOL_META } from './meta/monitor.js'
import { NOTEBOOK_EDIT_TOOL_META } from './meta/notebookEdit.js'
import { POWERSHELL_TOOL_META } from './meta/powershell.js'
import { READ_MCP_RESOURCE_TOOL_META } from './meta/readMcpResource.js'
import { READ_TOOL_META } from './meta/read.js'
import { RECORD_CONVENTION_TOOL_META } from './meta/recordConvention.js'
import { REWIND_TOOL_META } from './meta/rewind.js'
import { SCHEDULE_WAKEUP_TOOL_META } from './meta/scheduleWakeup.js'
import { SERVICE_TOOL_META } from './meta/service.js'
import { SLEEP_TOOL_META } from './meta/sleep.js'
import { STRUCTURE_TOOL_META } from './meta/structure.js'
import { STRUCTURED_OUTPUT_TOOL_META } from './meta/structuredOutput.js'
import { TASK_STOP_TOOL_META } from './meta/taskStop.js'
import { TEST_TOOL_META } from './meta/test.js'
import { TESTING_PERMISSION_TOOL_META } from './meta/testingPermission.js'
import { TRANSACTION_TOOL_META } from './meta/transaction.js'
import { VIDEO_TOOL_META } from './meta/video.js'
import { WEB_FETCH_TOOL_META } from './meta/webFetch.js'
import { PROVIDER_SEARCH_TOOL_META, WEB_SEARCH_TOOL_META } from './meta/webSearch.js'
import { WRITE_TOOL_META } from './meta/write.js'
export interface ToolMeta<TInput = any> {
  readonly name: string
  readonly aliases?: readonly string[]
  readonly userFacingName: (input?: Partial<TInput>) => string
  readonly getToolUseSummary?: (input?: Partial<TInput>) => string | null
  readonly getActivityDescription?: (input?: Partial<TInput>) => string | null
  readonly isReadOnly: (input?: Partial<TInput>) => boolean
  readonly isSearchOrReadCommand?: (input?: unknown) => SearchOrReadClassification
}

export {
  APOLLO_REVIEW_TOOL_META,
  ASEPRITE_TOOL_META,
  AST_EDIT_TOOL_META,
  AST_SEARCH_TOOL_META,
  BASH_TOOL_META,
  BROWSER_TOOL_META,
  CHECKPOINT_TOOL_META,
  CORRECT_TOOL_META,
  CRON_CREATE_TOOL_META,
  CRON_DELETE_TOOL_META,
  CRON_LIST_TOOL_META,
  DEBUG_TOOL_META,
  EDIT_TOOL_META,
  ENTER_WORKTREE_TOOL_META,
  EXIT_WORKTREE_TOOL_META,
  GIT_TOOL_META,
  GLOB_TOOL_META,
  GREP_TOOL_META,
  INSPECT_TOOL_META,
  JOURNAL_TOOL_META,
  JOURNEY_TOOL_META,
  LAUNCH_TOOL_META,
  LIST_MCP_RESOURCES_TOOL_META,
  MONITOR_TOOL_META,
  NOTEBOOK_EDIT_TOOL_META,
  POWERSHELL_TOOL_META,
  PROVIDER_SEARCH_TOOL_META,
  READ_MCP_RESOURCE_TOOL_META,
  READ_TOOL_META,
  RECALL_TOOL_META,
  RECORD_CONVENTION_TOOL_META,
  REFLECT_TOOL_META,
  RETAIN_TOOL_META,
  REWIND_TOOL_META,
  SCHEDULE_WAKEUP_TOOL_META,
  SERVICE_TOOL_META,
  SLEEP_TOOL_META,
  STRUCTURE_TOOL_META,
  STRUCTURED_OUTPUT_TOOL_META,
  TASK_STOP_TOOL_META,
  TEST_TOOL_META,
  TESTING_PERMISSION_TOOL_META,
  TRANSACTION_TOOL_META,
  VIDEO_TOOL_META,
  WEB_FETCH_TOOL_META,
  WEB_SEARCH_TOOL_META,
  WRITE_TOOL_META,
}

export function buildToolMetaIndex(metas: readonly ToolMeta[]): {
  exact: ReadonlyMap<string, ToolMeta>
  folded: ReadonlyMap<string, ToolMeta>
} {
  const exact = new Map<string, ToolMeta>()
  const folded = new Map<string, ToolMeta>()
  for (const meta of metas) {
    const keys = [meta.name, ...(meta.aliases ?? [])]
    for (const key of keys) {
      if (exact.has(key)) {
        throw new Error(`Duplicate ToolMeta key "${key}" (conflicts with "${exact.get(key)!.name}")`)
      }
      const lower = key.toLowerCase()
      if (folded.has(lower)) {
        throw new Error(`Case-folded ToolMeta key collision "${key}" (conflicts with "${folded.get(lower)!.name}")`)
      }
      exact.set(key, meta)
      folded.set(lower, meta)
    }
  }
  return { exact, folded }
}

export const TOOL_META_LIST: readonly ToolMeta[] = [
  GREP_TOOL_META,
  GLOB_TOOL_META,
  READ_TOOL_META,
  EDIT_TOOL_META,
  WRITE_TOOL_META,
  NOTEBOOK_EDIT_TOOL_META,
  BASH_TOOL_META,
  POWERSHELL_TOOL_META,
  MONITOR_TOOL_META,
  TASK_STOP_TOOL_META,
  WEB_FETCH_TOOL_META,
  WEB_SEARCH_TOOL_META,
  PROVIDER_SEARCH_TOOL_META,
  LIST_MCP_RESOURCES_TOOL_META,
  READ_MCP_RESOURCE_TOOL_META,
  ENTER_WORKTREE_TOOL_META,
  EXIT_WORKTREE_TOOL_META,
  SCHEDULE_WAKEUP_TOOL_META,
  DEBUG_TOOL_META,
  TEST_TOOL_META,
  LAUNCH_TOOL_META,
  SERVICE_TOOL_META,
  INSPECT_TOOL_META,
  JOURNEY_TOOL_META,
  TRANSACTION_TOOL_META,
  JOURNAL_TOOL_META,
  STRUCTURE_TOOL_META,
  AST_EDIT_TOOL_META,
  GIT_TOOL_META,
  BROWSER_TOOL_META,
  RECORD_CONVENTION_TOOL_META,
  RETAIN_TOOL_META,
  RECALL_TOOL_META,
  REFLECT_TOOL_META,
  CORRECT_TOOL_META,
  CRON_CREATE_TOOL_META,
  CRON_DELETE_TOOL_META,
  CRON_LIST_TOOL_META,
  ASEPRITE_TOOL_META,
  CHECKPOINT_TOOL_META,
  REWIND_TOOL_META,
  SLEEP_TOOL_META,
  TESTING_PERMISSION_TOOL_META,
  STRUCTURED_OUTPUT_TOOL_META,
  VIDEO_TOOL_META,
  APOLLO_REVIEW_TOOL_META,
  AST_SEARCH_TOOL_META,
]

const TOOL_META_INDEX = buildToolMetaIndex(TOOL_META_LIST)

export const TOOL_META_BY_NAME: ReadonlyMap<string, ToolMeta> = TOOL_META_INDEX.exact

export function toolMetaOf(name: string): ToolMeta | undefined {
  return TOOL_META_INDEX.exact.get(name) ?? TOOL_META_INDEX.folded.get(name.toLowerCase())
}
