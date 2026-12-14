import { readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withSnapshotCommand } from '../../../integrations/lsp/confinedCodeAction.js'
import { GoSnapshot } from '../../../integrations/lsp/goSnapshot.js'
import { applyEditsToText, normalizeWorkspaceEdit, type LspRangeLike, type LspTextEditLike, type WorkspaceEditLike } from '../../../integrations/lsp/workspaceEditApply.js'
import { checkReadPermissionForTool } from '../../../permissions/rules/filesystem.js'
import { hostEnv } from '../../../platform/environment/hostEnv.js'
import { withEachPathResolvedOnce } from '../../../platform/files/fsOperations.js'
import { standsInside, toPosixSeparators } from '../../../platform/host-os/paths.js'
import { sha256Hex } from '../../../platform/primitives/hash.js'
import { languageServerEnv } from '../../../platform/processes/subprocessEnv.js'
import { whichSync } from '../../../platform/processes/which.js'
import { escapeRegExp } from '../../../platform/text/strings.js'
import { canonicalPathKey } from '../../engines/change-transaction/changeSetPlan.js'
import type { WireCodeAction } from './codeActions.js'
import { prepareApply, type PreparedApply } from './prepare.js'
import { displayPathFor, uriToFilePath, type LspWireDiagnostic } from './shared.js'
import type { OpEnv } from './types.js'

export function goSelection(action: WireCodeAction, intent: string): boolean {
  switch (intent) {
    case 'extractVariable': return action.kind === 'refactor.extract.variable'
    case 'extractMethod': return action.kind === 'refactor.extract.method'
    case 'extractFunction': return action.kind === 'refactor.extract.function'
    case 'inline': return action.kind === 'refactor.inline.call' || action.kind === 'refactor.inline.variable'
    case 'removeParameter': return action.kind === 'refactor.rewrite.removeUnusedParam'
    case 'moveParameterLeft': return action.kind === 'refactor.rewrite.moveParamLeft'
    case 'moveParameterRight': return action.kind === 'refactor.rewrite.moveParamRight'
    default: return false
  }
}

function platformNames(): { os: Set<string>; arch: Set<string> } | undefined {
  try {
    let root = hostEnv().GOROOT
    if (!root) {
      const go = whichSync('go')
      if (!go) return undefined
      root = dirname(dirname(realpathSync(go)))
    }
    if (!isAbsolute(root)) return undefined
    let source: string
    try { source = readFileSync(join(root, 'src', 'internal', 'syslist', 'syslist.go'), 'utf8') }
    catch { source = readFileSync(join(root, 'src', 'go', 'build', 'syslist.go'), 'utf8') }
    function entries(table: RegExp): Set<string> {
      const body = table.exec(source)?.[1] ?? ''
      return new Set([...body.matchAll(/"([a-z0-9]+)"\s*:\s*true\b/g)].map(m => m[1]!))
    }
    const os = entries(/var\s+knownOS\s*=\s*map\[string\]bool\s*\{([^}]*)\}/i)
    const arch = entries(/var\s+knownArch\s*=\s*map\[string\]bool\s*\{([^}]*)\}/i)
    if (os.size && arch.size) return { os, arch }
  } catch {
    return undefined
  }
  return undefined
}

function filenameSuffix(path: string, names?: ReturnType<typeof platformNames>): string {
  const stem = basename(path).split('.', 1)[0]!.replace(/_test$/, '')
  const tail = stem.split('_').slice(1).slice(-2)
  if (!names) return tail.map(word => `_${word}`).join('')
  const last = tail.at(-1) ?? ''
  const prior = tail.at(-2) ?? ''
  if (names.os.has(prior) && names.arch.has(last)) return `_${prior}_${last}`
  return names.os.has(last) || names.arch.has(last) ? `_${last}` : ''
}

function buildConstraint(text: string): string {
  const header = text.slice(0, Math.max(0, text.search(/^package\s/m)))
  return header.split(/\r?\n/).filter(line => /^\/\/(go:build|\s*\+build)\s/.test(line)).map(line => line.trim()).join('; ') || 'no build constraint'
}

