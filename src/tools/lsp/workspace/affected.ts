import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import type { ToolUseContext } from '../../kit/tool.js'
import { inside, type ReadScope } from './files.js'
import { dependants, family, readGraph, type Graph } from './graph.js'
import { importReach } from './imports.js'
import type { Unit } from './manifests.js'

export type TestCommand = { cwd: string; argv: string[] }
type TestFile = { dir: string; path: string; framework?: string }
export type SuggestedTest = { path: string; basis: 'symbol' | 'changed' | 'imports' | 'package'; through: string[] }
export type Affected = { packages: string[]; tests: string[]; suggestions: SuggestedTest[]; selections: TestFile[]; commands: TestCommand[]; limitations: string[] }

export function testFile(path: string): boolean {
  return /(?:^|\/)(?:test_[^/]*\.py|[^/]+_test\.(?:py|go)|[^/]+\.(?:spec|test)\.[cm]?[jt]sx?)$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)tests\/.*\.rs$/.test(toPosixSeparators(path))
}

function pathArg(cwd: string, file: string): string {
  const local = toPosixSeparators(relative(cwd, file))
  return !local ? '.' : local.startsWith('../') ? local : `./${local}`
}

function beside(file: string): string {
  const name = basename(file, extname(file)).replace(/^(?:test_)/, '').replace(/(?:[.](?:spec|test)|_test)$/, '')
  return join(dirname(file), name === '__init__' || name === 'index' ? basename(dirname(file)) : name)
}

function testSelection(graph: Graph, file: string, owner: Unit | undefined, paired: boolean): TestFile | undefined {
  const runner = owner?.runner ? owner : owner && graph.workspace.get(owner)
  const cwd = owner?.kind === 'python' ? owner.dir : runner?.runner ? runner.dir : graph.root
  const path = toPosixSeparators(relative(cwd, file))
  if (!inside(cwd, file) || controlCharacterPathRefusal(file) || path !== path.trim() || path.startsWith('~')) return
  const dir = relative(graph.root, cwd)
  if (owner?.kind === 'python') return { dir, path, framework: 'pytest' }
  if (runner?.runner && runner.runner !== 'bun') return { dir, path, framework: runner.runner === 'node' ? 'node-test' : runner.runner }
  if (paired) return { dir, path }
}

