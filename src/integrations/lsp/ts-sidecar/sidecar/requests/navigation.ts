import type * as TS from 'typescript'
import { type TsModule, type LspLocation, type LspPosition, offsetAt, spanToRange, toUri, symbolKindOf } from '../lsp.js'
import { spansToLocations, navTreeToSymbols } from '../convert.js'
import { SidecarState } from '../state.js'
import type { DocContext, RequireState } from '../needs.js'
import { logForDebugging } from '../../../../../platform/logs/debugLog.js'
import { passedOver } from '../../../../../platform/errors/passedOver.js'

export function definitionRequest(params: unknown, docContext: DocContext): unknown {
  const { st, project, file, offset } = docContext(params)
  const info = project.service.getDefinitionAndBoundSpan(file, offset)
  return spansToLocations(st, info?.definitions ?? [])
}

export function implementationRequest(params: unknown, docContext: DocContext): unknown {
  const { st, project, file, offset } = docContext(params)
  const impls = project.service.getImplementationAtPosition(
    file,
    offset,
  )
  return spansToLocations(st, impls ?? [])
}

export function typeDefinitionRequest(params: unknown, docContext: DocContext): unknown {
  const { st, project, file, offset } = docContext(params)
  const defs = project.service.getTypeDefinitionAtPosition(
    file,
    offset,
  )
  return spansToLocations(st, defs ?? [])
}

export function referencesRequest(params: unknown, docContext: DocContext): unknown {
  const { st, project, file, offset } = docContext(params)
  const p = params as { context?: { includeDeclaration?: boolean } }
  const includeDecl = p.context?.includeDeclaration !== false
  const refs = project.service.getReferencesAtPosition(file, offset)
  const filtered = (refs ?? []).filter(
    r => includeDecl || !(r as { isDefinition?: boolean }).isDefinition,
  )
  return spansToLocations(st, filtered)
}

export function hoverRequest(params: unknown, docContext: DocContext): unknown {
  const { st, project, file, text, offset } = docContext(params)
  const info = project.service.getQuickInfoAtPosition(file, offset)
  if (!info) return null
  const signature = st.ts.displayPartsToString(info.displayParts ?? [])
  const docs = st.ts.displayPartsToString(info.documentation ?? [])
  const value =
    '```typescript\n' + signature + '\n```' + (docs ? `\n${docs}` : '')
  return {
    contents: { kind: 'markdown', value },
    range: spanToRange(text, info.textSpan.start, info.textSpan.length),
  }
}

export function documentSymbolRequest(params: unknown, docContext: DocContext): unknown {
  const { project, file, text } = docContext(params)
  const tree = project.service.getNavigationTree(file)
  return navTreeToSymbols(text, tree.childItems)
}

export function workspaceSymbolRequest(params: unknown, requireState: RequireState): unknown {
  const st = requireState()
  const p = params as { query?: string }
  const query = p.query ?? ''
  const seen = new Set<string>()
  const out: {
    name: string
    kind: number
    location: LspLocation
    containerName?: string
  }[] = []
  let firstError: string | undefined
  for (const project of new Set([...st.workspaceProjects(), ...st.allProjects()])) {
    let items: TS.NavigateToItem[] = []
    try {
      items = project.service.getNavigateToItems(query, 128, undefined, false, true)
    } catch (error) {
      passedOver(error)
      if (firstError === undefined) firstError = error instanceof Error ? error.message : String(error)
      logForDebugging(`tsSidecar workspace/symbol skipped throwing project ${project.key}: ${String(error)}`)
      continue
    }
    for (const item of items) {
      const file = st.normalize(item.fileName)
      const text = st.textOf(file)
      if (text === undefined) continue
      const key = `${file}:${item.textSpan.start}:${item.name}`
      if (seen.has(key)) continue
      seen.add(key)
      const entry: {
        name: string
        kind: number
        location: LspLocation
        containerName?: string
      } = {
        name: item.name,
        kind: symbolKindOf(item.kind),
        location: {
          uri: toUri(file),
          range: spanToRange(
            text,
            item.textSpan.start,
            item.textSpan.length,
          ),
        },
      }
      if (item.containerName) entry.containerName = item.containerName
      out.push(entry)
      if (out.length >= 256) break
    }
    if (out.length >= 256) break
  }
  return firstError !== undefined ? { symbols: out, incompleteError: firstError } : out
}

