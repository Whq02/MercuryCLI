import { withDeadline } from '../../../platform/async/deadline.js'
import { pullFileDiagnostics } from './pull.js'
import { countBySeverity, displayPathFor, formatDiagnosticLine, sortDiagnostics, STABILIZE_DEADLINE_MS, type LspWireDiagnostic } from './shared.js'
import type { OpEnv } from './types.js'

type Reports = Map<string, { items: LspWireDiagnostic[]; incomplete: boolean }>

export async function collectFeedback(env: OpEnv, paths: string[], afterWrite: boolean): Promise<Reports> {
  const reports: Reports = new Map()
  const end = Date.now() + STABILIZE_DEADLINE_MS
  let next = 0
  async function worker(): Promise<void> {
    while (next < paths.length) {
      const path = paths[next++]!
      const remaining = end - Date.now()
      const fallback = { items: [], incomplete: true }
      reports.set(path, fallback)
      if (remaining <= 0) continue
      try {
        const work = pullFileDiagnostics(env.manager, path, { afterWrite, publishWaitMs: afterWrite ? remaining : 0 })
        const report = await withDeadline(work, remaining, () => undefined)
        if (report?.kind === 'fresh' || report?.kind === 'unchanged') {
          reports.set(path, { items: report.items, incomplete: !!(report.failed?.length || report.unheard?.length) })
        }
      } catch {
        reports.set(path, fallback)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(paths.length, 8) }, worker))
  return reports
}

export function feedbackSummary(env: OpEnv, before: Reports, after: Reports) {
  const details: string[] = []
  const incomplete: string[] = []
  let errors = 0
  let warnings = 0
  let added = 0
  for (const [path, report] of after) {
    const display = displayPathFor(env.cwd, path)
    const counts = countBySeverity(report.items)
    errors += counts.errors
    warnings += counts.warnings
    if (report.incomplete) incomplete.push(display)
    const baseline = before.get(path)
    if (!baseline?.incomplete) added += Math.max(0, counts.errors - countBySeverity(baseline?.items ?? []).errors)
    for (const item of sortDiagnostics(report.items)) {
      if ((item.severity ?? 1) <= 2 && details.length < 40) details.push(formatDiagnosticLine(display, item))
    }
  }
  if (errors + warnings > details.length) details.push(`${errors + warnings - details.length} more diagnostics omitted.`)
  if (incomplete.length) details.push(`Not fully checked: ${incomplete.join(', ')}. Verify with a project check.`)
  const lead = errors > 0 ? `Applied with ${added ? `${added} new error(s)` : `${errors} error(s) reported`}. Use /rewind to undo the change.\n` : ''
  const text = [`Post-apply diagnostics: ${errors} error(s), ${warnings} warning(s) reported across ${after.size} file(s).`, ...details].join('\n')
  return { state: incomplete.length ? 'incomplete' as const : 'fresh' as const, errors, warnings, lead, text }
}
