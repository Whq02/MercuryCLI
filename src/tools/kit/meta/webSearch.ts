import { truncate } from '../../../platform/text/format.js'
import { PROVIDER_SEARCH_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from '../names/webSearch.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export type SearchTier = 'native' | 'keyed' | 'keyless'

export const SEARCH_BACKEND_IDS = [
  'anthropic-native',
  'openai-native',
  'brave',
  'tavily',
  'perplexity',
  'duckduckgo',
  'duckduckgo-lite',
  'stackexchange',
  'npm',
  'pypi',
  'crates',
  'github',
  'hackernews',
  'wikipedia',
  'searxng',
] as const

export type SearchBackendId = (typeof SEARCH_BACKEND_IDS)[number]

const SEARCH_BACKEND_LABELS: Record<SearchBackendId, string> = {
  'anthropic-native': 'Anthropic web search',
  'openai-native': 'OpenAI web search',
  brave: 'Brave Search',
  tavily: 'Tavily',
  perplexity: 'Perplexity',
  duckduckgo: 'DuckDuckGo',
  'duckduckgo-lite': 'DuckDuckGo (lite)',
  stackexchange: 'Stack Exchange',
  npm: 'npm',
  pypi: 'PyPI',
  crates: 'crates.io',
  github: 'GitHub code search',
  hackernews: 'Hacker News (Algolia)',
  wikipedia: 'Wikipedia',
  searxng: 'SearXNG',
}

export function searchBackendLabel(id: SearchBackendId): string {
  return SEARCH_BACKEND_LABELS[id]
}

export function viaLine(via: SearchBackendId, tier: SearchTier): string {
  return `via ${searchBackendLabel(via)} (${tier})`
}

export function viaChip(via: SearchBackendId, tier: SearchTier): string {
  return viaLine(via, tier)
}

export interface WebSearchMetaInput {
  query?: string
  allowed_domains?: string[]
  blocked_domains?: string[]
}

function getToolUseSummary(input?: Partial<WebSearchMetaInput>): string | null {
  if (!input?.query) return null
  return truncate(input.query, TOOL_SUMMARY_MAX_LENGTH)
}

export const WEB_SEARCH_TOOL_META: ToolMeta<WebSearchMetaInput> = {
  name: WEB_SEARCH_TOOL_NAME,
  userFacingName: () => 'Web Search',
  getToolUseSummary,
  getActivityDescription(input) {
    return input?.query
      ? `Searching for ${truncate(input.query, TOOL_SUMMARY_MAX_LENGTH)}`
      : 'Searching the web'
  },
  isReadOnly: () => true,
}

export const PROVIDER_SEARCH_TOOL_META: ToolMeta<WebSearchMetaInput> = {
  name: PROVIDER_SEARCH_TOOL_NAME,
  userFacingName: () => 'Provider Search',
  getToolUseSummary,
  getActivityDescription(input) {
    return input?.query
      ? `Searching for ${truncate(input.query, TOOL_SUMMARY_MAX_LENGTH)}`
      : "Searching the web (provider's own search)"
  },
  isReadOnly: () => true,
}
