import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import type { CanUseToolFn, ToolUseContext } from '../../kit/tool.js'
import { quote } from '../../../platform/shell/bash/shellQuote.js'
import { displayPathFor, formatDiagnosticLine } from '../mercury-ops/shared.js'
import { checkCommand } from './checkCommand.js'
import { cargoDiagnosticRoot, checksFor, type ProjectCheck } from './checkPlans.js'
import { compilerFindings } from './compilerOutput.js'
import { scopeFor } from './scope.js'

export async function projectCheck(paths: string[], root: string, context: ToolUseContext, canUseTool: CanUseToolFn) {
  const plans = new Map<string, ProjectCheck>()
  const skipped: string[] = []
  const ran: string[] = []
  const lines: string[] = []
  const files = new Set<string>()
  let errors = 0
  let warnings = 0
  let partial = 0
  let failed = false
  const scope = scopeFor(context, paths)
  for (const path of paths.length ? paths : [root]) {
    scope.signal.throwIfAborted()
    try {
      const before = skipped.length
      const checks = await checksFor(await realpath(path), scope, skipped)
      if (!checks.length && skipped.length === before) skipped.push(`${relative(root, path) || '.'}: no project checker found; pass a configured project directory`)
      for (const check of checks) plans.set(`${check.cwd}\0${quote(check.argv)}`, check)
    } catch (error) {
      scope.signal.throwIfAborted()
      skipped.push(`${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const plan of plans.values()) {
    scope.signal.throwIfAborted()
    const command = quote(plan.argv)
    const label = `${relative(root, plan.cwd) || '.'}: ${command}`
    if (plan.missing) {
      skipped.push(`${label} — ${plan.missing}`)
      continue
    }
    const result = await checkCommand(command, plan.cwd, context, canUseTool)
    if (result.code === null) {
      skipped.push(`${label} — ${result.incomplete ?? 'no exit status'}`)
      continue
    }
    ran.push(`${label} (exit ${result.code})`)
    if (result.code !== 0) failed = true
    const { rows, incomplete } = compilerFindings(plan.source, result.output)
    let origin = plan.cwd
    if (plan.source === 'cargo' && rows.length) {
      try {
        origin = await cargoDiagnosticRoot(plan.cwd, scope)
      } catch (error) {
        scope.signal.throwIfAborted()
        partial++
        lines.push(`  ${label} — could not establish the Cargo workspace root: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const { file, item } of rows) {
      const display = displayPathFor(root, resolve(origin, file))
      files.add(display)
      if (item.severity === 2) warnings++
      if (item.severity === 1) errors++
      lines.push(`  ${formatDiagnosticLine(display, item)}`)
    }
    const missing = result.incomplete ?? incomplete
    if (missing) {
      partial++
      lines.push(`  ${label} — ${missing}`)
    }
    if (result.code !== 0 && !rows.some(row => row.item.severity === 1)) lines.push(result.output.trim().slice(-2400) || 'Checker failed without diagnostic output.')
  }
  const outcome = failed || errors ? 'failed' : skipped.length || partial ? 'indeterminate' : 'succeeded'
  const coverage = skipped.length || partial ? `Partial: ${ran.length} ran, ${skipped.length} not run${partial ? `, ${partial} incomplete reports` : ''}. ` : ''
  const summary = `${coverage}Ran: ${ran.join('; ') || 'none'}. Not run: ${skipped.join('; ') || 'none'}.`.replace(/[\r\n]+/g, ' ')
  const result = [summary, `${errors} error(s), ${warnings} warning(s) in ${files.size} file(s) with reported locations.`, ...lines].join('\n')
  return { result, outcome, resultCount: errors + warnings, fileCount: files.size } as const
}
