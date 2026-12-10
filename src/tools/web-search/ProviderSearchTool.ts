import { z } from 'zod'

import { listedCheck, listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { nativeSearchFamilyOf } from '../engines/web-search/nativeSearchFamily.js'
import type { WebSearchProgress } from '../kit/toolProgress.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { getProviderSearchPrompt, PROVIDER_SEARCH_TOOL_NAME } from './prompt.js'
import { mapSearchResult, outputSchema, type Output } from './searchOutput.js'
import { PROVIDER_SEARCH_TOOL_META } from '../kit/meta/webSearch.js'

const inputSchema = z.strictObject({
  query: z.string().min(2).describe('Search words'),
  allowed_domains: z.array(z.string()).optional().describe('Restrict results to these domains'),
  blocked_domains: z.array(z.string()).optional().describe('Exclude these domains'),
})

export type Input = z.infer<typeof inputSchema>

const providerSearchOutputSchema = outputSchema

export const ProviderSearchTool = listedTool({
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
  validateInput: listedCheck(PROVIDER_SEARCH_TOOL_NAME, 'validateInput'),
  checkPermissions: listedCheck(PROVIDER_SEARCH_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return mapSearchResult(output, toolUseID)
  },
  extractSearchText() {
    return ''
  },
  getToolUseSummary: PROVIDER_SEARCH_TOOL_META.getToolUseSummary,
} satisfies ListedToolDef<typeof inputSchema, Output, WebSearchProgress>)
