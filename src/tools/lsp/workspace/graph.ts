import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import picomatch from 'picomatch'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { gitInitRefusal } from '../../../platform/files/projectBoundary.js'
import { inside, readWorkspaceText, workspaceFiles, type ReadScope } from './files.js'
import { goEntries } from './go.js'
import { goManifest, nodeManifest, pyName, tomlManifest, unit, type Ecosystem, type Unit } from './manifests.js'
import { cmakeTargets } from './cmake.js'

export function family(file: string): Ecosystem | undefined {
  const name = basename(file)
  if (/^(?:package\.json|(?:ts|js)config(?:\..+)?\.json)$|\.[cm]?[jt]sx?$/i.test(name)) return 'node'
  if (/^(?:pyproject\.toml|pyrightconfig\.json)$|\.pyi?$/.test(name)) return 'python'
  if (/^Cargo\.toml$|\.rs$/.test(name)) return 'cargo'
  if (/^go\.(mod|work)$|\.go$/.test(name)) return 'go'
  if (/^CMakeLists\.txt$|\.(?:h|hpp|hh|hxx|c|cpp|cc|cxx)$/i.test(name)) return 'cmake'
  return undefined
}

const manifest = /^(?:package\.json|(?:ts|js)config(?:\..+)?\.json|Cargo\.toml|pyproject\.toml|go\.mod|go\.work)$/
export const cmakeFile = /^(?:CMakeLists\.txt|CMakeCache\.txt|(?:index|codemodel|target)-.*\.json)$/

export type Graph = {
  root: string
  units: Unit[]
  files: string[]
  goImporters: Map<string, Set<string>>
  workspace: Map<Unit, Unit>
  reverse: Map<Unit, Set<Unit>>
  gaps: string[]
  owners(file: string): Unit[]
}

