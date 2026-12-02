import { ROAD_TOOL_RULES, noteStrictRefusal } from '../toolRules.js'
import { STRUCTURED_OUTPUTS_BETA_HEADER } from '../betaHeaders.js'

let refusedBy: object | null = null

export function withStrictTool<Tool extends { name?: string }>(tools: readonly Tool[], betas: string[], model: string, asked: { name: string; schema: unknown } | undefined): readonly Tool[] {
  if (asked === undefined || !ROAD_TOOL_RULES.anthropic.strict({ model, schema: asked.schema }).can) return tools
  if (!tools.some(tool => tool.name === asked.name)) return tools
  if (!betas.includes(STRUCTURED_OUTPUTS_BETA_HEADER)) betas.push(STRUCTURED_OUTPUTS_BETA_HEADER)
  return tools.map(tool => (tool.name === asked.name ? { ...tool, strict: true } : tool))
}

export function noteStrictToolRefusal(tools: readonly unknown[] | undefined, error: unknown): void {
  if (typeof error !== 'object' || error === null || !('status' in error) || error.status !== 400) return
  if (!(tools ?? []).some(tool => (tool as { strict?: unknown } | null)?.strict === true)) return
  const words = error instanceof Error ? error.message : String(error)
  if (!/strict/i.test(words)) return
  refusedBy = error
  noteStrictRefusal('anthropic', words)
}

export function strictToolRefusedBy(error: unknown): boolean {
  return refusedBy !== null && refusedBy === error
}
