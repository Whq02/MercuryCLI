import { buildMcpToolName } from '../../../integrations/mcp-shapes/mcpToolNames.js'
import { MCP_AUTH_TOOL_NAME } from '../names/mcpAuth.js'
import type { ToolMeta } from '../toolMeta.js'

export interface McpAuthInfo {
  serverName: string
  toolName: typeof MCP_AUTH_TOOL_NAME
  signIn: true
}

export function mcpAuthInfo(serverName: string): McpAuthInfo {
  return { serverName, toolName: MCP_AUTH_TOOL_NAME, signIn: true }
}

export function mcpAuthServerOf(target: { mcpInfo?: { serverName: string; signIn?: boolean } }): string | undefined {
  return target.mcpInfo?.signIn === true ? target.mcpInfo.serverName : undefined
}

export function mcpAuthToolMeta(serverName: string): ToolMeta<Record<string, unknown>> {
  return {
    name: buildMcpToolName(serverName, MCP_AUTH_TOOL_NAME),
    userFacingName: () => `${serverName} authenticate (MCP)`,
    isReadOnly: () => false,
  }
}
