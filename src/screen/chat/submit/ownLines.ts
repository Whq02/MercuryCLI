const KEPT = 16
const sent = new Map<string, string[]>()

export function noteOwnLine(sessionId: string, text: string): void {
  const lines = sent.get(sessionId) ?? []
  lines.push(text)
  sent.set(sessionId, lines.slice(-KEPT))
}

export function sentHere(sessionId: string, text: string): boolean {
  return sent.get(sessionId)?.includes(text) === true
}
