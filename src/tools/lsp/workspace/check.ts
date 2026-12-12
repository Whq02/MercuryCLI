import { existsSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { parse } from 'jsonc-parser'
import stripAnsi from 'strip-ansi'
import { z } from 'zod/v4'
import type { CanUseToolFn, ToolUseContext } from '../../kit/tool.js'
import { quote } from '../../../platform/shell/bash/shellQuote.js'
import { whichSync } from '../../../platform/processes/which.js'
import { displayPathFor, formatDiagnosticLine, type LspWireDiagnostic } from '../mercury-ops/shared.js'
import { checkCommand } from './checkCommand.js'

type ProjectCheck = { cwd: string; source: 'tsc' | 'cargo'; argv: string[]; missing?: string }
type Finding = { file: string; item: LspWireDiagnostic }

async function checksFor(path: string): Promise<ProjectCheck[]> {
  const folder = (await stat(path)).isDirectory()
  const cwd = folder ? path : dirname(path)
  const wants = (name: string): boolean => (folder || basename(path) === name) && existsSync(join(cwd, name))
  const plans: ProjectCheck[] = []
  if (wants('tsconfig.json')) {
    const config: unknown = parse(await readFile(join(cwd, 'tsconfig.json'), 'utf8'), [], { allowTrailingComma: true })
    const build = !!config && typeof config === 'object' && 'references' in config && Array.isArray(config.references) && config.references.length > 0
    const bin = existsSync(join(cwd, 'node_modules/.bin/tsc')) ? './node_modules/.bin/tsc' : 'tsc'
    plans.push({ cwd, source: 'tsc', argv: [bin, ...(build ? ['-b'] : ['-p', 'tsconfig.json', '--noEmit']), '--pretty', 'false'],
      ...(bin === 'tsc' && !whichSync(bin) ? { missing: 'tsc not found; install with npm install --save-dev typescript' } : {}) })
  }
  if (wants('Cargo.toml')) plans.push({ cwd, source: 'cargo', argv: ['cargo', 'check', '--workspace', '--all-targets', '--message-format=json'],
    ...(!whichSync('cargo') ? { missing: 'cargo not found; install the Rust toolchain from https://rustup.rs' } : {}) })
  return plans
}

const cargoMessage = z.object({
  reason: z.literal('compiler-message'),
  message: z.object({ message: z.string(), level: z.enum(['error', 'warning']), code: z.object({ code: z.string() }).nullish(),
    spans: z.array(z.object({ file_name: z.string(), line_start: z.number(), column_start: z.number(), is_primary: z.boolean() })) }),
})

function finding(file: string, line: number, column: number, source: string, code: string, level: string, message: string): Finding {
  const start = { line: Math.max(0, line - 1), character: Math.max(0, column - 1) }
  return { file, item: { range: { start, end: start }, source, code, message, severity: level === 'warning' ? 2 : 1 } }
}

function compilerFindings(source: ProjectCheck['source'], output: string): Finding[] {
  const found: Finding[] = []
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    if (source === 'tsc') {
      const match = /^(?:(.+)\((\d+),(\d+)\): )?(error|warning) (TS\d+): (.+)$/.exec(line)
      if (match) found.push(finding(match[1] ?? 'tsconfig.json', Number(match[2] ?? 1), Number(match[3] ?? 1), 'tsc', match[5]!, match[4]!, match[6]!))
    } else if (line.startsWith('{')) {
      const parsed = cargoMessage.safeParse(parse(line))
      if (!parsed.success) continue
      const { message } = parsed.data
      const at = message.spans.find(span => span.is_primary) ?? message.spans[0]
      if (at) found.push(finding(at.file_name, at.line_start, at.column_start, 'rustc', message.code?.code ?? message.level, message.level, message.message))
    }
  }
  return found
}

export async function projectCheck(paths: string[], root: string, context: ToolUseContext, canUseTool: CanUseToolFn) {
  const plans = new Map<string, ProjectCheck>()
  const skipped: string[] = []
  const ran: string[] = []
  const lines: string[] = []
  const files = new Set<string>()
  let errors = 0
  let warnings = 0
  let failed = false
  for (const path of paths.length ? paths : [root]) {
    context.abortController.signal.throwIfAborted()
    try {
      const checks = await checksFor(await realpath(path))
      if (!checks.length) skipped.push(`${relative(root, path) || '.'}: no project checker found; pass a configured project directory`)
      for (const check of checks) plans.set(`${check.cwd}\0${quote(check.argv)}`, check)
    } catch (error) {
      skipped.push(`${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  for (const plan of plans.values()) {
    context.abortController.signal.throwIfAborted()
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
    const rows = compilerFindings(plan.source, result.output)
    for (const { file, item } of rows) {
      const display = displayPathFor(root, resolve(plan.cwd, file))
      files.add(display)
      if (item.severity === 2) warnings++
      else errors++
      lines.push(`  ${formatDiagnosticLine(display, item)}`)
    }
    if (result.incomplete) lines.push(result.incomplete)
    if (result.code !== 0 && !rows.some(row => row.item.severity === 1)) lines.push(result.output.trim().slice(-2400) || 'Checker failed without diagnostic output.')
  }
  const outcome = failed || errors ? 'failed' : skipped.length ? 'indeterminate' : 'succeeded'
  const coverage = skipped.length ? `Partial: ${ran.length} ran, ${skipped.length} not run. ` : ''
  const summary = `${coverage}Ran: ${ran.join('; ') || 'none'}. Not run: ${skipped.join('; ') || 'none'}.`
  const result = [summary, `${errors} error(s), ${warnings} warning(s) in ${files.size} file(s) with reported locations.`, ...lines].join('\n')
  return { result, outcome, resultCount: errors + warnings, fileCount: files.size } as const
}
