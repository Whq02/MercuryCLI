import { zodToJsonSchema } from '../../../platform/primitives/zodToJsonSchema.js'
import type { Tool } from '../../../tools/kit/tool.js'
import type { RelayToolFacts, RelayToolRow } from '../relayWire.js'

function toolFacts(tool: Tool): RelayToolFacts {
  return {
    aliases: tool.aliases,
    isMcp: tool.isMcp,
    isLsp: tool.isLsp,
    mcpInfo: tool.mcpInfo === undefined ? undefined : { serverName: tool.mcpInfo.serverName, toolName: tool.mcpInfo.toolName },
    strict: tool.strict,
    shouldDefer: tool.shouldDefer,
    alwaysLoad: tool.alwaysLoad,
    loadInFullOnCloud: tool.loadInFullOnCloud,
    searchHint: tool.searchHint,
    searchKeywords: tool.searchKeywords === undefined ? undefined : [...tool.searchKeywords],
    keepEmptyInputs: tool.keepEmptyInputs === undefined ? undefined : [...tool.keepEmptyInputs],
    straightQuoteInputs: tool.straightQuoteInputs === undefined ? undefined : [...tool.straightQuoteInputs],
  }
}

export async function relayToolRow(tool: Tool, prompt: Parameters<Tool['prompt']>[0]): Promise<RelayToolRow> {
  const promptText = await tool.prompt(prompt)
  const wireDescription = tool.wireDescription?.(promptText)
  return {
    name: tool.name,
    prompt: promptText,
    ...(wireDescription === undefined ? {} : { wireDescription }),
    schema: tool.inputJSONSchema === undefined
      ? { zod: zodToJsonSchema(tool.inputSchema) }
      : { explicit: tool.inputJSONSchema as Record<string, unknown> },
    facts: toolFacts(tool),
  }
}