export type ProjectUseReport = {
  config: string
  status: 'read' | 'declarations only' | 'not read'
  reason?: string
  uses: (LspLocation & { caller?: string })[]
  files?: string[]
}

export type ProjectUseInput = {
  root: string
  typescriptPath: string
  file: string
  text: string
  outputs: readonly string[]
  configs: string[]
  positions: LspPosition[]
}

export function projectUseInput(params: unknown, docContext: DocContext, typescriptPath: string): ProjectUseInput {
  const { st, file, text, project } = docContext(params)
  const { configs, positions } = params as Pick<ProjectUseInput, 'configs' | 'positions'>
  if (!Array.isArray(configs) || configs.length > 8 || !configs.every(path => typeof path === 'string') || !Array.isArray(positions) || positions.length > 24) throw new Error('invalid project read')
  const options = project.service.getProgram()?.getCompilerOptions()
  let outputs: readonly string[] = []
  if (options?.configFilePath) {
    const compilerPath = (name: string) => name.replaceAll('\\', '/')
    const source = compilerPath(file)
    const fileNames = Array.from(project.fileNames, compilerPath)
    try {
      if (fileNames.includes(source)) outputs = st.ts.getOutputFileNames({ options, fileNames, errors: [] }, source, !st.ts.sys.useCaseSensitiveFileNames).filter(name => /\.d\.[cm]?ts$/.test(name))
    } catch (error) {
      passedOver(error)
    }
  }
  return { root: st.workspaceRoot, typescriptPath, file, text, outputs, configs, positions }
}

function programInputs(program: TS.Program): string[] {
  const chain = (file: TS.SourceFile | undefined): string[] => file ? [file.fileName, ...((file as TS.TsConfigSourceFile).extendedSourceFiles ?? [])] : []
  const referenced = (refs: readonly (TS.ResolvedProjectReference | undefined)[] | undefined): string[] => (refs ?? []).flatMap(ref => ref ? [...chain(ref.sourceFile), ...referenced(ref.references)] : [])
  return [...program.getSourceFiles().map(source => source.fileName), ...chain(program.getCompilerOptions().configFile as TS.TsConfigSourceFile | undefined), ...referenced(program.getResolvedProjectReferences())]
}

export function readProjectUses(ts: TsModule, { root, file, text, outputs, positions }: ProjectUseInput, config: string): ProjectUseReport {
  const uses: ProjectUseReport['uses'] = []
  const missed = (reason: string): ProjectUseReport => ({ config, status: 'not read', reason, uses })
  const local = new SidecarState(ts, root)
  try {
    const consumer = local.loadConfiguredProject(config)
    if (!consumer) return missed('configuration could not be loaded')
    const service = consumer.service
    const program = service.getProgram()
    if (!program) return missed('no program')
    const source = program.getSourceFile(file)
    if (!source) {
      if (outputs.some(output => program.getSourceFile(output)?.isDeclarationFile)) return { config, status: 'declarations only', uses, files: programInputs(program) }
      return { ...missed('the source is not in this program'), files: programInputs(program) }
    }
    if (source.text !== text) return missed('the source changed during the read')
    for (const position of positions) {
      const offset = offsetAt(text, position)
      const refs = service.getReferencesAtPosition(file, offset) ?? []
      uses.push(...spansToLocations(local, refs))
      for (const call of service.provideCallHierarchyIncomingCalls(file, offset)) {
        const body = program.getSourceFile(call.from.file)?.text
        if (body === undefined) continue
        for (const span of call.fromSpans) uses.push({ caller: call.from.name, uri: toUri(call.from.file), range: spanToRange(body, span.start, span.length) })
      }
    }
    return { config, status: 'read', uses, files: programInputs(program) }
  } catch (error) {
    return missed(error instanceof Error ? error.message : 'project lookup failed')
  } finally {
    for (const held of local.allProjects()) held.service.dispose()
  }
}
