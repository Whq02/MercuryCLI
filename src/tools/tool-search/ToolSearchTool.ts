import { z } from 'zod'

import { listedTool } from '../kit/listedTool.js'
import { deferralWireFormFor } from '../../models/roads/deferralWire.js'
import { getEngineModel } from '../../models/catalogue/engineModel.js'
import { isToolSearchEnabledOptimistic } from '../../engine/messages/toolSearch.js'
import { TOOL_SEARCH_TOOL_META } from '../kit/meta/toolSearch.js'
import { TOOL_SEARCH_TOOL_NAME } from '../kit/names/toolSearch.js'
import { getPrompt } from './prompt.js'

const inputSchema = z.object({
  query: z
    .string()
    .describe(
      'What to load: exact names as "select:<name>,<name>"; or keywords ranked against the deferred roster, where "+word" requires the word (in a tool\'s name, description or search words) and the other words only rank.',
    ),
  max_results: z.number().optional().default(5).describe('Maximum number of results to return (default: 5)'),
})

export type Input = z.infer<typeof inputSchema>

const outputSchema = z.object({
  matches: z.array(z.string()),
  query: z.string(),
  total_deferred_tools: z.number(),
  pending_mcp_servers: z.array(z.string()).optional(),
  match_lines: z.array(z.string()).optional(),
  unresolved: z.array(z.string()).optional(),
  resolved: z.array(z.string()).optional(),
  suggestions: z.array(z.string()).optional(),
})

export type Output = z.infer<typeof outputSchema>

const quoted = (name: string): string => `"${name}"`

function orList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`
}

function selectMissText(output: Output): string {
  const misses = output.unresolved ?? []
  const head = `Nothing was loaded: this session has no tool named ${orList(misses.map(quoted))}.`
  const suggestions = output.suggestions
  if (suggestions === undefined || suggestions.length !== misses.length) {
    return `${head} Retry with the names as the "Deferred tools:" list spells them.`
  }
  const retry = [...(output.resolved ?? []), ...suggestions].join(',')
  return `${head} Did you mean ${orList(suggestions.map(quoted))}? Retry with the names as the "Deferred tools:" list spells them: "select:${retry}".`
}

function noMatchText(query: string): string {
  return `No deferred tool matches "${query}"; nothing was loaded. Every tool you can load is in the "Deferred tools:" list with what it is for — pick one there and load it with "select:<name>".`
}

export const ToolSearchTool = listedTool({
  name: TOOL_SEARCH_TOOL_NAME,
  userFacingName: TOOL_SEARCH_TOOL_META.userFacingName,
  strict: false,
  isReadOnly: TOOL_SEARCH_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  maxResultSizeChars: 100_000,
  isEnabled: () => isToolSearchEnabledOptimistic(),
  inputSchema,
  outputSchema,
  async description() {
    return getPrompt(deferralWireFormFor(getEngineModel()).form)
  },
  async prompt(options) {
    return getPrompt(deferralWireFormFor(options?.model ?? getEngineModel()).form)
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (output.matches.length > 0) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        content: output.matches.map(tool_name => ({
          type: 'tool_reference' as const,
          tool_name,
        })),
      }
    }
    const base =
      output.unresolved !== undefined && output.unresolved.length > 0
        ? selectMissText(output)
        : noMatchText(output.query)
    const pending = output.pending_mcp_servers
    const suffix =
      pending && pending.length > 0
        ? ` MCP servers still connecting: ${pending.join(', ')} — their tools will become available shortly; the search may be retried.`
        : ''
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: `${base}${suffix}`,
    }
  },
})
