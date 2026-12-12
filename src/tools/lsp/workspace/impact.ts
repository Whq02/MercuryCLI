import { relative, resolve } from 'node:path'
import { findGitRoot } from '../../../platform/git/gitRoot.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { quote } from '../../../platform/shell/bash/shellQuote.js'
import type { LSPServerManager } from '../../../integrations/lsp/LSPServerManager.js'
import type { ToolUseContext } from '../../kit/tool.js'
import type { LspInput } from '../schemas.js'
import { selectAffected, testFile, type TestCommand } from './affected.js'
import { readGraph, dependants } from './graph.js'
import { scopeFor } from './scope.js'
import { semanticReach } from './semantic.js'

function runFrom(cwd: string, root: string, command: TestCommand): string {
  const dir = toPosixSeparators(relative(cwd, resolve(root, command.cwd)))
  const line = quote(command.argv)
  return dir ? `(cd -- ${quote([dir])} && ${line})` : line
}

export async function projectImpact(input: LspInput, files: string[], cwd: string, manager: LSPServerManager | undefined, context: ToolUseContext) {
  const scope = scopeFor(context, files)
  const repo = findGitRoot(cwd)
  const root = repo && scope.allow(repo) ? repo : cwd
  const display = (file: string): string => toPosixSeparators(relative(root, file)) || '.'
  const graph = await readGraph(root, files, scope)
  const position = input.line && input.character ? { line: input.line - 1, character: input.character - 1 } : undefined
  const semantic = await semanticReach(graph, files, position, manager, context, scope)
  const used = [...new Set(semantic.uses.map(row => row.file))]
  const affected = await selectAffected(graph, files, used, scope)
  const owners = new Set(files.flatMap(graph.owners))
  const dependent = [...dependants(graph, owners)].filter(member => !owners.has(member))
  const gaps = new Set([...semantic.gaps, ...affected.limitations])
  const witnessed = new Set([...semantic.readPrograms, ...used.flatMap(graph.owners)])
  const unread = dependent.filter(unit => !witnessed.has(unit)).map(unit => unit.name).sort()
  if (unread.length) gaps.add(`Dependencies only (not read): ${unread.join(', ')}`)
  if (repo && repo !== root) gaps.add('the repository root is outside the readable workspace; only the current directory was searched')
  const byPackage = new Map<string, string[]>()
  const uses = semantic.uses.sort((a, b) => Number(!!b.caller) - Number(!!a.caller) || a.file.localeCompare(b.file) || a.line - b.line || a.character - b.character)
  const shown = uses.slice(0, input.limit ?? 100)
  if (shown.length < uses.length) gaps.add(`${uses.length - shown.length} more locations not shown; raise limit or ask about one symbol`)
  for (const row of shown) {
    const owner = graph.owners(row.file).map(item => item.name).join(', ') || 'other workspace files'
    const lines = byPackage.get(owner) ?? []
    lines.push(`  ${row.caller ? `caller ${row.caller}` : 'use'} — ${display(row.file)}:${row.line}:${row.character}`)
    byPackage.set(owner, lines)
  }
  const proven = new Set(used.filter(testFile).map(display))
  const candidates = affected.tests.map(path => toPosixSeparators(path)).filter(file => !proven.has(file))
  const programs = semantic.projects.length ? `; ${semantic.projects.length - semantic.unread} dependent program(s) read, ${semantic.unread} not read in full` : ''
  const count = `${semantic.checked} of ${files.length} file(s) returned reference reports, ${files.length - semantic.checked} not answered${programs}`
  const lines = [
    `${gaps.size ? 'Partial: ' : ''}${count}; ${semantic.symbols} symbol(s), ${uses.length} location(s), ${dependent.length} dependent package(s), ${unread.length} not read, ${candidates.length + proven.size} test file(s).`,
    `Sources: ${files.map(display).join(', ')}`,
    `Owners: ${[...owners].map(item => item.name).join(', ') || 'unknown'}`,
    `Dependent packages (transitive): ${dependent.map(item => item.name).sort().join(', ') || 'none found'}`,
  ]
  for (const [name, rows] of byPackage) lines.push(`${name}:`, ...rows)
  if (semantic.projects.length) lines.push('Dependent programs:', ...semantic.projects.map(row => `  ${row}`))
  if (proven.size) lines.push(`Tests with symbol uses: ${[...proven].join(', ')}`)
  if (candidates.length) lines.push(`Candidate tests (imports, names or package selection): ${candidates.join(', ')}`)
  if (affected.commands.length) {
    lines.push('Suggested tests (not run; Cargo and Go select packages):')
    for (const command of affected.commands) lines.push(`  ${runFrom(cwd, root, command)}`)
  }
  if (gaps.size) lines.push('Limits:', ...[...gaps].map(gap => `  ${gap}`))
  return { result: lines.join('\n'), resultCount: uses.length, fileCount: used.length, outcome: gaps.size ? 'indeterminate' : 'succeeded' } as const
}
