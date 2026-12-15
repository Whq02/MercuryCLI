import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import stripAnsi from 'strip-ansi'
import { relativeKey } from '../../../platform/host-os/paths.js'
import { sliceTailAtGrapheme } from '../../../platform/text/textSegments.js'
import type { CanUseToolFn, ToolUseContext } from '../../kit/tool.js'
import { quote } from '../../../platform/shell/bash/shellQuote.js'
import { exitLine } from '../../shell/commandSemantics.js'
import { displayPathFor, formatDiagnosticLine } from '../mercury-ops/shared.js'
import { checkCommand } from './checkCommand.js'
import { cargoDiagnosticRoot, checksFor, type ProjectCheck } from './checkPlans.js'
import { compilerFindings } from './compilerOutput.js'
import { scopeFor } from './scope.js'

function checkerFailure(label: string, code: number, output: string): string {
  const text = stripAnsi(output).trim()
  const last = text.lastIndexOf('\n') + 1
  const words = text.slice(last) === exitLine(code, false) ? text.slice(0, last).trimEnd() : text
  return words ? `  Last output from ${label}:\n${sliceTailAtGrapheme(words, 2400)}` : `  ${label} failed without diagnostic output.`
}

export async function projectCheck(paths: string[], root: string, context: ToolUseContext, canUseTool: CanUseToolFn) {
  const plans = new Map<string, ProjectCheck>()
  const skipped: string[] = []
  const ran: string[] = []
  const lines: string[] = []
  const failures: string[] = []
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
      if (!checks.length && skipped.length === before) skipped.push(`${relativeKey(root, path) || '.'}: no project checker found; pass a configured project directory`)
      for (const check of checks) plans.set(`${check.cwd}\0${quote(check.argv)}`, check)
    } catch (error) {
      scope.signal.throwIfAborted()
      skipped.push(`${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const plan of plans.values()) {
    scope.signal.throwIfAborted()
    const command = quote(plan.argv)
    const label = `${relativeKey(root, plan.cwd) || '.'}: ${command}`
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
    if (result.code !== 0 && !rows.some(row => row.item.severity === 1)) failures.push(checkerFailure(label, result.code, result.output))
  }
  const outcome = failed || errors ? 'failed' : skipped.length || partial ? 'indeterminate' : 'succeeded'
  const coverage = skipped.length || partial ? `Partial: ${ran.length} ran, ${skipped.length} not run${partial ? `, ${partial} incomplete report${partial === 1 ? '' : 's'}` : ''}. ` : ''
  const summary = `${outcome === 'failed' ? 'Check failed. ' : ''}${coverage}Ran: ${ran.join('; ') || 'none'}. Not run: ${skipped.join('; ') || 'none'}.`.replace(/[\r\n]+/g, ' ')
  const counts = failed && !errors ? [] : [`${errors} error(s), ${warnings} warning(s) in ${files.size} file(s) with reported locations.`]
  const result = [summary, ...failures, ...counts, ...lines].join('\n')
  return { result, outcome, resultCount: errors + warnings, fileCount: files.size } as const
}
