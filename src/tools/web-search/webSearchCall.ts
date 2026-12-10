import type { ToolCall } from '../kit/tool.js'
import { performWebSearch } from '../engines/web-search/searchDoor.js'
import type { Output } from './searchOutput.js'
import type { WebSearchProgress } from '../kit/toolProgress.js'
import type { Input } from './WebSearchTool.js'

export const webSearchCall: ToolCall<Input, Output, WebSearchProgress> = async (input, context, _canUseTool, _parentMessage, onProgress) => {
  const startTime = performance.now()
  const run = await performWebSearch(
    {
      query: input.query,
      ...(input.allowed_domains !== undefined ? { allowedDomains: input.allowed_domains } : {}),
      ...(input.blocked_domains !== undefined ? { blockedDomains: input.blocked_domains } : {}),
      signal: context.abortController.signal,
    },
    {
      context,
      ...(onProgress ? { onProgress } : {}),
    },
  )
  const results: Output['results'] = run.sequence.map(entry =>
    typeof entry === 'string'
      ? entry
      : { tool_use_id: entry.toolUseId, content: entry.hits },
  )
  const durationSeconds = (performance.now() - startTime) / 1000
  return {
    data: {
      query: input.query,
      results,
      durationSeconds,
      via: run.via,
      tier: run.tier,
      ...(run.notes.length > 0 ? { notes: run.notes } : {}),
      ...(run.hint ? { hint: run.hint } : {}),
      ...(run.cached === true ? { cached: true } : {}),
    },
  }
}
