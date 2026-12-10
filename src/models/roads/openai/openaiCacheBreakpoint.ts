import type { OpenaiFault } from './openaiWire.js'

const refused = new Set<string>()

export function openaiCacheBreakpointRefused(model: string): boolean {
  return refused.has(model)
}

export function requestCarriesCacheBreakpoint(request: unknown): boolean {
  const input = (request as { input?: unknown } | null)?.input
  if (!Array.isArray(input)) return false
  return input.some(item => {
    const content = (item as { content?: unknown } | null)?.content
    return Array.isArray(content) && content.some(part => (part as { prompt_cache_breakpoint?: unknown } | null)?.prompt_cache_breakpoint !== undefined)
  })
}

export function refuseOpenaiCacheBreakpoint(model: string, fault: Pick<OpenaiFault, 'kind' | 'status' | 'message' | 'inStream'>): boolean {
  if ((fault.kind !== 'http-error' && fault.kind !== 'api-error') || fault.inStream === true || fault.status !== 400 || !fault.message.includes('prompt_cache_breakpoint')) return false
  refused.add(model)
  return true
}