type Changed = { path: string; text: string; create: boolean }
type Connection = Parameters<Parameters<typeof withSnapshotCommand>[3]>[0]

async function checkMove(connection: Connection, snapshot: GoSnapshot, changed: Map<string, Changed>, from: string, to: string): Promise<{ errors: string[]; donors: string[] }> {
  const source = snapshot.importPath(dirname(from))
  const imports = [source, snapshot.importPath(dirname(to))].flatMap(path => path ? [`"${path}"`] : [])
  const folders = new Set([...changed.values()].map(file => canonicalPathKey(dirname(file.path))))
  const watched = [...snapshot.files()].filter(file => file.copy.endsWith('.go') && (folders.has(canonicalPathKey(dirname(file.copy))) || imports.some(path => file.text.includes(path))))
  const errors = async (path: string): Promise<Array<{ line: number; message: string }>> => {
    try {
      const report = await connection.request<{ items?: LspWireDiagnostic[] } | null>('textDocument/diagnostic', { textDocument: { uri: pathToFileURL(path).href } })
      return (report?.items ?? []).filter(item => (item.severity ?? 1) === 1).map(item => ({ line: item.range.start.line + 1, message: item.message }))
    } catch (error) {
      return [{ line: 1, message: `gopls could not check this file: ${error instanceof Error ? error.message : String(error)}` }]
    }
  }
  const symbols = async (path: string) => ((await connection.request<Array<{ name: string }> | null>('textDocument/documentSymbol', { textDocument: { uri: pathToFileURL(path).href } })) ?? []).map(symbol => symbol.name)
  for (const file of watched) await connection.notify('textDocument/didOpen', { textDocument: { uri: pathToFileURL(file.copy).href, languageId: 'go', version: 1, text: file.text } })
  const before = new Map<string, string[]>()
  for (const file of watched) before.set(canonicalPathKey(file.copy), (await errors(file.copy)).map(error => error.message))
  const declared = new Map<string, string[]>()
  for (const [key, file] of changed) if (!file.create) declared.set(key, await symbols(file.path))
  for (const file of changed.values()) {
    const document = { uri: pathToFileURL(file.path).href, version: file.create ? 1 : 2 }
    if (file.create) await connection.notify('textDocument/didOpen', { textDocument: { ...document, languageId: 'go', text: file.text } })
    else await connection.notify('textDocument/didChange', { textDocument: document, contentChanges: [{ text: file.text }] })
  }
  const donors: string[] = []
  const moved = new Set<string>()
  for (const [key, names] of declared) {
    const left = await symbols(changed.get(key)!.path)
    const gone = names.filter(name => {
      const at = left.indexOf(name)
      if (at >= 0) left.splice(at, 1)
      return at < 0
    })
    if (gone.length) donors.push(changed.get(key)!.path)
    for (const name of gone) if (/^\w+$/.test(name)) moved.add(name)
  }
  const packageOf = (text: string) => /^package\s+(\w+)/m.exec(text)?.[1]
  const home = packageOf(snapshot.file(from)?.text ?? '')
  const platforms = platformNames()
  for (const file of canonicalPathKey(dirname(from)) === canonicalPathKey(dirname(to)) ? [] : watched) {
    if (changed.has(canonicalPathKey(file.copy)) || (filenameSuffix(file.copy, platforms) === '' && buildConstraint(file.text) === 'no build constraint')) continue
    const code = file.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    const local = canonicalPathKey(dirname(file.copy)) === canonicalPathKey(dirname(from)) && packageOf(code) === home
    const spec = source === undefined ? null : new RegExp(`^\\s*(?:import\\s+)?(?:([\\w.]+)\\s+)?"${escapeRegExp(source)}"`, 'm').exec(code)
    if (!local && (!spec || spec[1] === '_')) continue
    const qualifier = local || spec?.[1] === '.' ? '' : `${spec?.[1] ?? home}.`
    const named = [...moved].find(name => new RegExp(`(?<![\\w.])${qualifier.replace('.', '\\s*\\.\\s*')}${name}\\b`).test(code))
    if (named) throw new Error(`${toPosixSeparators(relative(snapshot.root, file.copy))} has build constraints and still names ${qualifier}${named}, which gopls left unchanged; gopls cannot check that build here`)
  }
  const checked = new Map([...watched.map(file => [canonicalPathKey(file.copy), file.copy] as const), ...[...changed].map(([key, file]) => [key, file.path] as const)])
  const found: string[] = []
  for (const [key, path] of checked) {
    const earlier = [...(before.get(key) ?? [])]
    for (const error of await errors(path)) {
      const seen = earlier.indexOf(error.message)
      if (seen >= 0) earlier.splice(seen, 1)
      else found.push(`${toPosixSeparators(relative(snapshot.root, path))}:${error.line}: ${error.message}`)
    }
  }
  return { errors: found, donors }
}

