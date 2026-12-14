import { constants } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { LSPServerInstance } from '../../../integrations/lsp/LSPServerInstance.js'
import { mapWithConcurrency } from '../../../platform/async/concurrency.js'
import { sleep } from '../../../platform/async/sleep.js'
import { sha256Hex } from '../../../platform/primitives/hash.js'
import type { ReadScope } from './files.js'
import { cmakeFile, family, type Graph } from './graph.js'
import type { Ecosystem } from './manifests.js'

const QUIET_MS = 2_000
const MOST_KEPT = 512
const MOST_KEPT_BYTES = 16 * 1024 * 1024
const MOST_PASSES = 64
const UNWALKED = new Set(['.git', '.hg', '.svn', '.mercury', 'node_modules', 'venv', '.venv', '.tox', '__pycache__', '.mypy_cache', '.pytest_cache', '.yarn'])

const PINNED: Record<Ecosystem, readonly string[]> = {
  node: ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'],
  cargo: ['Cargo.lock', 'rust-project.json', 'rust-toolchain', 'rust-toolchain.toml'],
  go: ['go.sum', 'go.work.sum'],
  python: ['uv.lock', 'poetry.lock', 'Pipfile.lock'],
  cmake: ['compile_commands.json'],
}

declare const sealed: unique symbol
export type Key = { readonly digest: string; readonly keepable: boolean; readonly [sealed]: 'impact-evidence' }
export type Inputs = { readonly digest: string; readonly keepable: boolean }
export type Proof = { readonly inputs: string[]; readonly cited: string[]; readonly digest: string; readonly keepable: boolean }
export type Measure = Awaited<ReturnType<typeof measuring>>
type Stamp = { sig: string; at: number } | undefined
type Kept = { key: string; value: unknown; inputs: string[]; digest: string; cited: string[]; bytes: number }

const UNMEASURED: Inputs = { digest: '', keepable: false }
const kept = new Map<string, Kept>()
const passes = new Map<string, { serial: number; active: boolean }>()
let keptBytes = 0
let passCount = 0

async function stampOf(file: string): Promise<Stamp> {
  try {
    const info = await stat(file, { bigint: true })
    return { sig: `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`, at: Number((info.mtimeNs > info.ctimeNs ? info.mtimeNs : info.ctimeNs) / 1_000_000n) }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { sig: 'absent', at: 0 } : undefined
  }
}

async function stampsOf(paths: readonly string[]): Promise<Map<string, Stamp>> {
  const rows = await mapWithConcurrency(paths, 16, stampOf)
  return new Map(paths.map((path, index) => [path, rows[index]]))
}

function digestOf(rows: readonly (readonly [string, Stamp])[]): string {
  return sha256Hex(rows.map(([path, stamp]) => `${path}\0${stamp?.sig ?? 'unmeasured'}`).join('\n'))
}

async function walk(root: string, wanted: (name: string) => boolean, scope: ReadScope) {
  const files: string[] = []
  const sealedDirs: string[] = []
  const blind: string[] = []
  for (const pending = [root]; pending.length;) {
    scope.signal?.throwIfAborted()
    const dir = pending.pop()!
    if (scope.allow && !scope.allow(dir)) {
      blind.push(dir)
      continue
    }
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !UNWALKED.has(entry.name)) pending.push(join(dir, entry.name))
        else if (entry.isFile() && wanted(entry.name)) files.push(join(dir, entry.name))
      }
    } catch {
      if (await access(dir, constants.X_OK).then(() => true, () => false)) blind.push(dir)
      else sealedDirs.push(dir)
    }
  }
  return { files: files.sort(), sealedDirs, blind: blind.sort() }
}

