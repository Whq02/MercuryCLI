import { extname, isAbsolute, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ToolUseContext } from '../../kit/tool.js'
import type { LSPServerManager } from '../../../integrations/lsp/LSPServerManager.js'
import { runWithLspAbortSignal } from '../../../integrations/lsp/lspAbort.js'
import type { ProjectUseReport } from '../../../integrations/lsp/ts-sidecar/sidecar/requests/navigation.js'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import type { DocumentSymbol, IncomingCall, Location, SymbolInformation } from '../formatters.js'
import { syncFileFromDisk } from '../mercury-ops/shared.js'
import { remedyForUnclaimedExtension } from '../mercury-ops/pull.js'
import { dependants, type Graph } from './graph.js'
import { inside } from './files.js'
import type { Unit } from './manifests.js'
import type { scopeFor } from './scope.js'

type Position = Location['range']['start']
type Use = { file: string; line: number; character: number; caller?: string }
export type SemanticReach = { uses: Use[]; projects: string[]; readPrograms: Set<Unit>; gaps: string[]; checked: number; symbols: number; unread: number }

function declarationPositions(rows: (DocumentSymbol | SymbolInformation)[]): Position[] {
  const out: Position[] = []
  const visit = (row: DocumentSymbol | SymbolInformation): void => {
    const at = 'range' in row ? row.selectionRange?.start ?? row.range.start : row.location?.range.start
    if (at && row.kind !== 1 && row.kind !== 2 && row.kind !== 3) out.push(at)
    if ('children' in row && [2, 3, 5, 10, 11, 23].includes(row.kind)) row.children?.forEach(visit)
  }
  rows.forEach(visit)
  return out
}