export async function prepareGoMove(env: OpEnv, source: string, target: string, position: LspRangeLike['start']): Promise<PreparedApply & { leftover?: string }> {
  const server = env.manager.getServerForFile(env.absolutePath)
  const signal = env.context.abortController?.signal
  let snapshot: GoSnapshot | undefined
  let prepared: PreparedApply
  try {
    if (!server) throw new Error('no language server claims the source file')
    if (!/^[^_.].*\.go$/.test(basename(target))) throw new Error('name a .go target that does not start with _ or .; the go command ignores those files')
    const names = filenameSuffix(env.absolutePath) === filenameSuffix(target) ? undefined : platformNames()
    const suffix = filenameSuffix(env.absolutePath, names)
    if (suffix !== filenameSuffix(target, names)) throw new Error(`a different filename suffix can change the Go build; use a name such as helper${suffix}${target.endsWith('_test.go') ? '_test' : ''}.go`)
    const permissions = env.context.getAppState().toolPermissionContext
    const unreadable = (paths: readonly string[]) => withEachPathResolvedOnce(() => paths.find(path => checkReadPermissionForTool(env.tool, { filePath: path }, permissions).behavior !== 'allow'))
    snapshot = await GoSnapshot.copy({ path: env.absolutePath, text: source }, unreadable, { ...languageServerEnv(), ...server.config.env }.GOWORK, signal)
    if (!standsInside(snapshot.real, target)) throw new Error(`the target is outside the Go workspace at ${displayPathFor(env.cwd, snapshot.real)}`)
    const copy = snapshot
    const from = copy.copyOf(env.absolutePath)
    const to = copy.copyOf(target)
    const extraction = canonicalPathKey(dirname(from)) === canonicalPathKey(dirname(to)) && !copy.file(to) && from.endsWith('_test.go') === to.endsWith('_test.go')
    const moved = await withSnapshotCommand(server, copy, signal, async connection => {
      let edit: WorkspaceEditLike
      if (extraction) {
        const actions = await connection.request<WireCodeAction[] | null>('textDocument/codeAction', { textDocument: { uri: pathToFileURL(from).href }, range: { start: position, end: position }, context: { diagnostics: [], only: ['refactor.extract.toNewFile'] } })
        const commands = (actions ?? []).flatMap(action => {
          const command = action.kind === 'refactor.extract.toNewFile' ? action.command as { command?: unknown; arguments?: unknown } | undefined : undefined
          return typeof command?.command === 'string' && (command.arguments === undefined || Array.isArray(command.arguments)) ? [{ command: command.command, arguments: command.arguments }] : []
        })
        if (commands.length !== 1) throw new Error('gopls offers no single declaration to extract at this position')
        edit = await connection.capture(commands[0]!)
      } else {
        const later = 'moving a declaration into another package, an existing file or across the _test.go boundary needs gopls v0.25 or newer'
        if (!connection.capabilities?.executeCommandProvider?.commands.includes('gopls.move_declaration')) throw new Error(`this gopls does not offer gopls.move_declaration; ${later}`)
        try {
          edit = await connection.capture({ command: 'gopls.move_declaration', arguments: [{ Locations: [{ uri: pathToFileURL(from).href, range: { start: position, end: position } }], Destination: pathToFileURL(to).href }] })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          throw new Error(message.includes('command requires additional information: waiting for an answer') ? `this gopls asks for the destination of gopls.move_declaration interactively; ${later}` : message)
        }
      }
      const normalized = normalizeWorkspaceEdit(edit, { allowCreate: true })
      if (!normalized.ok) throw new Error(normalized.reason)
      const created = normalized.files.filter(file => file.create === true)
      if (extraction && (created.length !== 1 || canonicalPathKey(dirname(uriToFilePath(created[0]!.uri))) !== canonicalPathKey(dirname(from)))) throw new Error('gopls did not extract into one new file in the source package')
      const files = extraction ? normalized.files.map(file => file.create === true ? { ...file, uri: pathToFileURL(to).href } : file) : normalized.files
      const changed = new Map<string, Changed>()
      for (const file of files) {
        const path = uriToFilePath(file.uri)
        const copied = copy.file(path)
        if (file.create === true ? canonicalPathKey(path) !== canonicalPathKey(to) || copied : !copied) throw new Error(`gopls edited ${path}, which is not part of the copied workspace`)
        const applied = applyEditsToText(copied?.text ?? '', file.edits)
        if (!applied.ok) throw new Error(applied.reason)
        changed.set(canonicalPathKey(path), { path, text: applied.text, create: file.create === true })
      }
      const moving = changed.get(canonicalPathKey(to))
      if (!changed.has(canonicalPathKey(from)) || !moving) throw new Error('gopls did not move a declaration from the source into the target')
      const { errors, donors } = await checkMove(connection, copy, changed, from, to)
      if (errors.length) throw new Error(`gopls reports ${errors.length} error(s) after the move: ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? '; …' : ''}`)
      return { files, target: moving, donors: donors.map(path => copy.file(path)!) }
    })
    const constrained = moved.donors.some(donor => filenameSuffix(donor.real) !== filenameSuffix(target))
    const constraint = (path: string, text: string) => `${filenameSuffix(path, constrained ? platformNames() : undefined) || 'no platform suffix'} and ${buildConstraint(text)}`
    const offered = constraint(target, moved.target.text)
    for (const donor of moved.donors) {
      const required = constraint(donor.real, donor.text)
      if (required !== offered) throw new Error(`${displayPathFor(env.cwd, donor.real)} builds with ${required} but the target with ${offered}; choose a target with the same build constraints`)
    }
    const touched = await copy.changed()
    if (touched) throw new Error(`the private copy of ${displayPathFor(env.cwd, touched)} changed while gopls planned the move`)
    const changes: Record<string, LspTextEditLike[]> = {}
    for (const file of [...moved.files].sort((a, b) => Number(b.create === true) - Number(a.create === true))) {
      const copied = copy.file(uriToFilePath(file.uri))
      const real = !copied ? target : canonicalPathKey(copied.real) === canonicalPathKey(env.absolutePath) ? env.absolutePath : copied.real
      changes[pathToFileURL(real).href] = copied?.text.includes('\r\n') ? file.edits.map(item => ({ ...item, newText: item.newText.replace(/\r?\n/g, '\r\n') })) : file.edits
    }
    const mapped: WorkspaceEditLike = { changes, ...(moved.target.create ? { documentChanges: [{ kind: 'create', uri: pathToFileURL(target).href }] } : {}) }
    prepared = await prepareApply(env, async synced => {
      for (const [path, text] of synced) {
        const copied = copy.file(copy.copyOf(path))
        if (copied && copied.sha !== sha256Hex(text)) throw new Error(`${displayPathFor(env.cwd, path)} changed while gopls was planning; retry`)
      }
      return mapped
    }, { synced: [env.absolutePath, source], allowCreate: moved.target.create })
  } catch (error) {
    prepared = { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
  const leftover = await snapshot?.dispose()
  if (!leftover) return prepared
  return prepared.ok ? { ...prepared, leftover } : { ok: false, reason: `${prepared.reason}; ${leftover}` }
}
