import { APOLLO_REVIEW_TOOL_NAME } from '../names/apolloReview.js'
import type { ToolMeta } from '../toolMeta.js'

export const APOLLO_REVIEW_TOOL_META: ToolMeta<Record<string, unknown>> = {
  name: APOLLO_REVIEW_TOOL_NAME,
  userFacingName: () => '',
  isReadOnly: () => false,
}
