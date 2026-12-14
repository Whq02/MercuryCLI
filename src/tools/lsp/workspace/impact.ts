import { isAbsolute, relative, resolve } from 'node:path'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import { findGitRoot } from '../../../platform/git/gitRoot.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { quote } from '../../../platform/shell/bash/shellQuote.js'
import type { LSPServerManager } from '../../../integrations/lsp/LSPServerManager.js'
import type { ToolUseContext } from '../../kit/tool.js'
import type { LspInput } from '../schemas.js'
import { selectAffected, type Affected, type TestCommand } from './affected.js'
import { inside } from './files.js'
import { readGraph, dependants } from './graph.js'
import { scopeFor } from './scope.js'
import { semanticReach } from './semantic.js'
import { TEST_MAP, declaredTests } from './testMap.js'

const reached: ReadonlyArray<[Affected['suggestions'][number]['basis'], string]> = [
  ['symbol', 'Tests with symbol uses'],
  ['changed', 'Changed tests'],
  ['imports', 'Tests that import the change'],
  ['declared', `Tests ${TEST_MAP} declares`],
  ['package', 'Tests selected by package'],
]

function testLines(affected: Affected): string[] {
  return reached.flatMap(([basis, label]) => {
    const rows = affected.suggestions.filter(test => test.basis === basis).map(test => test.through.length ? `${test.path} (${basis === 'declared' ? 'for' : 'through'} ${test.through.join(', ')})` : test.path)
    return rows.length ? [`${label}: ${rows.join(', ')}`] : []
  })
}

function runFrom(cwd: string, root: string, command: TestCommand): string {
  const dir = toPosixSeparators(relative(cwd, resolve(root, command.cwd)))
  const line = quote(command.argv)
  return dir ? `(cd -- ${quote([dir])} && ${line})` : line
}

async function transactionChanges(cwd: string) {
  const { currentTx, inTxCaptureLane, txAutoCaptureEnabled } = await import('../../../integrations/ide/txAutoCapture.js')
  const { isCheckStep, resolveRoot } = await import('../../../integrations/ide/ideTransaction.js')
  if (!txAutoCaptureEnabled()) return 'Transaction recording is disabled.'
  return inTxCaptureLane(cwd, async () => {
    const record = currentTx(cwd)
    if (record?.verdict !== 'open') return 'No open transaction at this project root.'
    const last = record.steps.findLastIndex(isCheckStep)
    const changes = record.steps.slice(last + 1).filter(step => step.kind === 'apply' && step.outcome === 'ok')
    const gaps: string[] = []
    if (last < 0 && record.elided) gaps.push(`${record.elided} earlier transaction step(s) were dropped`)
    const missing = changes.filter(step => !step.paths?.length).length
    if (missing) gaps.push(`${missing} change(s) have no recorded paths`)
    const paths = [...new Set(changes.flatMap(step => step.paths ?? []))]
    return { root: resolveRoot(cwd), paths, gaps, checked: last >= 0 }
  })
}

