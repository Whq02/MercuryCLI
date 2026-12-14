import { publishedReportsFor, subscribePublishedReports } from '../../../integrations/lsp/LSPDiagnosticRegistry.js'
import { documentPath } from '../../../platform/host-os/paths.js'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { withDeadline } from '../../../platform/async/deadline.js'
import { requestFileDiagnostics } from './pull.js'
import { countBySeverity, displayPathFor, formatDiagnosticLine, sortDiagnostics, STABILIZE_DEADLINE_MS, STABILIZE_QUIET_WINDOW_MS, type LspWireDiagnostic } from './shared.js'
import type { OpEnv } from './types.js'

type Reports = Map<string, { items: LspWireDiagnostic[]; incomplete: boolean }>

function settledPublications(env: OpEnv, paths: readonly string[]): Promise<void> {
  const expected = new Map<string, Set<string>>()
  const missing = new Map<string, Set<string>>()
  for (const path of paths) {
    const names = env.manager.getServersForFile(path).filter(server => !server.capabilities?.diagnosticProvider).map(server => server.name)
    if (!names.length) continue
    const key = documentPath(path)
    expected.set(key, new Set(names))
    const pending = new Set(names)
    for (const report of publishedReportsFor(key)) if (report.sinceWrite) pending.delete(report.serverName)
    if (pending.size) missing.set(key, pending)
  }
  if (!expected.size) return Promise.resolve()
  return new Promise(resolve => {
    let quiet: NodeJS.Timeout | undefined
    const finish = () => {
      if (quiet) stopTimeout(quiet)
      stopTimeout(deadline)
      unsubscribe()
      resolve()
    }
    const deadline = startTimeout(finish, STABILIZE_DEADLINE_MS)
    const settle = () => {
      if (quiet) stopTimeout(quiet)
      if (!missing.size) quiet = startTimeout(finish, STABILIZE_QUIET_WINDOW_MS)
    }
    const unsubscribe = subscribePublishedReports(({ file, serverName }) => {
      const key = documentPath(file.uri)
      if (!expected.get(key)?.has(serverName)) return
      const pending = missing.get(key)
      if (pending?.delete(serverName) && !pending.size) missing.delete(key)
      settle()
    })
    settle()
  })
}

export async function collectFeedback(env: OpEnv, paths: string[], afterWrite: boolean): Promise<Reports> {
  const reports: Reports = new Map()
  const end = Date.now() + STABILIZE_DEADLINE_MS
  const settled = afterWrite && paths.length > 1 ? settledPublications(env, paths) : undefined
  const readers = new Map<string, Awaited<ReturnType<typeof requestFileDiagnostics>>>()
  let next = 0
  async function worker(): Promise<void> {
    while (next < paths.length) {
      const path = paths[next++]!
      reports.set(path, { items: [], incomplete: true })
      const remaining = end - Date.now()
      if (remaining <= 0) continue
      try {
        const read = await withDeadline(requestFileDiagnostics(env.manager, path), remaining, () => undefined)
        if (read) readers.set(path, read)
      } catch {
        continue
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(paths.length, 8) }, worker))
  await settled
  const publishWaitMs = afterWrite && !settled ? Math.max(0, end - Date.now()) : 0
  await Promise.all([...readers].map(async ([path, read]) => {
    const report = await read({ afterWrite, publishWaitMs })
    if (report.kind === 'fresh' || report.kind === 'unchanged') {
      reports.set(path, { items: report.items, incomplete: !!(report.failed?.length || report.unheard?.length) })
    }
  }))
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