function workspaceOf(project: Unit, units: Unit[]): Unit | undefined {
  for (const parent of units) {
    if (parent.kind !== project.kind || !parent.members || !inside(parent.dir, project.dir)) continue
    if (project === parent) return parent
    const name = toPosixSeparators(relative(parent.dir, project.dir))
    const matches = (pattern: string): boolean => picomatch.isMatch(name, pattern.replace(/^\.\//, '').replace(/\/$/, ''), { nonegate: true })
    if (parent.excluded?.some(matches) || parent.members.some(m => m.startsWith('!') && matches(m.slice(1)))) continue
    if (parent.members.some(m => !m.startsWith('!') && matches(m))) return parent
  }
  return undefined
}

function unitsForFile(units: Unit[], file: string): Unit[] {
  const kind = family(file)
  if (kind === 'cmake') return units.filter(u => u.kind === kind && (u.sources?.includes(file) || basename(file) === 'CMakeLists.txt' && inside(u.dir, file)))
  const closest = units.find(u => (!kind || u.kind === kind) && inside(u.dir, file))
  return closest ? [closest] : []
}

function dependencyEdges(units: Unit[], workspace: Map<Unit, Unit>, gaps: string[]): Map<Unit, Set<Unit>> {
  const reverse = new Map<Unit, Set<Unit>>()
  const key = (kind: Ecosystem, name: string) => `${kind}:${kind === 'python' ? pyName(name) : name}`
  const byName = new Map<string, Unit[]>()
  const byDir = new Map<string, Unit>()
  for (const target of units) {
    const id = key(target.kind, target.name)
    byName.set(id, [...(byName.get(id) ?? []), target])
    byDir.set(`${target.kind}:${target.dir}`, target)
  }
  for (const from of units) for (const raw of from.deps) {
    const owner = workspace.get(from)
    const dep = (raw.inherited ? owner?.inherited?.get(raw.inherited) : from.kind === 'go' && raw.name ? from.inherited?.get(raw.name) ?? owner?.inherited?.get(raw.name) : undefined) ?? raw
    const matches = dep.name ? byName.get(key(from.kind, dep.name)) ?? [] : []
    const local = matches.filter(target => !owner || workspace.get(target) === owner)
    if (!dep.dir && local.length > 1) {
      gaps.push(`${from.name}: more than one local package named ${dep.name}`)
      continue
    }
    const target = dep.dir ? byDir.get(`${from.kind}:${dep.dir}`) : local[0]
    if (!target || target === from) continue
    const callers = reverse.get(target) ?? new Set<Unit>()
    callers.add(from)
    reverse.set(target, callers)
  }
  return reverse
}

export function dependants(graph: Graph, seeds: Iterable<Unit>): Set<Unit> {
  const found = new Set(seeds)
  for (const member of found) for (const consumer of graph.reverse.get(member) ?? []) found.add(consumer)
  return found
}

export async function readGraph(root: string, changed: readonly string[], scope: ReadScope): Promise<Graph> {
  const kinds = new Set(changed.map(family).filter((kind): kind is Ecosystem => kind !== undefined))
  const wanted = (name: string): boolean => {
    const kind = family(name)
    return kind ? kinds.has(kind) : kinds.has('cmake') && cmakeFile.test(name)
  }
  const gaps: string[] = []
  const boundary = gitInitRefusal(root)
  const files = boundary && boundary.kind !== 'not-a-project' ? [] : await workspaceFiles(root, wanted, scope, gaps)
  if (boundary && boundary.kind !== 'not-a-project') gaps.push(boundary.words)
  const groups = new Map<string, Unit>()
  for (const file of files) {
    if (!manifest.test(basename(file))) continue
    const kind = family(file)!
    const dir = dirname(file)
    const id = `${kind}:${dir}`
    const target = groups.get(id) ?? unit(kind, dir)
    try {
      const text = await readWorkspaceText(file, scope)
      if (kind === 'node') nodeManifest(target, file, text)
      else if (kind === 'go') goManifest(target, text, basename(file) === 'go.work')
      else await tomlManifest(target, text)
      groups.set(id, target)
    } catch (error) {
      scope.signal?.throwIfAborted()
      gaps.push(`${relative(root, file)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const units = [...groups.values()]
  if (kinds.has('cmake')) units.push(...await cmakeTargets(root, new Set(files), scope, gaps))
  units.sort((a, b) => b.dir.length - a.dir.length || a.dir.localeCompare(b.dir))
  const workspace = new Map<Unit, Unit>()
  for (const target of units) {
    target.name ||= toPosixSeparators(relative(root, target.dir)) || basename(root)
    const home = workspaceOf(target, units)
    if (home) workspace.set(target, home)
  }
  const folders = new Map<string, Unit[]>()
  const owners = (file: string): Unit[] => {
    const path = resolve(root, file)
    const kind = family(path)
    if (!kind || kind === 'cmake') return unitsForFile(units, path)
    const key = `${kind}\n${dirname(path)}`
    let found = folders.get(key)
    if (!found) folders.set(key, found = unitsForFile(units, path))
    return found
  }
  const goImporters = new Map<string, Set<string>>()
  if (kinds.has('go')) {
    const modules = units.filter(u => u.kind === 'go' && files.includes(join(u.dir, 'go.mod'))).sort((a, b) => b.name.length - a.name.length)
    for (const file of files) {
      if (extname(file) !== '.go') continue
      const [from] = owners(file)
      if (!from) continue
      try {
        for (const row of goEntries(await readWorkspaceText(file, scope), 'import')) {
          const path = row.at(-1)!
          const dep = modules.find(u => path === u.name || path.startsWith(`${u.name}/`))
          if (!dep) continue
          if (dep !== from) from.deps.push({ name: dep.name })
          const dir = resolve(dep.dir, path.slice(dep.name.length + 1))
          const consumers = goImporters.get(dir) ?? new Set<string>()
          consumers.add(dirname(file))
          goImporters.set(dir, consumers)
        }
      } catch {
        scope.signal?.throwIfAborted()
        gaps.push(`could not read Go imports in ${relative(root, file)}`)
      }
    }
  }
  return { root, units, files, workspace, owners, goImporters, reverse: dependencyEdges(units, workspace, gaps), gaps }
}
