const DEFERRED_ROSTER = /<system-reminder>\nDeferred tools:[^\n]*\n([\s\S]*?)\n?<\/system-reminder>/g

function stringsIn(value: unknown, out: string[]): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out)
  else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) stringsIn(item, out)
  return out
}

export function listedTools(body: unknown): string[] {
  const tools = (body as { tools?: unknown[] } | null)?.tools
  if (!Array.isArray(tools)) return []
  return tools.flatMap(t => {
    const tool = t as { name?: unknown; function?: { name?: unknown } }
    const name = typeof tool?.name === 'string' ? tool.name : tool?.function?.name
    return typeof name === 'string' && name !== '' ? [name] : []
  })
}

export function deferredTools(body: unknown): string[] {
  const conversation = body as { messages?: unknown; input?: unknown } | null
  const names = new Set<string>()
  for (const text of stringsIn([conversation?.messages, conversation?.input], [])) {
    for (const roster of text.matchAll(DEFERRED_ROSTER)) {
      for (const line of roster[1]!.split('\n')) {
        const name = line.split(' — ')[0]!.trim()
        if (name !== '') names.add(name)
      }
    }
  }
  return [...names]
}

export function reachableTools(body: unknown): string[] {
  return [...new Set([...listedTools(body), ...deferredTools(body)])]
}

export function reachesTool(body: unknown, name: string): boolean {
  return reachableTools(body).includes(name)
}
