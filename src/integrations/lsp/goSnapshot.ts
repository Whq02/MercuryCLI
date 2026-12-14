import { isUtf8 } from 'node:buffer'
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { foldCaseInsensitivePath, standsInside, toPosixSeparators } from '../../platform/host-os/paths.js'
import { sha256Hex } from '../../platform/primitives/hash.js'

const MOST_FILES = 10_000
const MOST_BYTES = 200 * 1024 * 1024
const MOST_FILE_BYTES = 10_000_000
const WINDOWS_MAX_PATH = 260
const MODULE_FILES = new Set(['go.mod', 'go.sum', 'go.work', 'go.work.sum'])

type CopiedFile = { real: string; copy: string; text: string; sha: string; written: string }

function goWorkspace(source: string, gowork: string | undefined): { real: string; work?: string } {
  if (gowork && gowork !== 'off') {
    if (!isAbsolute(gowork) || !standsInside(dirname(gowork), source)) throw new Error(`GOWORK names ${gowork}, which does not hold the source file`)
    return { real: dirname(gowork), work: gowork }
  }
  let module: string | undefined
  for (let dir = dirname(source); ; dir = dirname(dir)) {
    module ??= existsSync(join(dir, 'go.mod')) ? dir : undefined
    if (gowork !== 'off' && existsSync(join(dir, 'go.work'))) return { real: dir, work: join(dir, 'go.work') }
    if (dirname(dir) === dir) break
  }
  if (module === undefined) throw new Error('the source file is not inside a Go module (no go.mod above it)')
  return { real: module }
}

function localPaths(text: string): Array<{ start: number; end: number; path: string }> {
  const found: Array<{ start: number; end: number; path: string }> = []
  let block: string | undefined
  let offset = 0
  for (const line of text.split('\n')) {
    const tokens = [...line.matchAll(/\/\/.*|"(?:[^"\\]|\\.)*"|=>|[^\s"]+?(?==>|\s|$)/g)].filter(token => !token[0].startsWith('//')).map(token => ({
      start: offset + token.index,
      end: offset + token.index + token[0].length,
      text: token[0].startsWith('"') ? JSON.parse(token[0]) as string : token[0],
    }))
    offset += line.length + 1
    let verb = block
    let entry = tokens
    if (block === undefined) {
      verb = tokens[0]?.text
      entry = tokens.slice(1)
      if (entry.length === 1 && entry[0]!.text === '(') {
        block = verb
        continue
      }
    } else if (tokens[0]?.text === ')') {
      block = undefined
      continue
    }
    const arrow = entry.findIndex(token => token.text === '=>')
    const path = verb === 'use' && entry.length === 1 ? entry[0] : verb === 'replace' && arrow > 0 && entry.length === arrow + 2 ? entry[arrow + 1] : undefined
    if (path && (verb === 'use' || /^\.\.?([\\/]|$)/.test(path.text) || isAbsolute(path.text))) found.push({ start: path.start, end: path.end, path: path.text })
  }
  return found
}

async function removeFolder(folder: string): Promise<string | undefined> {
  try {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    return undefined
  } catch (error) {
    return `the private copy at ${folder} was not removed: ${error instanceof Error ? error.message : String(error)}`
  }
}

export class GoSnapshot {
  private constructor(
    readonly real: string,
    readonly root: string,
    readonly scratch: string,
    readonly env: Record<string, string>,
    private readonly folder: string,
    private readonly copied: Map<string, CopiedFile>,
  ) {}