export async function projectImpact(input: LspInput, explicit: string[], cwd: string, manager: LSPServerManager | undefined, context: ToolUseContext) {
  const scope = scopeFor(context, explicit)
  const changes = explicit.length ? undefined : await transactionChanges(cwd)
  if (typeof changes === 'string') return { result: `${changes} Give filePath or paths to inspect specific files.`, outcome: 'no-change', resultCount: 0, fileCount: 0 } as const
  const repo = changes?.root ?? findGitRoot(cwd)
  const root = repo && scope.allow(repo) ? repo : cwd
  const files = changes ? changes.paths.flatMap(path => {
    if (!path || isAbsolute(path) || controlCharacterPathRefusal(path)) return []
    const file = resolve(changes.root, path)
    return inside(root, file) && scope.allow(file) ? [file] : []
  }) : explicit
  const total = changes?.paths.length ?? files.length
  const gaps = new Set(changes?.gaps)
  if (total > files.length) gaps.add(`${total - files.length} recorded path(s) outside the readable workspace omitted`)
  if (!files.length) {
    const result = gaps.size ? `Partial: 0 of ${total} recorded path(s) read. ${[...gaps].join('; ')}. Give explicit paths.`
      : changes?.checked ? 'No changes recorded since the last check in the open transaction.' : 'No changes recorded in the open transaction.'
    return { result, outcome: gaps.size ? 'indeterminate' : 'no-change', resultCount: 0, fileCount: 0 } as const
  }
  const display = (file: string): string => toPosixSeparators(relative(root, file)) || '.'
  const map = await declaredTests(root, files, scope)
  const graph = await readGraph(root, [...files, ...map.files.keys()], scope)
  const position = input.line && input.character ? { line: input.line - 1, character: input.character - 1 } : undefined
  const limit = input.limit ?? 100
  const semantic = await semanticReach(graph, files, position, manager, context, scope)
  const used = [...new Set(semantic.uses.map(row => row.file))]
  const affected = await selectAffected(graph, files, used, scope, undefined, map)
  const owners = new Set(files.flatMap(graph.owners))
  const dependent = [...dependants(graph, owners)].filter(member => !owners.has(member))
  const page = semantic.page(limit)
  for (const gap of [...page.gaps, ...affected.limitations]) gaps.add(gap)
  const witnessed = new Set([...semantic.readPrograms, ...used.flatMap(graph.owners)])
  const unread = dependent.filter(unit => !witnessed.has(unit)).map(unit => unit.name).sort()
  if (unread.length) gaps.add(`Dependencies only (not read): ${unread.join(', ')}`)
  if (repo && repo !== root) gaps.add('the repository root is outside the readable workspace; only the current directory was searched')
  const byPackage = new Map<string, string[]>()
  const uses = semantic.uses
  const { shown, continuing, projects } = page
  for (const row of shown) {
    const owner = graph.owners(row.file).map(item => item.name).join(', ') || 'other workspace files'
    const lines = byPackage.get(owner) ?? []
    const caller = row.caller?.replaceAll('\\', '/') === row.file.replaceAll('\\', '/') ? 'top level' : row.caller
    lines.push(`  ${caller ? `caller ${caller}` : 'use'} — ${display(row.file)}:${row.line}:${row.character}`)
    byPackage.set(owner, lines)
  }
  const programs = projects.length ? `; ${projects.length - semantic.unread} dependent program(s) read, ${semantic.unread} not read in full` : ''
  const count = `${semantic.checked} of ${total} file(s) returned reference reports, ${total - semantic.checked} not answered${programs}`
  const { chunks } = semantic
  const planned = chunks.reused + chunks.read + chunks.left + chunks.earlier
  const lines = [
    `${gaps.size ? 'Partial: ' : ''}${count}; ${semantic.symbols} symbol(s), ${uses.length} location(s), ${dependent.length} dependent package(s), ${unread.length} not read, ${affected.tests.length} test file(s).`,
    ...(planned + chunks.capped ? [`Evidence: ${planned} chunk(s): ${chunks.reused} reused, ${chunks.read} read now${chunks.left ? `, ${chunks.left} ${continuing ? 'left for a repeat' : 'not read'}` : ''}${chunks.earlier ? `, ${chunks.earlier} shown by an earlier call` : ''}${chunks.capped ? `, ${chunks.capped} past the cap` : ''}.`] : []),
    ...(changes ? [changes.checked ? 'Transaction changes since the last check:' : 'Transaction changes before the first check:'] : []),
    `Sources: ${files.map(display).join(', ')}`,
    `Owners: ${[...owners].map(item => item.name).join(', ') || 'unknown'}`,
    `Dependent packages (transitive): ${dependent.map(item => item.name).sort().join(', ') || 'none found'}`,
  ]
  for (const [name, rows] of byPackage) lines.push(`${name}:`, ...rows)
  if (projects.length) lines.push('Dependent programs:', ...projects.map(row => `  ${row}`))
  lines.push(...testLines(affected))
  if (affected.commands.length) {
    lines.push('Suggested commands (not run; Cargo and Go select packages):')
    for (const command of affected.commands) lines.push(`  ${runFrom(cwd, root, command)}`)
  }
  if (gaps.size) lines.push('Limits:', ...[...gaps].map(gap => `  ${gap}`))
  return { result: lines.join('\n'), resultCount: uses.length, fileCount: used.length, outcome: gaps.size ? 'indeterminate' : 'succeeded' } as const
}
