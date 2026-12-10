import { useMemo, useSyncExternalStore } from 'react'
import type { ToolPermissionContext, Tools } from '../../tools/kit/tool.js'
import { assembleToolPool } from '../../tools/kit/toolList.js'
import { mergeAndFilterTools } from '../../engine/tool-dispatch/toolPool.js'
import { subscribeThroughFocused } from '../../engine/connector/focusedConnector.js'
import { isLspToolMounted } from '../../integrations/lsp/lspFacts.js'

const subscribeSessionFacts = subscribeThroughFocused((connector, listener) => connector.subscribeModel(listener))

export function useMergedTools(
  initialTools: Tools,
  mcpTools: Tools,
  toolPermissionContext: ToolPermissionContext,
): Tools {
  const lspMounted = useSyncExternalStore(subscribeSessionFacts, isLspToolMounted)
  return useMemo(() => {
    const assembled = assembleToolPool(toolPermissionContext, mcpTools)
    return mergeAndFilterTools(initialTools, assembled, toolPermissionContext.mode)
  }, [initialTools, mcpTools, toolPermissionContext, lspMounted])
}
