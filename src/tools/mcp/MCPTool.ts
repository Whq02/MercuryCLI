import { z } from 'zod/v4'
import { listedTool, type ListedToolDef } from '../kit/listedTool.js'
import type { MCPProgress } from '../kit/toolProgress.js'
import { lazySchema } from '../../platform/primitives/lazySchema.js'
import { MCP_TOOL_NAME } from '../kit/names/mcp.js'
import { DESCRIPTION, PROMPT } from './prompt.js'

export const inputSchema = lazySchema(() => z.looseObject({}))
const outputSchema = lazySchema(() => z.string().describe('The MCP call\'s pass-through result text'))
export type Input = z.infer<ReturnType<typeof inputSchema>>
export type Output = z.infer<ReturnType<typeof outputSchema>>

export const MCPTool = listedTool({
  name: MCP_TOOL_NAME,
  userFacingName: () => MCP_TOOL_NAME,
  isMcp: true,
  isOpenWorld: () => false,
  maxResultSizeChars: 100_000,
  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },
  mapToolResultToToolResultBlockParam: (content: Output, tool_use_id: string) => ({ type: 'tool_result' as const, tool_use_id, content }),
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  async checkPermissions() {
    return { behavior: 'passthrough' as const, message: 'MCP tool requires permission' }
  },
} satisfies ListedToolDef<ReturnType<typeof inputSchema>, Output, MCPProgress>)
