import { zodToJsonSchema } from '../../../platform/primitives/zodToJsonSchema.js'
import type { Tool } from '../../../tools/kit/tool.js'
import type { RelayToolRow } from '../relayWire.js'

function isData(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'object' || depth > 16) return false
  if (Array.isArray(value)) return value.every(item => isData(item, depth + 1))
  const prototype: unknown = Object.getPrototypeOf(value)
  return (prototype === Object.prototype || prototype === null) && Object.values(value).every(item => isData(item, depth + 1))
}

function toolFacts(tool: Tool): Record<string, unknown> {
  const facts: Record<string, unknown> = {}
  for (const key of Object.keys(tool)) {
    if (key === 'name' || key === 'inputSchema' || key === 'inputJSONSchema' || key === 'outputSchema') continue
    const value: unknown = Reflect.get(tool, key)
    if (value !== undefined && isData(value)) facts[key] = value
  }
  return facts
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
