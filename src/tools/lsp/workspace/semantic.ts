import { extname, isAbsolute, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { getSessionId } from '../../../boot/process-state/processState.js'
import type { ToolUseContext } from '../../kit/tool.js'
import type { LSPServerManager } from '../../../integrations/lsp/LSPServerManager.js'
import { runWithLspAbortSignal } from '../../../integrations/lsp/lspAbort.js'
import type { ProjectUseReport } from '../../../integrations/lsp/ts-sidecar/sidecar/requests/navigation.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import type { DocumentSymbol, IncomingCall, Location, SymbolInformation } from '../formatters.js'
import { syncFileFromDisk } from '../mercury-ops/shared.js'
import { remedyForUnclaimedExtension } from '../mercury-ops/pull.js'
import { keep, measuring, passOf, recall, seal, toolchainOf, type Inputs, type Key } from './evidence.js'
import { dependants, type Graph } from './graph.js'
import { inside } from './files.js'
import type { Unit } from './manifests.js'
import type { scopeFor } from './scope.js'

type Position = Location['range']['start']
type Use = { file: string; line: number; character: number; caller?: string }
type Found = [file: string, line: number, character: number, caller?: string]
type Refs = { found: Found[]; outside: number; gaps: string[]; answered: boolean }
type Program = { state: string; found: Found[]; outside: number }
type Read<T> = { value: T; complete: boolean; cited: string[]; withheld?: boolean; reads?: string[] }
type Miss = 'left' | 'earlier' | 'capped'
type Chunks = Record<'reused' | 'read' | Miss, number>
type Page = { shown: Use[]; continuing: boolean; gaps: string[]; projects: string[] }
type SemanticReach = { uses: Use[]; page: (limit: number) => Page; readPrograms: Set<Unit>; checked: number; symbols: number; unread: number; chunks: Chunks }

const SYMBOLS = 24
const PROGRAMS = 8
const CAP = 256
const MISSED: Record<Miss, string> = {
  left: 'not read yet',
  earlier: 'shown by an earlier call of this request',
  capped: `not read: past the ${CAP}-chunk cap`,
}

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
  const projects: { label: string; state: string }[] = []
  const readPrograms = new Set<Unit>()
  const chunks: Chunks = { reused: 0, read: 0, left: 0, earlier: 0, capped: 0 }
  const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(20_000)])
  const measure = await measuring(graph, files.filter(scope.allow), scope, signal)
  const pass = passOf<Use>(JSON.stringify([getSessionId(), context.agentId ?? null, graph.root, files, position ?? null]))
  const decided = new Map<string, boolean>()
  const allow = (file: string): boolean => {
    let allowed = decided.get(file)
    if (allowed === undefined) decided.set(file, allowed = scope.allow(file))
    return allowed
  }
  let checked = 0
  let symbols = 0
  let outside = 0
  let unread = 0
  let planned = 0
  let symbolsLeft = SYMBOLS
  let programsLeft = PROGRAMS
  const detail = (error: unknown): string => signal.aborted ? 'time limit' : error instanceof Error ? error.message : String(error)
  const collect = () => {
    const sink = { found: [] as Found[], outside: 0, withheld: false }
    const add = (uri: string, at: Position | undefined, caller?: string): void => {
      if (!uri || !at || !Number.isInteger(at.line) || !Number.isInteger(at.character)) return
      const file = uri.startsWith('file://') ? fileURLToPath(uri) : uri
      if (!isAbsolute(file) || !inside(graph.root, file) || controlCharacterPathRefusal(file)) sink.outside++
      else if (!allow(file)) {
        sink.outside++
        sink.withheld = true
      } else sink.found.push(caller ? [file, at.line, at.character, caller] : [file, at.line, at.character])
    }
    return { sink, add }
  }
  const include = (id: string, found: Found[], omitted: number, source: string, declared: Set<string>): void => {
    const group = pass.group(id)
    outside += omitted
    for (const [file, line, character, caller] of found) {
      if (!caller && file === source && declared.has(`${line}:${character}`)) continue
      const key = `${file}:${line}:${character}`
      const row = uses.get(key) ?? { file, line: line + 1, character: character + 1, caller }
      if (caller) row.caller = caller
      uses.set(key, row)
      group.add(row)
    }
  }
  const open = async <T>(id: string, key: Key | undefined, paged: boolean): Promise<{ hit: T } | Miss | 'read'> => {
    if (planned >= CAP) {
      chunks.capped++
      return 'capped'
    }
    planned++
    const earlier = paged && key && await pass.earlier(id, key, measure, allow)
    const reused = key && await recall<T>(id, key, measure, allow)
    if (reused !== undefined) {
      chunks.reused++
      return { hit: reused }
    }
    if (earlier) {
      chunks.earlier++
      return 'earlier'
    }
    return 'read'
  }
  const settle = async <T>(id: string, before: Key | undefined, after: Key | undefined, paged: boolean, result: Read<T>): Promise<T> => {
    chunks.read++
    if (!before || after?.digest !== before.digest) return result.value
    const proof = await measure.afterRead(result)
    if (result.complete) {
      const cached = !result.withheld && keep(id, before, result.value, proof)
      if (cached || paged) pass.record(id, before, proof, cached)
    }
    return result.value
  }
  const take = async <T>(id: string, key: () => Key | undefined, paged: boolean, affordable: () => boolean, prepare: () => Promise<boolean>, read: () => Promise<Read<T>>): Promise<T | Miss> => {
    const opened = await open<T>(id, key(), paged)
    if (opened !== 'read') return typeof opened === 'string' ? opened : opened.hit
    try {
      if (!signal.aborted && affordable() && await prepare()) {
        const before = key()
        const result = await read()
        return await settle(id, before, key(), paged, result)
      }
    } catch (error) {
      scope.signal.throwIfAborted()
      if (!signal.aborted) throw error
    }
    chunks.left++
    return 'left'
  }
  await runWithLspAbortSignal(signal, async () => {
    if (manager) await manager.revalidateOpenDocuments().catch(error => gaps.add(detail(error)))
    for (const file of files) {
      scope.signal.throwIfAborted()
      const name = toPosixSeparators(relative(graph.root, file))
      const server = manager?.getServerForFile(file)
      const owners = graph.owners(file)
      const consumers = [...dependants(graph, owners)].filter(unit => unit.kind === 'node' && !owners.includes(unit))
      const configs = consumers.flatMap(unit => unit.configs)
      const status = new Map<string, string>()
      let fallback = 'not read: no project report'
      try {
        if (!inside(graph.root, file) || !scope.allow(file)) throw new Error('not a readable workspace file')
        if (!server || !manager) throw new Error(remedyForUnclaimedExtension(extname(file), graph.root))
        const textDocument = { uri: pathToFileURL(file).href }
        const sealed = (...inputs: Inputs[]) => (): Key | undefined => {
          const toolchain = toolchainOf(server)
          return toolchain === undefined ? undefined : seal(toolchain, ...inputs)
        }
        let ready: Promise<boolean> | undefined
        const prepare = (): Promise<boolean> => ready ??= (async () => {
          await syncFileFromDisk(manager, file, context)
          try {
            await server.waitForIndex?.()
            return true
          } catch (error) {
            scope.signal.throwIfAborted()
            if (!signal.aborted) throw error
            gaps.add(`${name}: ${server.name} was still indexing; uses were not read`)
            return false
          }
        })()
        const outline = position ? [position] : await take<Position[]>(`outline\0${file}`, sealed(measure.source(file)), false, () => true, prepare, async () => {
          const rows = await manager.sendRequest<(DocumentSymbol | SymbolInformation)[] | null>(file, 'textDocument/documentSymbol', { textDocument })
          return { value: declarationPositions(rows ?? []), complete: Array.isArray(rows), cited: [] }
        })
        if (typeof outline === 'string') {
          fallback = MISSED[outline]
          continue
        }
        if (!outline.length) throw new Error('no declaration positions returned')
        const declared = new Set(outline.map(at => `${at.line}:${at.character}`))
        const refsKey = sealed(measure.source(file), measure.ecosystem(file))
        let answered = false
        for (const at of outline) {
          const id = `refs\0${graph.root}\0${file}\0${at.line}:${at.character}`
          const refs = await take<Refs>(id, refsKey, true, () => symbolsLeft > 0, prepare, async () => {
            symbolsLeft--
            const { sink, add } = collect()
            const notes: string[] = []
            let complete = true
            let reported = false
            const params = { textDocument, position: at }
            try {
              const found = await manager.sendRequest<Location[] | null>(file, 'textDocument/references', { ...params, context: { includeDeclaration: false } })
              if (!Array.isArray(found)) {
                complete = false
                notes.push(`${name}: no reference report`)
              } else {
                reported = true
                for (const ref of found) add(ref.uri, ref.range?.start)
              }
            } catch (error) {
              signal.throwIfAborted()
              complete = false
              notes.push(`${name}: references — ${detail(error)}`)
            }
            if (!server.capabilities?.callHierarchyProvider) notes.push(`${name}: ${server.name} does not advertise callers`)
            else {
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
                signal.throwIfAborted()
                complete = false
                notes.push(`${name}: callers — ${detail(error)}`)
              }
            }
            return { value: { found: sink.found, outside: sink.outside, gaps: notes, answered: reported }, complete, withheld: sink.withheld, cited: sink.found.map(([path]) => path) }
          })
          if (typeof refs === 'string') continue
          include(id, refs.found, refs.outside, file, declared)
          for (const gap of refs.gaps) gaps.add(gap)
          symbols++
          answered ||= refs.answered
        }
        const programs = configs.length > 0 && server.name === 'mercury-ts' && server.config.source === 'mercury-builtin'
        const programKey = sealed(measure.source(file), measure.layout())
        const states = new Map<string, string[]>()
        for (let start = 0; programs && start < outline.length; start += SYMBOLS) {
          const batch = outline.slice(start, start + SYMBOLS)
          const idOf = (config: string): string => `program\0${graph.root}\0${file}\0${JSON.stringify(batch)}\0${config}`
          const results = new Map<string, Program | Miss>()
          const pending: string[] = []
          for (const config of configs) {
            const opened = await open<Program>(idOf(config), programKey(), true)
            if (opened === 'read') pending.push(config)
            else results.set(config, typeof opened === 'string' ? opened : opened.hit)
          }
          const reading = signal.aborted ? [] : pending.slice(0, programsLeft)
          try {
            if (reading.length && await prepare()) {
              programsLeft -= reading.length
              const before = programKey()
              const reports = await manager.sendRequest<ProjectUseReport[]>(file, 'mercury/projectUses', { textDocument, configs: reading, positions: batch }) ?? []
              const after = programKey()
              for (const config of reading) {
                const report = reports.find(row => row.config === config)
                const { sink, add } = collect()
                for (const row of report?.uses ?? []) add(row.uri, row.range?.start, row.caller)
                const state = !report ? 'not read: no project report' : report.reason ? `${report.status}: ${report.reason}` : report.status
                results.set(config, await settle(idOf(config), before, after, true, { value: { state, found: sink.found, outside: sink.outside }, complete: !!report?.files, withheld: sink.withheld, cited: sink.found.map(([path]) => path), reads: [config, ...report?.files ?? []] }))
              }
            }
          } catch (error) {
            scope.signal.throwIfAborted()
            if (!signal.aborted) throw error
          }
          for (const config of configs) {
            const program = results.get(config) ?? 'left'
            if (program === 'left') chunks.left++
            if (typeof program !== 'string') include(idOf(config), program.found, program.outside, file, declared)
            states.set(config, [...states.get(config) ?? [], typeof program === 'string' ? MISSED[program] : program.state])
          }
        }
        if (answered) checked++
        for (const [config, seen] of states) status.set(config, seen.find(state => state !== 'read') ?? 'read')
      } catch (error) {
        scope.signal.throwIfAborted()
        gaps.add(`${name}: ${detail(error)}`)
      } finally {
        for (const unit of consumers) {
          const label = files.length === 1 ? unit.name : `${unit.name} for ${name}`
          if (!unit.configs.length) {
            unread++
            projects.push({ label, state: 'not read (no TypeScript config)' })
            gaps.add('not all dependent programs could be read')
          }
          if (unit.configs.length && unit.configs.every(config => status.get(config) === 'read')) readPrograms.add(unit)
          for (const config of unit.configs) {
            const state = status.get(config) ?? fallback
            projects.push({ label: `${label} (${toPosixSeparators(relative(graph.root, config))})`, state })
            if (state === 'read') continue
            unread++
            if (state !== MISSED.earlier) gaps.add('not all dependent programs could be read')
          }
        }
      }
    }
  })
  scope.signal.throwIfAborted()
  if (chunks.earlier) gaps.add(`${chunks.earlier} chunk(s) shown by an earlier call of this request were not read again, because they could not be kept for reuse`)
  if (chunks.capped) gaps.add(`${chunks.capped} chunk(s) past the ${CAP}-chunk cap are never read, not even on a repeat; ask about fewer files or one symbol`)
  if (outside) gaps.add(`${outside} locations outside the readable workspace omitted`)
  const rows = [...uses.values()]
  const page = (limit: number): Page => {
    scope.signal.throwIfAborted()
    const ordered = rows.sort((a, b) => Number(!!b.caller) - Number(!!a.caller) || a.file.localeCompare(b.file) || a.line - b.line || a.character - b.character)
    const { shown, previous, remaining, continuing } = pass.close(ordered, limit, chunks.left > 0)
    const next = continuing ? 'repeat this request in this session to continue' : 'a repeat may not advance; narrow the request to fewer files or one symbol'
    if (chunks.left) gaps.add(`${chunks.left} chunk(s) not read yet: one call reads up to ${SYMBOLS} symbols and ${PROGRAMS} dependent programs in 20 s; ${next}`)
    if (previous) gaps.add(`${previous} location(s) shown by an earlier call of this request are not repeated`)
    if (remaining) gaps.add(`${remaining} more locations not shown; ${next}`)
    const descriptions = projects.map(({ label, state }) => `${label}: ${state}${state === MISSED.left ? `: ${next}` : ''}`)
    return { shown, continuing, projects: descriptions, gaps: [...gaps] }
  }
  return { uses: rows, page, readPrograms, checked, symbols, unread, chunks }
}