export async function selectAffected(graph: Graph, changed: string[], uses: string[], scope: ReadScope, pairs?: ReadonlySet<string>): Promise<Affected> {
  const { root, owners } = graph
  const limitations = [...graph.gaps]
  const inputs = [...new Set([...changed, ...uses])].filter(file => inside(root, file))
  const affected = dependants(graph, inputs.flatMap(owners))
  const observed = new Set(inputs)
  const used = new Set(uses)
  const adjacent = new Set(inputs.map(beside))
  const candidates = graph.files.filter(file => testFile(file) || pairs?.has(file))
  const scripted = new Set(candidates.filter(file => family(file) === 'node' || family(file) === 'python'))
  const reach = await importReach(graph, scope, [...scripted], inputs, !pairs)
  const goDirs = new Set(inputs.filter(path => path.endsWith('.go')).map(file => dirname(file)))
  for (const dir of goDirs) for (const next of graph.goImporters.get(dir) ?? []) goDirs.add(next)
  const show = (file: string): string => toPosixSeparators(relative(root, file))
  const suggestions: SuggestedTest[] = []
  const selections: TestFile[] = []
  const commands = new Map<string, TestCommand>()
  const byUnit = new Map<Unit, string[]>()
  for (const file of candidates) {
    scope.signal?.throwIfAborted()
    const owner = owners(file)[0]
    const paired = !!pairs?.has(file) && adjacent.has(beside(file))
    const known = used.has(file) ? 'symbol' : observed.has(file) || paired ? 'changed' : undefined
    const byPackage = owner?.kind === 'go' ? goDirs.has(dirname(file)) || inputs.some(input => basename(input) === 'go.mod' && dirname(input) === owner.dir) : owner?.kind === 'cargo' && affected.has(owner)
    if (scripted.has(file) ? reach.unread.has(file) : (known || byPackage) && scope.allow && !scope.allow(file)) {
      if (!owner || affected.has(owner)) limitations.push(`an unreadable test in ${owner?.name ?? 'the workspace'} was omitted`)
      continue
    }
    const link = known || !scripted.has(file) ? undefined : await reach.link(file)
    const basis = known ?? (byPackage || link?.unit ? 'package' : link ? 'imports' : undefined)
    if (!basis) continue
    const hops = link?.files.slice(1) ?? []
    const through = link?.unit ? [...hops.map(show), link.unit] : hops.filter(hop => !changed.includes(hop)).map(show)
    suggestions.push({ path: show(file), basis, through })
    const target = pairs && testSelection(graph, file, owner, paired)
    if (target && (basis === 'changed' || basis === 'imports' && hops.length === 1)) selections.push(target)
    if (owner) byUnit.set(owner, [...(byUnit.get(owner) ?? []), file])
  }
  const add = (cwd: string, argv: string[]): void => {
    if (!inside(root, cwd) || [cwd, ...argv].some(word => /[\x00-\x1f]/.test(word))) {
      limitations.push('a test selection outside the project or containing control characters was omitted')
      return
    }
    const command = { cwd: relative(root, cwd) || '.', argv }
    commands.set(JSON.stringify(command), command)
  }
  const cargo = new Map<Unit, Set<string>>()
  const related = new Map<Unit, Set<string>>()
  for (const project of new Set([...affected, ...byUnit.keys()])) {
    const home = graph.workspace.get(project)
    const files = byUnit.get(project) ?? []
    const args = files.map(file => pathArg(project.dir, file))
    if (project.kind === 'cargo') {
      if (!/^[\w][\w-]*$/.test(project.name)) {
        limitations.push(`no Cargo selector for ${project.name}`)
        continue
      }
      const packages = cargo.get(home ?? project) ?? new Set<string>()
      packages.add(project.name)
      cargo.set(home ?? project, packages)
    } else if (project.kind === 'go' && args.length) {
      add(project.dir, ['go', 'test', ...new Set(files.map(file => pathArg(project.dir, dirname(file))))])
    } else if (project.kind === 'python' && args.length) {
      add(project.dir, ['python', '-m', 'pytest', ...args])
    } else if (project.kind === 'cmake' && project.testNames?.length) {
      if (!project.build) limitations.push(`configure ${project.name} before selecting CTest tests`)
      else {
        const names = project.testNames.map(name => name.replace(/[.+]/g, '\\$&'))
        add(project.build, ['ctest', '-R', `^(${names.join('|')})$`, '--output-on-failure'])
      }
    } else if (project.kind === 'node') {
      const runner = project.runner ? project : home
      if (runner?.runner === 'jest' || runner?.runner === 'vitest') {
        const sources = related.get(runner) ?? new Set<string>()
        for (const file of inputs) if (family(file) === 'node' && !testFile(file) && !file.endsWith('.json')) sources.add(pathArg(runner.dir, file))
        related.set(runner, sources)
        const direct = sources.size ? files.filter(file => changed.includes(file)) : files
        if (direct.length) {
          const selected = direct.map(file => pathArg(runner.dir, file))
          add(runner.dir, runner.runner === 'jest' ? ['./node_modules/.bin/jest', '--runTestsByPath', ...selected] : ['./node_modules/.bin/vitest', 'run', ...selected])
        }
      } else if (args.length) {
        if (runner?.runner === 'bun') add(project.dir, ['bun', 'test', ...args])
        else if (runner?.runner === 'node' || files.every(file => /\.[cm]?js$/.test(file))) add(project.dir, ['node', '--test', ...args])
        else limitations.push(`${project.name}: no declared runner for the test files`)
      }
    }
  }
  for (const [home, names] of cargo) add(home.dir, ['cargo', 'test', ...[...names].sort().flatMap(name => ['-p', name])])
  for (const [home, sources] of related) if (sources.size) {
    const runner = home.runner === 'jest' ? ['./node_modules/.bin/jest', '--findRelatedTests'] : ['./node_modules/.bin/vitest', 'related', '--run']
    add(home.dir, [...runner, ...sources])
  }
  const unread = [...reach.unread].filter(file => !scripted.has(file)).length
  if (unread) limitations.push(`${unread} source file(s) could not be read for imports`)
  limitations.push(...reach.gaps())
  for (const file of changed) if (!owners(file).length) limitations.push(`no package owner found for ${relative(root, file)}`)
  if (!commands.size) limitations.push('no native test selection was established')
  return { packages: [...new Set([...affected].map(item => item.name))].sort(), tests: suggestions.map(test => test.path).sort(), suggestions, selections, commands: [...commands.values()], limitations: [...new Set(limitations)] }
}

export async function affectedByFiles(root: string, changedFiles: readonly string[], scope: ReadScope = {}, paired: readonly string[] = []): Promise<Affected> {
  scope.signal?.throwIfAborted()
  const dir = resolve(root)
  const files = [...new Set(changedFiles.map(file => resolve(dir, file)))].filter(file => inside(dir, file) && (!scope.allow || scope.allow(file)))
  if (!files.length) return { packages: [], tests: [], suggestions: [], selections: [], commands: [], limitations: ['no readable changed files'] }
  const graph = await readGraph(dir, files, scope)
  const selected = await selectAffected(graph, files, [], scope, new Set(paired.map(file => resolve(dir, file))))
  scope.signal?.throwIfAborted()
  return selected
}

export async function foldTests(context: ToolUseContext, root: string, shared: readonly string[], paired: readonly string[]): Promise<TestFile[]> {
  const files = shared.filter(file => {
    const kind = family(file)
    return (kind === 'node' || kind === 'python') && !isAbsolute(file) && !controlCharacterPathRefusal(file)
  })
  if (!files.length) return []
  const { scopeFor } = await import('./scope.js')
  return (await affectedByFiles(root, files, scopeFor(context, []), paired)).selections
}
