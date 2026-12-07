import type { ToolUseContext } from '../../tools/kit/tool.js'
import { cloneFileStateCache, createFileStateCacheWithSizeLimit, READ_FILE_STATE_CACHE_SIZE, type FileState } from '../../platform/files/fileStateCache.js'
import { cloneContentReplacementState } from '../tool-dispatch/toolResultStorage.js'
import { APIUserAbortError } from '../request-parts/sdkErrors.js'

type ReadFileState = ToolUseContext['readFileState']
type ReadRow = [string, FileState]

const STAGED_SETS = ['loadedNestedMemoryPaths', 'nestedMemoryAttachmentTriggers', 'dynamicSkillDirTriggers', 'discoveredSkillNames'] as const

export function oldestFirstReads(source: ReadFileState): ReadRow[] {
  if (typeof source.dump !== 'function') return [...source.entries()]
  return source.dump().map(([path, entry]) => [path, entry.value])
}

function cloneReadFileState(source: ReadFileState): ReadFileState {
  if (typeof source.dump === 'function') return cloneFileStateCache(source)
  const copy = createFileStateCacheWithSizeLimit(Math.max(READ_FILE_STATE_CACHE_SIZE, source.size))
  for (const [path, state] of source.entries()) copy.set(path, state)
  return copy
}

function untouchedPrefix(before: readonly ReadRow[], after: readonly ReadRow[]): number {
  const place = new Map(before.map(([path, state], index) => [path, { state, index }]))
  let last = -1
  let count = 0
  for (const [path, state] of after) {
    const held = place.get(path)
    if (held === undefined || held.state !== state || held.index < last) break
    last = held.index
    count++
  }
  return count
}

function rebaseReads(live: ReadFileState, before: readonly ReadRow[], staged: ReadFileState): void {
  const seen = new Map(before)
  const current = new Map(oldestFirstReads(live))
  const after = oldestFirstReads(staged)
  const kept = new Set(after.map(([path]) => path))
  for (const [path, state] of before) {
    if (!kept.has(path) && current.get(path) === state) live.delete(path)
  }
  for (const [path, state] of after.slice(untouchedPrefix(before, after))) {
    if (seen.get(path) === state && current.get(path) !== state) continue
    live.set(path, state)
  }
}

export function prepareFoldContext(context: ToolUseContext): { context: ToolUseContext; commit: (folded?: ReadonlyMap<string, string>) => void } {
  const readsBefore = oldestFirstReads(context.readFileState)
  const setsBefore = STAGED_SETS.map(key => new Set(context[key]))
  const staged = {
    ...context,
    readFileState: cloneReadFileState(context.readFileState),
    contentReplacementState: context.contentReplacementState ? cloneContentReplacementState(context.contentReplacementState) : undefined,
    loadedNestedMemoryPaths: new Set(context.loadedNestedMemoryPaths),
    nestedMemoryAttachmentTriggers: new Set(context.nestedMemoryAttachmentTriggers),
    dynamicSkillDirTriggers: new Set(context.dynamicSkillDirTriggers),
    discoveredSkillNames: new Set(context.discoveredSkillNames),
  }
  return {
    context: staged,
    commit: (folded?: ReadonlyMap<string, string>) => {
      if (context.abortController.signal.aborted) throw new APIUserAbortError()
      rebaseReads(context.readFileState, readsBefore, staged.readFileState)
      for (const [index, key] of STAGED_SETS.entries()) {
        const live = context[key]
        if (live === undefined) continue
        for (const value of setsBefore[index]!) if (!staged[key].has(value)) live.delete(value)
        for (const value of staged[key]) live.add(value)
      }
      if (folded !== undefined && context.contentReplacementState !== undefined) {
        for (const [toolUseId, replacement] of folded) {
          context.contentReplacementState.seenIds.add(toolUseId)
          context.contentReplacementState.replacements.set(toolUseId, replacement)
        }
      }
    },
  }
}
