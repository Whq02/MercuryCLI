import { mcpAuthServerOf, mcpAuthToolMeta } from '../../tools/kit/meta/mcpAuth.js'
import type { ToolView, ToolViewTarget } from './contract.js'

export function mcpAuthToolViewOf(target: ToolViewTarget): ToolView | undefined {
  const serverName = mcpAuthServerOf(target)
  if (serverName === undefined) return undefined
  const meta = mcpAuthToolMeta(serverName)
  return {
    name: meta.name,
    userFacingName: meta.userFacingName,
    renderToolUseMessage: () => `authenticate the ${serverName} MCP server`,
    renderToolUseRejectedMessage: () => null,
    renderToolResultMessage: () => null,
    renderToolUseErrorMessage: () => null,
  }
}
