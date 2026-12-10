import { z } from 'zod/v4'

import type { Tool, ToolUseContext } from '../kit/tool.js'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { DESCRIPTION, PROMPT, READ_MCP_RESOURCE_TOOL_NAME } from './prompt.js'
import { READ_MCP_RESOURCE_TOOL_META } from '../kit/meta/readMcpResource.js'
import { mcpServerDenyDecision } from '../../permissions/rules/ruleReason.js'
import { passedOver } from '../../platform/errors/passedOver.js'


const inputSchema = lazySchema(() =>
  z.strictObject({
    server: z.string().describe('The name of the MCP server to read the resource from'),
    uri: z.string().describe('The URI of the resource to read'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
export type Input = z.infer<InputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    contents: z
      .array(
        z.object({
          uri: z.string().describe("The resource entry's URI"),
          mimeType: z.string().optional().describe("The entry's MIME type"),
          text: z.string().optional().describe("The entry's text content"),
          blobSavedTo: z.string().optional().describe('Path a binary blob was saved to'),
        }),
      )
      .describe('The resource contents returned by the server'),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
export type Output = z.infer<OutputSchema>

export const ReadMcpResourceTool: Tool<InputSchema, Output> = listedTool({
  name: READ_MCP_RESOURCE_TOOL_NAME,
  searchHint: 'read one MCP server resource by URI',
  shouldDefer: true,
  maxResultSizeChars: 100_000,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName: READ_MCP_RESOURCE_TOOL_META.userFacingName,
  isReadOnly: READ_MCP_RESOURCE_TOOL_META.isReadOnly,
  isConcurrencySafe: () => true,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  async checkPermissions(input: Input, context: ToolUseContext) {
    const denied = mcpServerDenyDecision(
      context.getAppState().toolPermissionContext,
      READ_MCP_RESOURCE_TOOL_NAME,
      input.server,
    )
    if (denied !== null) return denied
    return { behavior: 'allow' as const, updatedInput: input }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: JSON.stringify(output),
    }
  },
  extractSearchText(output: Output): string {
    if (!output || !Array.isArray(output.contents)) return ''
    try {
      return JSON.stringify(output.contents, null, 2)
    } catch (error) {
      passedOver(error)
      return ''
    }
  },
} satisfies ListedToolDef<InputSchema, Output>)
