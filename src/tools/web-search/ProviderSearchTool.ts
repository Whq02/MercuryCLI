import { z } from 'zod'

import { buildTool, type ToolDef, type ToolUseContext } from '../kit/tool.js'
import { nativeSearch } from '../engines/web-search/nativeSearch.js'
import { nativeSearchFamilyOf } from '../engines/web-search/searchDoor.js'
import { failureLine } from '../engines/web-search/searchContract.js'
import type { WebSearchProgress } from '../kit/toolProgress.js'
import { AbortError } from '../../platform/errors/errors.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { suggestionForExactCommand } from '../../permissions/rules/shellRuleMatching.js'
import { getProviderSearchPrompt, PROVIDER_SEARCH_TOOL_NAME } from './prompt.js'
import { mapSearchResult, outputSchema, type Output } from './searchOutput.js'
import { PROVIDER_SEARCH_TOOL_META } from '../kit/meta/webSearch.js'
import { validateSearchInput } from './WebSearchTool.js'

const inputSchema = z.strictObject({
  query: z.string().min(2).describe('Search words'),
  allowed_domains: z.array(z.string()).optional().describe('Restrict results to these domains'),
  blocked_domains: z.array(z.string()).optional().describe('Exclude these domains'),
})

type Input = z.infer<typeof inputSchema>

const providerSearchOutputSchema = outputSchema

export const ProviderSearchTool = buildTool({
  name: PROVIDER_SEARCH_TOOL_NAME,
  searchHint: "searches the web through the session provider's own native search",
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  inputSchema,
  outputSchema: providerSearchOutputSchema,
  isEnabled() {
    return nativeSearchFamilyOf(getEngineModel()) !== undefined
  },
  isReadOnly: PROVIDER_SEARCH_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
  userFacingName: PROVIDER_SEARCH_TOOL_META.userFacingName,
  async description(input?: Partial<Input>) {
    return `Mercury wants to search the web through the provider's own search for: ${input?.query ?? ''}`
  },
  async prompt() {
    return getProviderSearchPrompt()
  },
  getActivityDescription: PROVIDER_SEARCH_TOOL_META.getActivityDescription,
  validateInput: validateSearchInput,
  async checkPermissions() {
    return {
      behavior: 'passthrough',
      message: `${PROVIDER_SEARCH_TOOL_NAME} requires permission.`,
      suggestions: suggestionForExactCommand(PROVIDER_SEARCH_TOOL_NAME, ''),
    }
  },
  async call(input, context: ToolUseContext, _canUseTool, _parentMessage, onProgress) {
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
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return mapSearchResult(output, toolUseID)
  },
  extractSearchText() {
    return ''
  },
  getToolUseSummary: PROVIDER_SEARCH_TOOL_META.getToolUseSummary,
} satisfies ToolDef<typeof inputSchema, Output, WebSearchProgress>)
