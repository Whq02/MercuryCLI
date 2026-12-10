import { truncate } from '../../../platform/text/format.js'
import { WEB_FETCH_TOOL_NAME } from '../names/webFetch.js'
import { TOOL_SUMMARY_MAX_LENGTH } from '../toolLimits.js'
import type { ToolMeta } from '../toolMeta.js'

export interface WebFetchMetaInput {
  url?: string
  prompt?: string
}

function getToolUseSummary(input?: Partial<WebFetchMetaInput>): string | null {
  if (!input?.url) return null
  return truncate(input.url, TOOL_SUMMARY_MAX_LENGTH)
}

export const WEB_FETCH_TOOL_META: ToolMeta<WebFetchMetaInput> = {
  name: WEB_FETCH_TOOL_NAME,
  userFacingName: () => 'Fetch',
  getToolUseSummary,
  getActivityDescription(input) {
    const summary = getToolUseSummary(input)
    return summary ? `Fetching ${summary}` : 'Fetching a web page'
  },
  isReadOnly: () => true,
}