export async function measuring(graph: Graph, investigated: readonly string[], scope: ReadScope, signal: AbortSignal) {
  const kindOf = (file: string): Ecosystem | undefined => family(file) ?? (cmakeFile.test(basename(file)) ? 'cmake' : undefined)
  const kinds = new Set(investigated.flatMap(file => family(file) ?? []))
  const seen = kinds.size ? await walk(graph.root, name => { const kind = kindOf(name); return kind !== undefined && kinds.has(kind) }, scope) : { files: [], sealedDirs: [], blind: [] }
  const pinned = (kind: Ecosystem): string[] => [graph.root, ...graph.units.filter(unit => unit.kind === kind).map(unit => unit.dir)].flatMap(dir => PINNED[kind].map(name => join(dir, name)))
  const tracked = [...new Set([...seen.files, ...seen.sealedDirs, ...[...kinds].flatMap(pinned), ...investigated])]
  const started = Date.now()
  const old = (stamp: Stamp): boolean => stamp !== undefined && stamp.at < started - QUIET_MS
  let stamps = await stampsOf(tracked)
  let settled = (path: string): boolean => old(stamps.get(path))
  if ([...stamps.values()].some(stamp => stamp !== undefined && !old(stamp))) {
    await sleep(QUIET_MS, signal)
    scope.signal?.throwIfAborted()
    const first = stamps
    stamps = await stampsOf(tracked)
    settled = path => { const stamp = stamps.get(path); return stamp !== undefined && stamp.sig === first.get(path)?.sig }
  }
  const late = new Map<string, Promise<Stamp>>()
  const lookup = (path: string): Promise<Stamp> => {
    if (stamps.has(path)) return Promise.resolve(stamps.get(path))
    let stamp = late.get(path)
    if (!stamp) late.set(path, stamp = stampOf(path))
    return stamp
  }
  const blindText = seen.blind.join('\n')
  const inputsOf = (paths: readonly string[], listed?: string): Inputs => {
    const sorted = [...new Set(paths)].sort()
    return {
      digest: sha256Hex(`${listed ?? ''}\0${digestOf(sorted.map(path => [path, stamps.get(path)] as const))}`),
      keepable: (listed === undefined || !seen.blind.length) && sorted.every(settled),
    }
  }
  const listing = (kind: Ecosystem): string[] => seen.files.filter(file => kindOf(file) === kind)
  const ecosystems = new Map<Ecosystem, Inputs>()
  let layout: Inputs | undefined
  return {
    source: (file: string): Inputs => inputsOf([file]),
    ecosystem(file: string): Inputs {
      const kind = kindOf(file)
      if (!kind) return UNMEASURED
      let inputs = ecosystems.get(kind)
      if (!inputs) ecosystems.set(kind, inputs = inputsOf([...listing(kind), ...pinned(kind), ...seen.sealedDirs], blindText))
      return inputs
    },
    layout(): Inputs {
      const files = listing('node')
      layout ??= inputsOf([...files.filter(file => basename(file) === 'package.json'), ...pinned('node'), ...seen.sealedDirs], `${blindText}\0${files.join('\n')}`)
      return layout
    },
    async files(paths: readonly string[]): Promise<string> {
      return digestOf(await Promise.all(paths.map(async path => [path, await lookup(path)] as const)))
    },
    async afterRead(evidence: { cited: string[]; reads?: string[] }): Promise<Proof> {
      const inputs = [...new Set([...evidence.reads ?? [], ...evidence.cited])].sort()
      const now = await stampsOf(inputs)
      const unchanged = (path: string): boolean => stamps.has(path) ? settled(path) && now.get(path)?.sig === stamps.get(path)?.sig : old(now.get(path))
      return { inputs, cited: [...new Set(evidence.cited)].sort(), digest: digestOf(inputs.map(path => [path, now.get(path)] as const)), keepable: inputs.every(unchanged) }
    },
  }
}

export function toolchainOf(server: LSPServerInstance): string | undefined {
  return server.state === 'running' ? JSON.stringify([server.name, server.config, server.generation]) : undefined
}

export function seal(...parts: (string | Inputs)[]): Key {
  return {
    digest: sha256Hex(parts.map(part => typeof part === 'string' ? part : part.digest).join('\0')),
    keepable: parts.every(part => typeof part === 'string' || part.keepable),
  } as Key
}

function entryOf(key: string, value: unknown, proof: Pick<Proof, 'inputs' | 'cited' | 'digest'>): Kept {
  const bytes = Buffer.byteLength(JSON.stringify(value)) + [...proof.cited, ...proof.inputs].reduce((sum, path) => sum + Buffer.byteLength(path), 0)
  return { key, value, inputs: proof.inputs, digest: proof.digest, cited: proof.cited, bytes }
}

function forget(id: string): void {
  const entry = kept.get(id)
  if (!entry) return
  kept.delete(id)
  keptBytes -= entry.bytes
}

function admit(id: string, entry: Kept): void {
  forget(id)
  kept.set(id, entry)
  keptBytes += entry.bytes
  for (const old of kept.keys()) {
    if (kept.size <= MOST_KEPT && keptBytes <= MOST_KEPT_BYTES) break
    forget(old)
  }
}

