import { type ChildProcess, execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { withDeadline } from '../../../../platform/async/deadline.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { executableName } from '../../../../platform/host-os/programs.js'
import { languageServerEnv } from '../../../../platform/processes/subprocessEnv.js'
import { type LSPClient, createLSPClient } from '../../LSPClient.js'
import { type LspDiagnostic, type LspRange, offsetAt, toUri } from './lsp.js'
import type { Project, SidecarState } from './state.js'

export interface WorkspaceCompiler {
  version: string
  command?: string
  args?: string[]
  list?: string[]
  deadlineMs?: number
  lookEveryMs?: number
  relistEveryMs?: number
}

export interface CompilerDoor {
  pull(file: string): Promise<LspDiagnostic[] | undefined>
  settled(file: string): void
  stop(): void
}

interface Looked {
  at: number
  config: string
  around: string
  folders: Map<string, string>
  files: Map<string, string>
}

interface Run {
  client: LSPClient
  startedAt: number
  mirrored: Map<string, number>
  looked: Map<string, Looked>
  named: Map<string, string>
  ready: Promise<boolean>
  waiting: Set<(answer: undefined) => void>
}

const ANSWER_DEADLINE_MS = 30_000

const STARTS_ALLOWED = 2

const LOOK_EVERY_MS = 2_000

const RELIST_EVERY_MS = 30_000

const LIST_OUTPUT_BYTES = 256 * 1024 * 1024

const LIST_WITHOUT_READING = 64

const FILE_CREATED = 1

const FILE_CHANGED = 2

const FILE_DELETED = 3

const CANNOT_FIND_MODULE = 2307

const NO_DECLARATION_FILE = 7016

function nativeVersionAt(home: string): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(home, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    if (manifest.name !== 'typescript' || typeof manifest.version !== 'string') return undefined
    return Number.parseInt(manifest.version, 10) >= 7 ? manifest.version : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function executableOf(home: string): { command?: string; args?: string[] } {
  try {
    const manifest = createRequire(path.join(fs.realpathSync(home), 'package.json')).resolve(`@typescript/typescript-${process.platform}-${process.arch}/package.json`)
    const command = path.join(path.dirname(manifest), 'lib', executableName('tsc'))
    return fs.existsSync(command) ? { command, args: ['--lsp', '-stdio'] } : {}
  } catch (error) {
    passedOver(error)
    return {}
  }
}

export function resolveWorkspaceCompiler(root: string): WorkspaceCompiler | undefined {
  let dir = path.resolve(root)
  for (let i = 0; i < 40; i++) {
    const home = path.join(dir, 'node_modules', 'typescript')
    if (fs.existsSync(path.join(home, 'lib', 'typescript.js'))) return undefined
    const version = nativeVersionAt(home)
    if (version !== undefined) return { version, ...executableOf(home) }
    const parent = path.dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
  return undefined
}

function languageOf(file: string): string {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.tsx') return 'typescriptreact'
  if (ext === '.jsx') return 'javascriptreact'
  return ext === '.js' || ext === '.mjs' || ext === '.cjs' ? 'javascript' : 'typescript'
}

function reportable(item: unknown): LspDiagnostic[] {
  const found = item as { range?: LspRange; severity?: number; code?: number | string; message?: unknown }
  const severity = found.severity ?? 1
  if (!found.range || typeof found.message !== 'string' || severity > 2) return []
  return [{ range: found.range, severity, ...(found.code !== undefined ? { code: found.code } : {}), source: 'mercury-ts', message: found.message }]
}

function statOf(target: string): fs.Stats | undefined {
  try {
    return fs.statSync(target, { throwIfNoEntry: false })
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

function stampOf(stat: fs.Stats | undefined): string {
  return stat ? `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}` : ''
}

function dependencyMarks(rootDir: string, root: string): string[] {
  const marks: string[] = []
  for (const dir of new Set([rootDir, root])) {
    for (const name of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']) marks.push(path.join(dir, name))
  }
  for (let dir = rootDir; ; dir = path.dirname(dir)) {
    marks.push(path.join(dir, 'node_modules'))
    if (path.dirname(dir) === dir) break
  }
  return marks
}

function foldersOf(project: Project): Set<string> {
  const folders = new Set([project.rootDir])
  for (const file of project.fileNames) {
    for (let dir = path.dirname(file); !folders.has(dir); dir = path.dirname(dir)) {
      folders.add(dir)
      const inside = path.relative(project.rootDir, dir)
      if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) break
    }
  }
  return folders
}

function packageHomes(file: string, specifier: string): string[] {
  if (specifier === '' || specifier.startsWith('.') || specifier.startsWith('#') || specifier.includes(':') || path.isAbsolute(specifier)) return []
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
  const homes: string[] = []
  for (const wanted of [name, `@types/${name.replace(/^@/, '').replace('/', '__')}`]) {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const home = path.join(dir, 'node_modules', wanted)
      if (fs.existsSync(home)) {
        homes.push(home)
        break
      }
      if (path.dirname(dir) === dir) break
    }
  }
  return homes
}

function projectsBehind(state: SidecarState, shown: Iterable<string>): Project[] {
  const behind = new Map<string, Project>()
  const take = (project: Project | undefined): void => {
    if (!project || behind.has(project.key)) return
    behind.set(project.key, project)
    for (const referred of project.listing?.references ?? []) take(state.loadConfiguredProject(referred))
  }
  for (const file of shown) take(state.configuredProjectFor(file))
  return [...behind.values()]
}

function lookAt(project: Project, known: Looked | undefined, program: Iterable<string>, marks: string[], now: number, relistEveryMs: number, moved: Map<string, number>): Looked {
  const read = new Map<string, string>()
  const stamp = (target: string): string => {
    const held = read.get(target)
    if (held !== undefined) return held
    const fresh = stampOf(statOf(target))
    read.set(target, fresh)
    return fresh
  }
  project.listing?.relistAfter(now - relistEveryMs)
  const config = stamp(project.key)
  if (known && (config !== known.config || [...known.folders].some(([folder, was]) => stamp(folder) !== was))) project.listing?.relistAfter(now)
  const files = new Map<string, string>()
  for (const file of project.fileNames) files.set(file, stamp(file))
  for (const file of program) files.set(file, stamp(file))
  for (const mark of marks) if (path.basename(mark) === 'package.json') files.set(mark, stamp(mark))
  const folders = new Map<string, string>()
  for (const folder of foldersOf(project)) folders.set(folder, stamp(folder))
  if (known) {
    if (config !== known.config) moved.set(project.key, FILE_CHANGED)
    for (const [file, is] of files) {
      const was = known.files.get(file) ?? ''
      if (was !== is) moved.set(file, is === '' ? FILE_DELETED : was === '' ? FILE_CREATED : FILE_CHANGED)
    }
    for (const [file, was] of known.files) {
      if (was !== '' && !files.has(file) && stamp(file) === '') moved.set(file, FILE_DELETED)
    }
  }
  return { at: now, config, around: marks.map(stamp).join('|'), folders, files }
}

export function openCompilerDoor(compiler: WorkspaceCompiler & { command: string }, root: string, state: SidecarState, log: (line: string) => void): CompilerDoor {
  const deadlineMs = compiler.deadlineMs ?? ANSWER_DEADLINE_MS
  const lookEveryMs = compiler.lookEveryMs ?? LOOK_EVERY_MS
  const relistEveryMs = compiler.relistEveryMs ?? RELIST_EVERY_MS
  const toDisk = new Set<string>()
  const programs = new Map<string, Set<string>>()
  const toList = new Map<string, Project>()
  const imports = new Map<string, string>()
  const unsaid = new Set<string>()
  let run: Run | undefined
  let starts = 0
  let tail: Promise<unknown> = Promise.resolve()
  let stopped = false
  let lister: ChildProcess | undefined

  function drop(gone: Run, why: string): void {
    if (run !== gone) return
    run = undefined
    log(`the workspace's compiler is gone: ${why}`)
    for (const abandon of [...gone.waiting]) abandon(undefined)
    gone.client.stop().catch(passedOver)
  }

  function start(): Run {
    starts++
    const client = createLSPClient('workspace-typescript', error => {
      if (run?.client === client) drop(run, error.message)
    })
    client.onRequest('workspace/configuration', (params: { items?: unknown[] }) => (params.items ?? []).map(() => null))
    client.onRequest('client/registerCapability', () => null)
    const started: Run = { client, startedAt: Date.now(), mirrored: new Map(), looked: new Map(), named: new Map(), ready: Promise.resolve(false), waiting: new Set() }
    run = started
    started.ready = client
      .start(compiler.command, compiler.args ?? [], { env: languageServerEnv(), cwd: root })
      .then(() =>
        withDeadline(
          client.initialize({
            processId: process.pid,
            rootUri: toUri(root),
            workspaceFolders: [{ uri: toUri(root), name: path.basename(root) }],
            capabilities: { general: { positionEncodings: ['utf-16'] }, textDocument: { diagnostic: {} }, workspace: { workspaceFolders: true, configuration: true } },
          }),
          deadlineMs,
          () => undefined,
        ),
      )
      .then(answer => {
        const encoding = answer?.capabilities.positionEncoding
        if (answer === undefined || (encoding !== undefined && encoding !== 'utf-16')) throw new Error(`it did not initialise in UTF-16 positions (${String(encoding ?? 'no answer')})`)
        log(`diagnostics by the workspace's typescript@${compiler.version}: ${compiler.command} pid=${String(client.pid)}`)
        return true
      })
      .catch((error: unknown) => {
        drop(started, error instanceof Error ? error.message : String(error))
        return false
      })
    return started
  }

  function asked(to: Run, file: string): Promise<{ items?: unknown } | undefined> {
    return new Promise(resolve => {
      to.waiting.add(resolve)
      to.client
        .sendRequest<{ items?: unknown }>('textDocument/diagnostic', { textDocument: { uri: toUri(file) } })
        .then(resolve, (error: unknown) => {
          log(`the workspace's compiler refused ${file}: ${error instanceof Error ? error.message : String(error)}`)
          resolve(undefined)
        })
        .finally(() => to.waiting.delete(resolve))
    })
  }

  function tell(to: Run, method: string, params: unknown): void {
    to.client.sendNotification(method, params).catch(error => drop(to, error instanceof Error ? error.message : String(error)))
  }

  function opened(to: Run, file: string, version: number, text: string): void {
    tell(to, 'textDocument/didOpen', { textDocument: { uri: toUri(file), languageId: languageOf(file), version, text } })
  }

  function closed(to: Run, file: string): void {
    tell(to, 'textDocument/didClose', { textDocument: { uri: toUri(file) } })
  }

  function importsMoved(file: string): boolean {
    const text = state.textOf(file)
    if (text === undefined) return true
    const read = state.ts.preProcessFile(text, true, true)
    const now = [...read.importedFiles, ...read.referencedFiles, ...read.typeReferenceDirectives, ...read.libReferenceDirectives].map(named => named.fileName).sort().join('\n')
    const was = imports.get(file)
    imports.set(file, now)
    return was !== now
  }

  function took(project: Project, files: Set<string>, ms: number): void {
    const last = programs.get(project.key)
    programs.set(project.key, files)
    log(`the workspace's compiler lists ${files.size} files for ${project.key} (${ms} ms)`)
    const known = run?.looked.get(project.key)
    if (!run || !known) return
    for (const file of files) {
      if (known.files.has(file)) continue
      const stat = statOf(file)
      known.files.set(file, stampOf(stat))
      if (stat && (last ? !last.has(file) : stat.ctimeMs > run.startedAt)) unsaid.add(file)
    }
  }

  function listNext(): void {
    const project = toList.values().next().value
    if (stopped || lister || !project) return
    toList.delete(project.key)
    const began = Date.now()
    try {
      lister = execFile(compiler.command, [...(compiler.list ?? []), '--project', project.key, '--listFilesOnly'], { cwd: project.rootDir, env: { ...languageServerEnv() }, windowsHide: true, timeout: deadlineMs, maxBuffer: LIST_OUTPUT_BYTES, encoding: 'utf8' }, (error, stdout) => {
        lister = undefined
        if (stopped) return
        const files = stdout.split(/\r?\n/).filter(line => path.isAbsolute(line) && !/: error TS\d+:/.test(line)).map(line => path.resolve(line))
        if (error === null || (typeof error.code === 'number' && files.length > 0)) took(project, new Set(files), Date.now() - began)
        else log(`the workspace's compiler did not list ${project.key}: ${error.message.slice(0, 300)}`)
        listNext()
      })
    } catch (error) {
      log(`the workspace's compiler did not list ${project.key}: ${error instanceof Error ? error.message : String(error)}`)
      listNext()
    }
  }

  function arrived(to: Run, file: string, text: string, items: unknown[]): string[] {
    const homes: string[] = []
    for (const item of items) {
      const found = item as { code?: unknown; range?: LspRange }
      if ((found.code !== CANNOT_FIND_MODULE && found.code !== NO_DECLARATION_FILE) || !found.range) continue
      for (const home of packageHomes(file, text.slice(offsetAt(text, found.range.start) + 1, offsetAt(text, found.range.end) - 1))) {
        const stamp = stampOf(statOf(home))
        if (to.named.get(home) === stamp) continue
        to.named.set(home, stamp)
        homes.push(home)
      }
    }
    return homes
  }

  function look(to: Run, shown: Iterable<string>): void {
    const now = Date.now()
    const listed = [...unsaid]
    unsaid.clear()
    const moved = new Map<string, number>()
    for (const file of toDisk) {
      if (importsMoved(file)) for (const project of projectsBehind(state, [file])) toList.set(project.key, project)
    }
    for (const project of projectsBehind(state, shown)) {
      const known = to.looked.get(project.key)
      if (known && now - known.at < lookEveryMs) continue
      const found = new Map<string, number>()
      const next = lookAt(project, known, programs.get(project.key) ?? [], dependencyMarks(project.rootDir, root), now, relistEveryMs, found)
      to.looked.set(project.key, next)
      for (const [file, kind] of found) moved.set(file, kind)
      const listMoved = known ? next.around !== known.around || found.size > LIST_WITHOUT_READING || [...found].some(([file, kind]) => kind !== FILE_CHANGED || file === project.key || importsMoved(file)) : !programs.has(project.key)
      if (listMoved) toList.set(project.key, project)
    }
    const changes = [
      ...listed.filter(file => moved.get(file) !== FILE_DELETED).flatMap(file => [FILE_CHANGED, FILE_CREATED].map(type => ({ uri: toUri(file), type }))),
      ...[...moved].map(([file, type]) => ({ uri: toUri(file), type })),
    ]
    if (changes.length > 0) tell(to, 'workspace/didChangeWatchedFiles', { changes })
  }

  function settle(to: Run, lent: string | undefined): void {
    for (const [file, doc] of state.openDocs) {
      const sent = to.mirrored.get(file)
      if (sent === doc.version) continue
      if (sent === undefined) opened(to, file, doc.version, doc.text)
      else tell(to, 'textDocument/didChange', { textDocument: { uri: toUri(file), version: doc.version }, contentChanges: [{ text: doc.text }] })
      to.mirrored.set(file, doc.version)
    }
    for (const file of [...to.mirrored.keys()]) {
      if (state.openDocs.has(file)) continue
      closed(to, file)
      to.mirrored.delete(file)
      toDisk.delete(file)
    }
    for (const file of toDisk) {
      if (to.mirrored.has(file)) continue
      const text = state.textOf(file)
      if (text === undefined) {
        tell(to, 'workspace/didChangeWatchedFiles', { changes: [{ uri: toUri(file), type: FILE_DELETED }] })
      } else if (file !== lent) {
        opened(to, file, 0, text)
        closed(to, file)
      }
    }
    toDisk.clear()
  }

  async function answerFor(file: string): Promise<LspDiagnostic[] | undefined> {
    if (stopped) return undefined
    const live = run ?? (starts < STARTS_ALLOWED ? start() : undefined)
    if (!live || !(await live.ready) || run !== live) return undefined
    const lent = !state.openDocs.has(file)
    look(live, [file, ...state.openDocs.keys(), ...toDisk])
    settle(live, lent ? file : undefined)
    const shown = lent ? state.textOf(file) : state.openDocs.get(file)?.text
    if (shown === undefined) return undefined
    if (lent) opened(live, file, 0, shown)
    const ask = (): Promise<{ items?: unknown } | undefined> =>
      withDeadline(asked(live, file), deadlineMs, () => {
        drop(live, `no answer for ${file} in ${deadlineMs} ms`)
        return undefined
      })
    let answer = await ask()
    const homes = run === live && Array.isArray(answer?.items) ? arrived(live, file, shown, answer.items) : []
    if (homes.length > 0) {
      const behind = projectsBehind(state, [file])
      for (const project of behind) toList.set(project.key, project)
      tell(live, 'workspace/didChangeWatchedFiles', { changes: [...homes.map(home => ({ uri: toUri(home), type: FILE_CREATED })), ...behind.map(project => ({ uri: toUri(project.key), type: FILE_CHANGED }))] })
      answer = await ask()
    }
    if (lent && run === live) closed(live, file)
    listNext()
    return Array.isArray(answer?.items) ? answer.items.flatMap(reportable) : undefined
  }

  return {
    pull(file) {
      const next = tail.then(() => answerFor(file))
      tail = next.catch(passedOver)
      return next
    },
    settled(file) {
      if (run) toDisk.add(file)
    },
    stop() {
      stopped = true
      lister?.kill()
      if (run) drop(run, 'the sidecar is ending')
    },
  }
}
