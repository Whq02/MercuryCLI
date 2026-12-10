import type { ToolCall, ToolChecks } from '../kit/tool.js'
import { nativeSearch } from '../engines/web-search/nativeSearch.js'
import { nativeSearchFamilyOf } from '../engines/web-search/nativeSearchFamily.js'
import { failureLine } from '../engines/web-search/searchContract.js'
import type { WebSearchProgress } from '../kit/toolProgress.js'
import { AbortError } from '../../platform/errors/errors.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { PROVIDER_SEARCH_TOOL_NAME } from './prompt.js'
import type { Output } from './searchOutput.js'
import type { Input } from './ProviderSearchTool.js'
import { suggestionForExactCommand } from '../../permissions/rules/shellRuleMatching.js'
import { validateSearchInput } from './WebSearchTool.js'

export const providerSearchCall: ToolCall<Input, Output, WebSearchProgress> = async (input, context, _canUseTool, _parentMessage, onProgress) => {
  const startTime = performance.now()
  const model = context.options.engineModel || getEngineModel()
  const family = nativeSearchFamilyOf(model)
  if (!family) {
    throw new Error(
      `${PROVIDER_SEARCH_TOOL_NAME} is the provider's own search, and this session's model (${model}) belongs to a family whose wire carries none — use WebSearch (the vendored search) instead.`,
    )
  }
  const outcome = await nativeSearch(
    family,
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
  if (!outcome.ok) {
    if (outcome.kind === 'aborted') throw new AbortError()
    throw new Error(`${failureLine(outcome)} The vendored WebSearch tool is still available.`)
  }
  const results: Output['results'] = (outcome.sequence ?? []).map(entry =>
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
      via: outcome.via,
      tier: outcome.tier,
    },
  }
}

export const providerSearchChecks = {
  async checkPermissions() {
    return {
      behavior: 'passthrough',
      message: `${PROVIDER_SEARCH_TOOL_NAME} requires permission.`,
      suggestions: suggestionForExactCommand(PROVIDER_SEARCH_TOOL_NAME, ''),
    }
  },
  validateInput: validateSearchInput,
} satisfies ToolChecks<Input>
