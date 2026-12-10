import { READ_MCP_RESOURCE_TOOL_NAME } from '../names/readMcpResource.js'
import type { ToolMeta } from '../toolMeta.js'

export interface ReadMcpResourceMetaInput {
  server?: string
  uri?: string
}

export const READ_MCP_RESOURCE_TOOL_META: ToolMeta<ReadMcpResourceMetaInput> = {
  name: READ_MCP_RESOURCE_TOOL_NAME,
  userFacingName: () => 'readMcpResource',
  isReadOnly: () => true,
}
