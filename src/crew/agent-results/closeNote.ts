import type { DeclaredOutcome } from './contracts.js'

export function crewmateCloseNoteOf(declared: DeclaredOutcome): string {
  const parts: string[] = []
  const summary = declared.summary?.replace(/\s+/g, ' ').trim() ?? ''
  if (summary.length > 0) parts.push(summary)
  if (declared.findings !== undefined && declared.findings.length > 0) parts.push(`${declared.findings.length} finding${declared.findings.length === 1 ? '' : 's'}`)
  if (declared.unresolved !== undefined && declared.unresolved.length > 0) parts.push(`${declared.unresolved.length} unresolved: ${declared.unresolved.map(u => u.replace(/\s+/g, ' ').trim()).join('; ')}`)
  if (declared.recommendedNextAction !== undefined && declared.recommendedNextAction.trim().length > 0) parts.push(`next: ${declared.recommendedNextAction.replace(/\s+/g, ' ').trim()}`)
  if (declared.checks !== undefined) parts.push(declared.checks.length === 0 ? 'no checks named' : `checks: ${declared.checks.join(', ')}`)
  return `close note — ${parts.length > 0 ? parts.join(' · ') : 'nothing declared'}`
}