  static async copy(source: { path: string; text: string }, unreadable: (paths: readonly string[]) => string | undefined, gowork: string | undefined, signal?: AbortSignal): Promise<GoSnapshot> {
    const { real, work } = goWorkspace(source.path, gowork)
    const planned: string[] = []
    let bytes = 0
    const pending = [real]
    while (pending.length) {
      const dir = pending.pop()!
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        signal?.throwIfAborted()
        const path = join(dir, entry.name)
        if (/^[._]/.test(entry.name) || entry.name === 'testdata' || entry.name === 'node_modules') continue
        const wanted = entry.name.endsWith('.go') || MODULE_FILES.has(entry.name) || (entry.name === 'modules.txt' && basename(dir) === 'vendor')
        if (entry.isSymbolicLink() && (wanted || (await stat(path).catch(() => undefined))?.isDirectory())) throw new Error(`${path} is a link; a Go move is planned on a link-free copy of the workspace at ${real}`)
        if (entry.isDirectory()) {
          pending.push(path)
          continue
        }
        if (!entry.isFile() || !wanted) continue
        const { size } = await lstat(path)
        if (size > MOST_FILE_BYTES) throw new Error(`${path} is larger than ${MOST_FILE_BYTES} bytes`)
        bytes += size
        planned.push(path)
        if (planned.length > MOST_FILES) throw new Error(`the Go workspace at ${real} has more than ${MOST_FILES} Go and module files, the most a move copies; move inside a smaller module`)
        if (bytes > MOST_BYTES) throw new Error(`the Go and module files of the workspace at ${real} pass ${MOST_BYTES / 1024 / 1024} MB, the most a move copies; move inside a smaller module`)
      }
    }
    const sourceKey = foldCaseInsensitivePath(source.path)
    if (!planned.some(path => foldCaseInsensitivePath(path) === sourceKey)) throw new Error(`the go command ignores ${source.path}`)
    const denied = unreadable(planned)
    if (denied) throw new Error(`copying the Go workspace at ${real} needs permission to read ${denied}`)
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'go-move-')))
    const root = join(folder, 'workspace')
    const scratch = join(folder, 'worker')
    try {
      await mkdir(scratch)
      const copyOf = (path: string) => join(root, relative(real, path))
      const files: Array<CopiedFile & { content: string }> = []
      for (const path of planned) {
        const copy = copyOf(path)
        if (process.platform === 'win32' && copy.length >= WINDOWS_MAX_PATH) throw new Error(`the private copy of ${toPosixSeparators(relative(real, path))} would need a ${copy.length}-character path; Windows paths stop at ${WINDOWS_MAX_PATH - 1} characters`)
        const raw = foldCaseInsensitivePath(path) === sourceKey ? Buffer.from(source.text) : await readFile(path)
        if (!isUtf8(raw)) throw new Error(`${path} is not UTF-8 text`)
        const text = raw.toString('utf8')
        let content = text
        if (basename(path) === 'go.mod' || basename(path) === 'go.work') {
          for (const local of localPaths(text).reverse()) {
            const target = isAbsolute(local.path) ? local.path : resolve(dirname(path), local.path)
            if (foldCaseInsensitivePath(target) !== foldCaseInsensitivePath(real) && !standsInside(real, target)) throw new Error(`${path} points to ${local.path}, outside the workspace at ${real} that a move copies`)
            if (isAbsolute(local.path)) content = `${content.slice(0, local.start)}${JSON.stringify(copyOf(target))}${content.slice(local.end)}`
          }
        }
        files.push({ real: path, copy, text, sha: sha256Hex(text), written: sha256Hex(content), content })
      }
      for (const { copy, content } of files) {
        await mkdir(dirname(copy), { recursive: true })
        await writeFile(copy, content, { flag: 'wx' })
      }
      const copied = new Map(files.map(file => [foldCaseInsensitivePath(file.copy), { real: file.real, copy: file.copy, text: file.text, sha: file.sha, written: file.written }]))
      return new GoSnapshot(real, root, scratch, { GOPROXY: 'off', GOWORK: work ? copyOf(work) : 'off' }, folder, copied)
    } catch (error) {
      const left = await removeFolder(folder)
      throw left ? new Error(`${error instanceof Error ? error.message : String(error)}; ${left}`) : error
    }
  }

  copyOf(path: string): string {
    return join(this.root, relative(this.real, path))
  }

  file(copy: string): Readonly<CopiedFile> | undefined {
    return this.copied.get(foldCaseInsensitivePath(copy))
  }

  files(): Iterable<Readonly<CopiedFile>> {
    return this.copied.values()
  }

  importPath(dir: string): string | undefined {
    for (let at = dir; at === this.root || standsInside(this.root, at); at = dirname(at)) {
      const module = this.file(join(at, 'go.mod'))
      const path = module && /^\s*module\s+(?:"([^"]+)"|(\S+))/m.exec(module.text)
      if (path) return [path[1] ?? path[2], ...toPosixSeparators(relative(at, dir)).split('/').filter(Boolean)].join('/')
    }
    return undefined
  }

  async changed(): Promise<string | undefined> {
    for (const file of this.copied.values()) {
      if (sha256Hex(await readFile(file.copy, 'utf8')) !== file.written) return file.real
    }
    return undefined
  }

  dispose(): Promise<string | undefined> {
    return removeFolder(this.folder)
  }
}
