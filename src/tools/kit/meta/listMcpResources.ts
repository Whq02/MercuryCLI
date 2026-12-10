import { LIST_MCP_RESOURCES_TOOL_NAME } from '../names/listMcpResources.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ListMcpResourcesMetaInput {
  server?: string
}

export const LIST_MCP_RESOURCES_TOOL_META: ToolMeta<ListMcpResourcesMetaInput> = {
  name: LIST_MCP_RESOURCES_TOOL_NAME,
  userFacingName: () => 'listMcpResources',
  getToolUseSummary(input) {
    return input?.server ?? 'all servers'
  },
  getActivityDescription(input) {
    return input?.server ? `Listing resources from ${input.server}` : 'Listing MCP resources'
  },
  isReadOnly: () => true,
}
