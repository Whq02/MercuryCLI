import { createHash } from 'node:crypto'
import { mapWithConcurrency } from '../../../platform/async/concurrency.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import type { LspWireDiagnostic } from './shared.js'
import type { Dirent } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { LSP_ONE_LINE_MAX } from '../../../integrations/lsp/failureWords.js'
import { isLspStartFailure } from '../../../integrations/lsp/LSPServerInstance.js'
import { collapseAndClip } from '../../../platform/text/strings.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import { foldCaseInsensitivePath } from '../../../platform/host-os/paths.js'
import type { MercuryLspOpOutput, OpEnv } from './types.js'
import { IGNORED_WALK_DIRS, displayPathFor, sortDiagnostics, formatDiagnosticLine, countBySeverity, syncFileFromDisk } from './shared.js'
import { remedyForUnclaimedExtension, pullFileDiagnostics, unavailableWords } from './pull.js'

const DIAGNOSTIC_BATCH_SIZE = 8
const WORKSPACE_SLICE_MS = 30_000

export async function opWorkspaceDiagnostics(env: OpEnv): Promise<MercuryLspOpOutput> {
  const paths = env.input.paths ?? []
  const seen = new Set<string>()
  const included: string[] = []
  const unclaimed: string[] = []
  const unreadable: string[] = []
  const approved = new Set(paths.map(path => resolve(env.cwd, path)))
  const canRead = (filePath: string): boolean => {
    const { behavior } = checkReadPermissionForTool(env.tool, { filePath }, env.context.getAppState().toolPermissionContext)
    return behavior === 'allow' || (behavior === 'ask' && approved.has(filePath))
  }
  const signal = env.context.abortController.signal

  const includeFile = (abs: string, physical: string): void => {
    const key = foldCaseInsensitivePath(physical)
    if (seen.has(key)) return
    seen.add(key)
    if (!env.manager.getServerForFile(abs)) {
      unclaimed.push(abs)
    } else if (!canRead(abs)) {
      unreadable.push(abs)
    } else {
      included.push(abs)
    }
  }

  const walkDirectory = async (dir: string, physical: string): Promise<void> => {
    signal.throwIfAborted()
    const key = foldCaseInsensitivePath(physical)
    if (seen.has(key)) return
    seen.add(key)
    if (!canRead(dir)) {
      unreadable.push(dir)
      return
    }
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      unreadable.push(dir)
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const files: string[] = []
    const subdirectories: string[] = []
    for (const entry of entries) {
      const child = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        if (IGNORED_WALK_DIRS.has(entry.name)) continue
        subdirectories.push(child)
      } else if (entry.isFile()) {
        files.push(child)
      }
    }
    for (const file of files) {
      includeFile(file, resolve(physical, basename(file)))
    }
    for (const subdirectory of subdirectories) {
      await walkDirectory(subdirectory, resolve(physical, basename(subdirectory)))
    }
  }

  for (const raw of paths) {
    signal.throwIfAborted()
    const abs = resolve(env.cwd, raw)
    let physical: string
    let stats
    try {
      physical = await realpath(abs)
      stats = await stat(abs)
    } catch {
      unreadable.push(abs)
      continue
    }
    if (stats.isDirectory()) await walkDirectory(abs, physical)
    else includeFile(abs, physical)
  }

  const listed = (items: string[]): string => {
    const shown = items.slice(0, 5).map(p => displayPathFor(env.cwd, p))
    return `${shown.join(', ')}${items.length > 5 ? ` (+${items.length - 5} more)` : ''}`
  }

  if (included.length === 0) {
    const reasons: string[] = []
    if (unclaimed.length > 0) {
      const byExtension = new Map<string, string[]>()
      for (const p of unclaimed) {
        const ext = extname(p).toLowerCase() || basename(p)
        byExtension.set(ext, [...(byExtension.get(ext) ?? []), p])
      }
      for (const [ext, files] of byExtension) {
        reasons.push(`no language server claims '${ext}' files in this session (${listed(files)}) — ${remedyForUnclaimedExtension(ext, env.cwd)}`)
      }
    }
    if (unreadable.length > 0) reasons.push(`${listed(unreadable)}: not found or unreadable`)
    if (reasons.length === 0) reasons.push('no paths were given')
    return {
      result: `Partial: 0 checked, ${unclaimed.length + unreadable.length} not checked. Nothing was checked: ${reasons.join('; ')}`,
      resultCount: 0,
      fileCount: 0,
      effect: {
        outcome: 'failed',
        changedPaths: [],
        evidence: collapseAndClip(reasons[0] ?? 'no claimed files', LSP_ONE_LINE_MAX),
        details: { checked: 0, unclaimed: unclaimed.length, unreadable: unreadable.length },
      },
    }
  }

  included.sort()
  const fingerprint = createHash('sha256').update(included.join('\0')).digest('hex').slice(0, 16)
  const start = env.input.cursor ? Number(env.input.cursor.split(':')[0]) : 0
  if (env.input.cursor && (!Number.isSafeInteger(start) || start < 1 || start >= included.length || `${start}:${fingerprint}` !== env.input.cursor)) {
    const result = `Partial: 0 checked, ${included.length + unclaimed.length + unreadable.length} not checked. The file set changed or the cursor is invalid; repeat without cursor.`
    return { result, fileCount: 0, resultCount: 0, effect: { outcome: 'failed', evidence: result, changedPaths: [] } }
  }
  let errors = 0
  let warnings = 0
  let totalDiagnostics = 0
  let filesWithFindings = 0
  let answered = 0
  let partly = 0
  let indeterminate = 0
  const failedServers = new Map<string, string>()
  const remedies = new Set<string>()
  const lines: string[] = []
  const notChecked = (display: string, words: { what: string; remedy: string; servers: Array<{ server: string; cause: string }> }): void => {
    lines.push(`  not checked: ${display} — ${words.what}`)
    for (const failure of words.servers) failedServers.set(failure.server, failure.cause)
    if (words.remedy !== '') remedies.add(words.remedy)
  }
  const inspect = async (abs: string, items?: LspWireDiagnostic[] | null) => {
    if (items) {
      const pulled: Awaited<ReturnType<typeof pullFileDiagnostics>> = { kind: 'fresh', items, docVersion: undefined }
      return { abs, pulled, failure: undefined }
    }
    try {
      await syncFileFromDisk(env.manager, abs, env.context)
      return { abs, pulled: await pullFileDiagnostics(env.manager, abs) }
    } catch (error) {
      const primary = env.manager.getServerForFile(abs)
      const failure = isLspStartFailure(error) && primary !== undefined
        ? unavailableWords([{ server: primary, stage: 'start', cause: error.lspCause, startFailure: error }], abs, env.cwd)
        : { what: error instanceof Error ? error.message : String(error), remedy: '', servers: [] }
      return { abs, failure }
    }
  }
  const batchable = (abs: string): boolean => {
    const servers = env.manager.getServersForFile(abs)
    return servers.length === 1 && servers[0]?.name === 'mercury-ts' && servers[0].config.source === 'mercury-builtin' && !env.manager.isFileOpen(abs)
  }
  let batched = 0
  const until = performance.now() + WORKSPACE_SLICE_MS
  const stop = Math.min(included.length, start + (env.input.limit ?? included.length))
  let next = start
  do {
    signal.throwIfAborted()
    let end = next
    while (end < Math.min(stop, next + 128) && batchable(included[end]!)) end++
    let batch: (LspWireDiagnostic[] | null)[] | undefined
    if (end > next + 1) {
      try {
        batch = await env.manager.sendRequest(included[next]!, 'mercury/batchDiagnostics', { files: included.slice(next, end) })
      } catch (error) {
        signal.throwIfAborted()
        passedOver(error)
      }
    }
    batched += batch?.filter(items => items !== null).length ?? 0
    const files = included.slice(next, batch?.length ? end : Math.min(stop, next + DIAGNOSTIC_BATCH_SIZE))
    const reports = await mapWithConcurrency(files, DIAGNOSTIC_BATCH_SIZE, (abs, index) => inspect(abs, batch?.[index]))
    next += reports.length
    for (const { abs, pulled, failure } of reports) {
      const display = displayPathFor(env.cwd, abs)
      if (!pulled) {
        notChecked(display, failure)
        continue
      }
      if (pulled.kind === 'fresh' || pulled.kind === 'unchanged') {
        answered++
        if (pulled.items.length > 0) {
          filesWithFindings++
          const counts = countBySeverity(pulled.items)
          errors += counts.errors
          warnings += counts.warnings
          totalDiagnostics += pulled.items.length
          for (const item of sortDiagnostics(pulled.items)) {
            lines.push(`  ${formatDiagnosticLine(display, item)}`)
          }
        }
        if (pulled.failed && pulled.failed.length > 0) {
          const words = unavailableWords(pulled.failed, abs, env.cwd)
          lines.push(`  partly checked: ${display} — ${words.what}`)
          for (const failure of words.servers) failedServers.set(failure.server, failure.cause)
        }
        if (pulled.unheard && pulled.unheard.length > 0) lines.push(`  partly checked: ${display} — no report from ${pulled.unheard.join(', ')}`)
        if ((pulled.failed?.length ?? 0) > 0 || (pulled.unheard?.length ?? 0) > 0) partly++
      } else if (pulled.kind === 'unavailable') {
        notChecked(display, unavailableWords(pulled.failed, abs, env.cwd))
      } else if (pulled.kind === 'unsupported') {
        indeterminate++
        lines.push(`  indeterminate: ${display} — ${pulled.pushOnly.join(', ')} publish${pulled.pushOnly.length === 1 ? 'es' : ''} diagnostics instead of answering requests, and no report arrived within 5 s`)
      } else if (pulled.kind === 'no-claimant') {
        indeterminate++
        lines.push(`  indeterminate: ${display} — no language server claims this extension (nothing to pull)`)
      } else {
        indeterminate++
        lines.push(`  indeterminate: ${display} — ${pulled.detail}`)
      }
    }
  } while (next < stop && (included.length <= 500 || performance.now() < until))

  const truncated = next < included.length
  const attempted = next - start
  const remaining = included.length - next
  const notSeen = remaining + attempted - answered + unclaimed.length + unreadable.length
  const failedFiles = attempted - answered - indeterminate
  const leftOut = [
    ...(truncated ? [`${remaining} left; repeat these paths with cursor:"${next}:${fingerprint}"`] : []),
    ...(unclaimed.length > 0 ? [`${unclaimed.length} not claimed by any language server (${listed(unclaimed)})`] : []),
    ...(unreadable.length > 0 ? [`${unreadable.length} not found or unreadable (${listed(unreadable)})`] : []),
  ]
  const indeterminateNote = indeterminate > 0 ? `, ${indeterminate} indeterminate` : ''
  const notCheckedNote = failedFiles > 0 ? `, ${failedFiles} not checked` : ''
  const partlyNote = partly > 0 ? ` (${partly} of them partly)` : ''
  const complete = notSeen === 0 && partly === 0 && start === 0
  const prefix = complete ? '' : `Partial: ${answered - partly} checked, ${notSeen} not checked${partly ? `, ${partly} partly checked` : ''}${start ? `, ${start} earlier files not repeated` : ''}. `
  let summary = `${prefix}${answered} of ${attempted} file(s) checked${partlyNote} — ${errors} error(s), ${warnings} warning(s) in ${filesWithFindings} file(s)${indeterminateNote}${notCheckedNote}`
  if (lines.length === 0) summary += complete ? ' — all clean.' : ' — no diagnostics in the files checked.'
  if (batched) summary += `\nTypeScript project: ${batched} file(s) checked in batches.`
  if (leftOut.length > 0) summary += `\nNot checked: ${leftOut.join('; ')}.`
  const helps = remedies.size > 0 ? `\nWhat helps: ${[...remedies].join('; ')}.` : ''
  const noneAnswered = answered === 0 && failedFiles > 0
  return {
    result: (lines.length > 0 ? `${summary}\n${lines.join('\n')}` : summary) + helps,
    resultCount: totalDiagnostics,
    fileCount: attempted,
    effect: {
      outcome: noneAnswered ? 'failed' : complete ? 'succeeded' : 'indeterminate',
      changedPaths: [],
      evidence: noneAnswered ? (lines[0] ?? 'no file answered').trim() : `${errors} error(s), ${warnings} warning(s) across ${answered} of ${attempted} file(s), ${notSeen} not checked`,
      details: { truncated, remaining, checked: answered, partly, unclaimed: unclaimed.length, unreadable: unreadable.length, indeterminate, notChecked: failedFiles, ...(failedServers.size > 0 ? { serverFailures: [...failedServers].map(([server, cause]) => ({ server, cause })) } : {}) },
    },
  }
}