export async function semanticReach(graph: Graph, files: string[], position: Position | undefined, manager: LSPServerManager | undefined, context: ToolUseContext, scope: ReturnType<typeof scopeFor>): Promise<SemanticReach> {
  const uses = new Map<string, Use>()
  const gaps = new Set<string>()
  const projects: string[] = []
  const readPrograms = new Set<Unit>()
  const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(20_000)])
  let checked = 0
  let symbols = 0
  let missed = 0
  let outside = 0
  let unread = 0
  let programsLeft = 8
  const add = (uri: string, at: Position, caller?: string): void => {
    if (!uri || !at || !Number.isInteger(at.line) || !Number.isInteger(at.character)) return
    const file = uri.startsWith('file://') ? fileURLToPath(uri) : uri
    if (!isAbsolute(file) || !inside(graph.root, file) || controlCharacterPathRefusal(file) || !scope.allow(file)) {
      outside++
      return
    }
    const key = `${file}:${at.line}:${at.character}`
    if (caller || !uses.has(key)) uses.set(key, { file, line: at.line + 1, character: at.character + 1, caller })
  }
  const detail = (error: unknown): string => signal.aborted ? 'time limit' : error instanceof Error ? error.message : String(error)
  await runWithLspAbortSignal(signal, async () => {
    if (manager) await manager.revalidateOpenDocuments().catch(error => gaps.add(detail(error)))
    for (const file of files) {
      scope.signal.throwIfAborted()
      const name = relative(graph.root, file)
      const server = manager?.getServerForFile(file)
      const owners = graph.owners(file)
      const consumers = [...dependants(graph, owners)].filter(unit => unit.kind === 'node' && !owners.includes(unit))
      const configs = consumers.flatMap(unit => unit.configs)
      const status = new Map<string, string>()
      try {
        if (!inside(graph.root, file) || !scope.allow(file)) throw new Error('not a readable workspace file')
        if (signal.aborted || symbols >= 24) throw new Error('symbol or time limit')
        if (!server || !manager) throw new Error(remedyForUnclaimedExtension(extname(file), graph.root))
        await syncFileFromDisk(manager, file, context)
        try {
          await server.waitForIndex?.()
        } catch (error) {
          scope.signal.throwIfAborted()
          if (!signal.aborted) throw error
          gaps.add(`${name}: ${server.name} was still indexing; uses were not read`)
          continue
        }
        const textDocument = { uri: pathToFileURL(file).href }
        const positions = position ? [position] : declarationPositions(await manager.sendRequest<(DocumentSymbol | SymbolInformation)[]>(file, 'textDocument/documentSymbol', { textDocument }) ?? [])
        if (!positions.length) throw new Error('no declaration positions returned')
        const selected = positions.slice(0, 24 - symbols)
        missed += positions.length - selected.length
        const declarations = new Set(selected.map(at => `${at.line}:${at.character}`))
        const use = (entry: Location, caller?: string): void => {
          const at = entry.range?.start
          if (!at || entry.uri === textDocument.uri && declarations.has(`${at.line}:${at.character}`) && !caller) return
          add(entry.uri, at, caller)
        }
        let answered = false
        for (const at of selected) {
          if (signal.aborted) {
            missed++
            continue
          }
          symbols++
          const params = { textDocument, position: at }
          try {
            const refs = await manager.sendRequest<Location[] | null>(file, 'textDocument/references', { ...params, context: { includeDeclaration: false } })
            if (!Array.isArray(refs)) gaps.add(`${name}: no reference report`)
            else {
              answered = true
              for (const ref of refs) use(ref)
            }
          } catch (error) {
            gaps.add(`${name}: references — ${detail(error)}`)
          }
          if (signal.aborted) break
          if (!server.capabilities?.callHierarchyProvider) {
            gaps.add(`${name}: ${server.name} does not advertise callers`)
            continue
          }
          try {
            const items = await manager.sendRequest<unknown[]>(file, 'textDocument/prepareCallHierarchy', params)
            for (const item of items ?? []) {
              const calls = await manager.sendRequest<IncomingCall[]>(file, 'callHierarchy/incomingCalls', { item })
              for (const call of calls ?? []) {
                if (!call.from?.uri) continue
                for (const span of call.fromRanges ?? []) add(call.from.uri, span.start, call.from.name)
              }
            }
          } catch (error) {
            gaps.add(`${name}: callers — ${detail(error)}`)
          }
        }
        if (answered) checked++
        if (configs.length && server.name === 'mercury-ts' && server.config.source === 'mercury-builtin' && !signal.aborted) {
          const slice = configs.slice(0, programsLeft)
          programsLeft -= slice.length
          for (const config of configs.slice(slice.length)) status.set(config, 'not read: project limit')
          const reports = slice.length ? await manager.sendRequest<ProjectUseReport[]>(file, 'mercury/projectUses', { textDocument, configs: slice, positions: selected }) : []
          for (const report of reports ?? []) {
            status.set(report.config, report.reason ? `${report.status}: ${report.reason}` : report.status)
            for (const row of report.uses) use(row, row.caller)
          }
        }
      } catch (error) {
        scope.signal.throwIfAborted()
        gaps.add(`${name}: ${detail(error)}`)
      } finally {
        for (const unit of consumers) {
          const label = files.length === 1 ? unit.name : `${unit.name} for ${name}`
          if (!unit.configs.length) {
            unread++
            projects.push(`${label}: not read (no TypeScript config)`)
            gaps.add('not all dependent programs could be read')
          }
          if (unit.configs.length && unit.configs.every(config => status.get(config) === 'read')) readPrograms.add(unit)
          for (const config of unit.configs) {
            const state = status.get(config) ?? `not read: ${signal.aborted ? 'time limit' : 'no project report'}`
            projects.push(`${label} (${relative(graph.root, config)}): ${state}`)
            if (state !== 'read') {
              unread++
              gaps.add('not all dependent programs could be read')
            }
          }
        }
      }
    }
  })
  scope.signal.throwIfAborted()
  if (missed) gaps.add(`${missed} symbols beyond the time or symbol limit; ask by position`)
  if (signal.aborted) gaps.add('semantic time limit; ask about fewer files or a symbol')
  if (outside) gaps.add(`${outside} locations outside the readable workspace omitted`)
  return { uses: [...uses.values()], projects, readPrograms, gaps: [...gaps], checked, symbols, unread }
}