export async function recall<T>(id: string, key: Key, measure: Measure, allow: (file: string) => boolean): Promise<T | undefined> {
  const entry = kept.get(id)
  if (!entry) return undefined
  const fresh = entry.key === key.digest && entry.cited.every(allow) && await measure.files(entry.inputs) === entry.digest
  if (kept.get(id) !== entry) return fresh ? entry.value as T : undefined
  if (!fresh) {
    forget(id)
    return undefined
  }
  kept.delete(id)
  kept.set(id, entry)
  return entry.value as T
}

export function keep(id: string, key: Key, value: unknown, proof: Proof): boolean {
  if (!key.keepable || !proof.keepable) return false
  const entry = entryOf(key.digest, value, proof)
  if (entry.bytes > MOST_KEPT_BYTES) return false
  admit(id, entry)
  return true
}

type Cursor = { count: number; digest: string }
type Page<T> = { shown: T[]; previous: number; remaining: number; continuing: boolean }

export function passOf<T>(request: string) {
  const investigation = sha256Hex(request)
  const previous = passes.get(investigation)
  const token = { serial: previous && !previous.active ? previous.serial : ++passCount, active: true }
  passes.delete(investigation)
  passes.set(investigation, token)
  for (const old of passes.keys()) {
    if (passes.size <= MOST_PASSES) break
    passes.delete(old)
  }
  const prefix = `shown\0${token.serial}\0`
  const seen = new Map<string, Cursor>()
  const fresh = new Map<string, Kept>()
  const pending = new Map<string, { key: Key; proof: Proof }>()
  const groups = new Map<string, Set<T>>()
  return {
    async earlier(id: string, key: Key, measure: Measure, allow: (file: string) => boolean): Promise<boolean> {
      const mark = await recall<Cursor | null>(prefix + id, key, measure, allow)
      if (passes.get(investigation) !== token) return false
      if (mark) seen.set(id, mark)
      return mark === null
    },
    record(id: string, key: Key, proof: Proof, cached: boolean): void {
      if (cached) fresh.set(id, kept.get(id)!)
      else if (proof.keepable) pending.set(id, { key, proof })
    },
    group(id: string): Set<T> {
      const rows = new Set<T>()
      groups.set(id, rows)
      return rows
    },
    close(ordered: T[], limit: number, left: boolean): Page<T> {
      const rank = new Map(ordered.map((row, i) => [row, i]))
      const displayed = new Set<T>()
      const progress = [...groups].map(([id, rows]) => {
        const sorted = [...rows].sort((a, b) => rank.get(a)! - rank.get(b)!)
        const digest = (count: number): string => sha256Hex(JSON.stringify(sorted.slice(0, count)))
        const prior = seen.get(id)
        const offset = prior && prior.count <= sorted.length && prior.digest === digest(prior.count) ? prior.count : 0
        for (let i = 0; i < offset; i++) displayed.add(sorted[i]!)
        return { id, sorted, digest, offset }
      })
      const previous = displayed.size
      const shown = (previous ? ordered.filter(row => !displayed.has(row)) : ordered).slice(0, limit)
      for (const row of shown) displayed.add(row)
      const remaining = ordered.length - displayed.size
      const page = { shown, previous, remaining, continuing: false }
      if (passes.get(investigation) !== token) return page
      token.active = false
      if (!left && !remaining) {
        for (const id of [...kept.keys()]) if (id.startsWith(prefix)) forget(id)
        passes.delete(investigation)
        return page
      }
      const advanced: string[] = []
      for (const { id, sorted, digest, offset } of progress) {
        const unkept = pending.get(id)
        const cache = kept.get(id)
        const entry = unkept?.proof ?? cache
        const key = unkept?.key.digest ?? cache?.key
        if (!entry || !key) continue
        if (!unkept && !remaining && !previous) continue
        let count = offset
        while (count < sorted.length && displayed.has(sorted[count]!)) count++
        const done = !!unkept && count === sorted.length
        if (!count && !done) continue
        const mark = entryOf(key, done ? null : { count, digest: digest(count) }, entry)
        if (mark.bytes > MOST_KEPT_BYTES) continue
        admit(prefix + id, mark)
        if (done || count > offset) advanced.push(prefix + id)
      }
      page.continuing = advanced.some(id => kept.has(id)) || left && [...fresh].some(([id, value]) => kept.get(id) === value)
      return page
    },
  }
}
