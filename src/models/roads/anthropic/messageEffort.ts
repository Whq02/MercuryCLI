import type { EffortLevel } from '../../effort/effortLadder.js'

type MessageEffortStep = { after: number; effort: EffortLevel }

const refusals = new Map<string, object>()

export function messageEffortSteps(
  model: string,
  rows: readonly { type: string; replyEffort?: EffortLevel }[],
  sessionEffort: string | null | undefined,
): MessageEffortStep[] {
  if (refusals.has(model)) return []
  const steps: MessageEffortStep[] = []
  let standing = sessionEffort
  rows.forEach((row, after) => {
    if (row.replyEffort === undefined || row.replyEffort === standing) return
    standing = row.replyEffort
    steps.push({ after, effort: row.replyEffort })
  })
  return steps
}

export function messageEffortRow(effort: EffortLevel): { role: 'system'; content: []; output_config: { effort: EffortLevel } } {
  return { role: 'system', content: [], output_config: { effort } }
}

export function withMessageEffort<Row>(rows: readonly Row[], steps: readonly MessageEffortStep[], rowOf: (effort: EffortLevel) => Row): readonly Row[] {
  if (steps.length === 0) return rows
  const out: Row[] = []
  rows.forEach((row, index) => {
    out.push(row)
    for (const step of steps) if (step.after === index) out.push(rowOf(step.effort))
  })
  return out
}

function isMessageEffortRow(row: unknown): boolean {
  return typeof row === 'object' && row !== null && 'role' in row && row.role === 'system' && 'output_config' in row
}

function refusesTheField(error: unknown): error is object {
  if (typeof error !== 'object' || error === null || !('status' in error) || error.status !== 400) return false
  return 'message' in error && typeof error.message === 'string' && /\boutput_config\b/.test(error.message)
}

export function noteMessageEffortRefusal(model: string, messages: readonly unknown[], error: unknown): void {
  if (refusals.has(model) || !refusesTheField(error) || !messages.some(isMessageEffortRow)) return
  refusals.set(model, error)
}

export function messageEffortRefusedBy(error: unknown): boolean {
  for (const refusal of refusals.values()) if (refusal === error) return true
  return false
}
