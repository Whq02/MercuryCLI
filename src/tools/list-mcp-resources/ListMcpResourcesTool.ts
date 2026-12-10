import { z } from 'zod/v4'

import { listedCheck, listedTool } from '../kit/listedTool.js'
import type { ServerResource } from '../../integrations/mcp-shapes/mcpServerRecords.js'
import { DESCRIPTION, LIST_MCP_RESOURCES_TOOL_NAME, PROMPT } from './prompt.js'
import { LIST_MCP_RESOURCES_TOOL_META } from '../kit/meta/listMcpResources.js'


const inputSchema = z.object({
  server: z
    .string()
    .optional()
    .describe('Restrict the listing to one server, by name'),
})

export type Input = z.infer<typeof inputSchema>

export type Output = ServerResource[]

const outputSchema = z.array(
  z.looseObject({
    uri: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
    description: z.string().optional(),
    server: z.string(),
  }),
)

export const ListMcpResourcesTool = listedTool({
  name: LIST_MCP_RESOURCES_TOOL_NAME,
  userFacingName: LIST_MCP_RESOURCES_TOOL_META.userFacingName,
  searchHint: 'list resources exposed by connected MCP servers',
  shouldDefer: true,
  isReadOnly: LIST_MCP_RESOURCES_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  maxResultSizeChars: 100_000,
  inputSchema,
  outputSchema,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  getToolUseSummary: LIST_MCP_RESOURCES_TOOL_META.getToolUseSummary,
  getActivityDescription: LIST_MCP_RESOURCES_TOOL_META.getActivityDescription,
  checkPermissions: listedCheck(LIST_MCP_RESOURCES_TOOL_NAME, 'checkPermissions'),
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    const content =
      output.length === 0
        ? 'No resources found. Note that MCP servers may still provide tools even when they expose no resources.'
        : JSON.stringify(output)
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content,
    }
  },
})
