import type { ToolCall, ToolChecks, ToolUseContext } from '../kit/tool.js'
import type { ServerResource } from '../../integrations/mcp-shapes/mcpServerRecords.js'
import { logMCPError } from '../../platform/logs/errorLog.js'
import { mcpClientForTools } from '../../integrations/mcp/client/forTools.js'
import { getDenyRuleForMcpServer } from '../../permissions/rules/decision/rules.js'
import { mcpServerDenyDecision } from '../../permissions/rules/ruleReason.js'
import { LIST_MCP_RESOURCES_TOOL_NAME } from './prompt.js'
import type { Input, Output } from './ListMcpResourcesTool.js'

export const listMcpResourcesCall: ToolCall<Input, Output> = async (input, context) => {
  const permissionContext = context.getAppState().toolPermissionContext
  const allClients = context.options.mcpClients ?? []
  const eligible = allClients.filter(
    client => getDenyRuleForMcpServer(permissionContext, client.name) === null,
  )
  const selected = input.server
    ? eligible.filter(client => client.name === input.server)
    : eligible
  if (input.server && selected.length === 0) {
    const available = eligible.map(client => client.name).join(', ')
    throw new Error(`Server "${input.server}" not found. Available servers: ${available}`)
  }
  const { ensureConnectedClient, fetchResourcesForClient } = mcpClientForTools()
  const groups = await Promise.all(
    selected.map(async (client): Promise<ServerResource[]> => {
      if (client.type !== 'connected') return []
      try {
        const connected = await ensureConnectedClient(client)
        const resources: ServerResource[] = await fetchResourcesForClient(connected)
        return resources
      } catch (error) {
        logMCPError(client.name, error)
        if (input.server) throw error
        return []
      }
    }),
  )
  return { data: groups.flat() }
}

export const listMcpResourcesChecks = {
  async checkPermissions(input: Input, context: ToolUseContext) {
    if (input.server !== undefined) {
      const denied = mcpServerDenyDecision(
        context.getAppState().toolPermissionContext,
        LIST_MCP_RESOURCES_TOOL_NAME,
        input.server,
      )
      if (denied) return denied
    }
    return { behavior: 'allow' as const, updatedInput: input }
  },
} satisfies ToolChecks<Input>
