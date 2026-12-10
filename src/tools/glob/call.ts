import type { ToolCall } from '../kit/tool.js'
import { remoteSearchRoot } from '../../platform/remote-file-target/target.js'
import { toRelativePath } from '../../platform/files/path.js'
import { glob } from './glob.js'
import { globSearchDepth, normalizeGlobPattern } from './globPattern.js'
import { GlobTool, searchRootFor, type Input, type Output } from './GlobTool.js'
import { GLOB_TOOL_NAME } from './prompt.js'

const DEFAULT_RESULT_LIMIT = 100

function splitRemotePrefix(pattern: string): { within: string; remainder: string } {
  const parts = normalizeGlobPattern(pattern).split('/')
  let count = 0
  while (count < parts.length - 1) {
    const part = parts[count]!
    if (part === '' || part === '.' || part === '..' || /[*?[\]{}\\]/.test(part)) break
    count++
  }
  return {
    within: parts.slice(0, count).join('/'),
    remainder: parts.slice(count).join('/'),
  }
}

export const globCall: ToolCall<Input, Output> = async (input, context, canUseTool, parentMessage) => {
  const start = Date.now()
  const limit = context.globLimits?.maxResults ?? DEFAULT_RESULT_LIMIT
  const remote = remoteSearchRoot(input.path, input.pattern)
  if (remote !== null) {
    const { within, remainder } = splitRemotePrefix(remote.pattern)
    const bridge = await import('../../platform/remote-files/bridge.js')
    const names = bridge.remoteSearchNames([remainder])
    const depth = names === null ? 0 : (globSearchDepth([remainder]) ?? 0)
    const mirror = await bridge.remoteMirror(
      GLOB_TOOL_NAME,
      remote.root,
      context,
      typeof canUseTool === 'function' && parentMessage !== undefined
        ? path =>
            canUseTool(
              GlobTool,
              { pattern: remote.pattern, path },
              context,
              parentMessage,
              `${context.toolUseId ?? 'glob'}-resolved`,
            )
        : null,
      depth,
      names,
      within,
    )
    try {
      const walked = await glob(
        mirror.deeper ? remainder : remote.pattern,
        mirror.dir,
        { limit, offset: 0 },
        context.abortController.signal,
        mirror.rules,
      )
      const data: Output = mirror.rename({
        durationMs: Date.now() - start,
        numFiles: walked.files.length,
        filenames: walked.files,
        truncated: walked.truncated,
        ...(walked.ignored > 0 ? { ignored: walked.ignored } : {}),
        ...(walked.incomplete !== undefined ? { incomplete: walked.incomplete } : {}),
      })
      return { data }
    } finally {
      mirror.close()
    }
  }
  const root = searchRootFor(input.path, input.pattern)
  const { files, truncated, ignored, incomplete } = await glob(
    input.pattern,
    root,
    { limit, offset: 0 },
    context.abortController.signal,
    context.getAppState().toolPermissionContext,
  )
  const filenames = files.map(file => toRelativePath(file))
  const data: Output = {
    durationMs: Date.now() - start,
    numFiles: filenames.length,
    filenames,
    truncated,
    ...(ignored > 0 ? { ignored } : {}),
    ...(incomplete !== undefined ? { incomplete } : {}),
  }
  return { data }
}
