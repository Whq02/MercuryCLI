import { z } from 'zod'

import type { ValidationResult } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { mapSearchResult, outputSchema, type Output } from './searchOutput.js'
export type { Output } from './searchOutput.js'
import type { WebSearchProgress } from '../kit/toolProgress.js'
import { suggestionForExactCommand } from '../../permissions/rules/shellRuleMatching.js'
import { getWebSearchPrompt, SEARCH_QUERY_FIELD, WEB_SEARCH_TOOL_NAME } from './prompt.js'
import { WEB_SEARCH_TOOL_META } from '../kit/meta/webSearch.js'

const inputSchema = z.strictObject({
  query: z.string().min(2).describe(SEARCH_QUERY_FIELD),
  allowed_domains: z.array(z.string()).optional().describe('Restrict results to these domains'),
  blocked_domains: z.array(z.string()).optional().describe('Exclude these domains'),
})

export type Input = z.infer<typeof inputSchema>

export async function validateSearchInput(input: { query: string; allowed_domains?: string[]; blocked_domains?: string[] }): Promise<ValidationResult> {
  if (!input.query) {
    return { result: false, message: 'Error: Missing query', errorCode: 1 }
  }
  if (input.allowed_domains?.length && input.blocked_domains?.length) {
    return {
      result: false,
      message: 'allowed_domains and blocked_domains exclude each other; pass one of them',
      errorCode: 2,
    }
  }
  return { result: true }
}

export const WebSearchTool = listedTool({
  name: WEB_SEARCH_TOOL_NAME,
  searchHint: 'searches the web for current information',
  maxResultSizeChars: 100_000,
  shouldDefer: true,
  inputSchema,
  outputSchema,
  isReadOnly: WEB_SEARCH_TOOL_META.isReadOnly,
  isConcurrencySafe() {
    return true
  },
  userFacingName: WEB_SEARCH_TOOL_META.userFacingName,
  async description(input?: Partial<Input>) {
    return `Mercury wants to search the web for: ${input?.query ?? ''}`
  },
  async prompt() {
    return getWebSearchPrompt()
  },
  getActivityDescription: WEB_SEARCH_TOOL_META.getActivityDescription,
  validateInput: validateSearchInput,
  async checkPermissions() {
    return {
      behavior: 'passthrough',
      message: `${WEB_SEARCH_TOOL_NAME} requires permission.`,
      suggestions: suggestionForExactCommand(WEB_SEARCH_TOOL_NAME, ''),
    }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return mapSearchResult(output, toolUseID)
  },
  extractSearchText() {
    return ''
  },
  getToolUseSummary: WEB_SEARCH_TOOL_META.getToolUseSummary,
} satisfies ListedToolDef<typeof inputSchema, Output, WebSearchProgress>)
