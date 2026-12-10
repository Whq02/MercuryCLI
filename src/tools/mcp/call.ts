import type { ToolCall } from '../kit/tool.js'
import type { Input, Output } from './MCPTool.js'

export const mcpCall: ToolCall<Input, Output> = async () => {
  throw new Error('MCP tool shell was called directly — the client must clone it per discovered tool')
}
