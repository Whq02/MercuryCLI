import { basename, dirname, extname, relative, resolve } from 'node:path'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import { dependants, family, readGraph, type Graph } from './graph.js'
import type { Unit } from './manifests.js'

export type TestCommand = { cwd: string; argv: string[] }
export type Affected = { packages: string[]; tests: string[]; commands: TestCommand[]; limitations: string[] }

export function testFile(path: string): boolean {
  return /(?:^|\/)(?:test_[^/]*\.py|[^/]+_test\.(?:py|go)|[^/]+\.(?:spec|test)\.[cm]?[jt]sx?)$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)tests\/.*\.rs$/.test(toPosixSeparators(path))
}

function pathArg(cwd: string, file: string): string {
  const local = toPosixSeparators(relative(cwd, file))
  return !local ? '.' : local.startsWith('../') ? local : `./${local}`
}

function stem(file: string): string {
  const name = basename(file, extname(file)).replace(/^(?:test_)/, '').replace(/(?:[.](?:spec|test)|_test)$/, '')
  return name === '__init__' || name === 'index' ? basename(dirname(file)) : name
}

function importsChanged(text: string, test: string, inputs: string[], graph: Graph): boolean {
  if (test.endsWith('.py')) {
    const imports = [...text.matchAll(/^\s*(?:from\s+([.\w]+)\s+import\s+([\w*]+)|import\s+([.\w]+))/gm)].map(match => match[3] ?? `${match[1]}.${match[2]}`)
    return inputs.some(file => {
      if (!file.endsWith('.py') && !file.endsWith('.pyi')) return false
      const owner = graph.owners(file)[0]
      const module = toPosixSeparators(relative(owner?.dir ?? graph.root, file)).replace(/^src\//, '').replace(/(?:\/__init__)?\.pyi?$/, '').replaceAll('/', '.')
      return imports.some(name => name === module || name.startsWith(`${module}.`))
    })
  }
  const specifiers = [...text.matchAll(/(?:\bfrom\s*|\b(?:require|import)\s*\(?\s*)['"]([^'"]+)['"]/g)].map(match => match[1]!)
  return inputs.some(file => {
    if (family(file) !== 'node') return false
    const owner = graph.owners(file)[0]
    const key = file.replace(/\.[cm]?[jt]sx?$/, '').replace(/[\\/]index$/, '')
    return specifiers.some(name => name.startsWith('.')
      ? resolve(dirname(test), name).replace(/\.[cm]?[jt]sx?$/, '').replace(/[\\/]index$/, '') === key
      : name === owner?.name || !!owner && name.startsWith(`${owner.name}/`))
  })
}

export async function selectAffected(graph: Graph, changed: string[], uses: string[], scope: ReadScope): Promise<Affected> {
  const { root, owners } = graph
  const limitations = [...graph.gaps]
  const inputs = [...new Set([...changed, ...uses])].filter(file => inside(root, file))
  const affected = dependants(graph, inputs.flatMap(owners))
  const tests = new Set<string>()
  const commands = new Map<string, TestCommand>()
  const goDirs = new Set(inputs.filter(path => path.endsWith('.go')).map(file => dirname(file)))
  for (const dir of goDirs) for (const next of graph.goImporters.get(dir) ?? []) goDirs.add(next)
  const byUnit = new Map<Unit, Set<string>>()
  const names = new Set(inputs.map(stem))
  const observed = new Set(inputs)
  for (const file of graph.files) {
    if (!testFile(file)) continue
    const owner = owners(file)[0]
    if (!owner || !affected.has(owner)) continue
    if (scope.allow && !scope.allow(file)) {
      limitations.push(`an unreadable test in ${owner.name} was omitted`)
      continue
    }
    let selected = observed.has(file)
    if (owner.kind === 'go') selected ||= goDirs.has(dirname(file)) || inputs.some(f => basename(f) === 'go.mod' && dirname(f) === owner.dir)
    else if (owner.kind === 'cargo') selected = true
    else if (!selected) {
      try {
        selected = names.has(stem(file)) || importsChanged(await readWorkspaceText(file, scope), file, inputs, graph)
      } catch {
        scope.signal?.throwIfAborted()
        limitations.push(`could not inspect ${relative(root, file)}`)
      }
    }
    if (!selected) continue
    tests.add(relative(root, file))
    const list = byUnit.get(owner) ?? new Set<string>()
    list.add(file)
    byUnit.set(owner, list)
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
  for (const project of affected) {
    const home = graph.workspace.get(project)
    const files = [...(byUnit.get(project) ?? [])]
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
  for (const file of changed) if (!owners(file).length) limitations.push(`no package owner found for ${relative(root, file)}`)
  if (!commands.size) limitations.push('no native test selection was established')
  return { packages: [...new Set([...affected].map(item => item.name))].sort(), tests: [...tests].sort(), commands: [...commands.values()], limitations: [...new Set(limitations)] }
}

export async function affectedByFiles(root: string, changedFiles: readonly string[]): Promise<Affected> {
  const dir = resolve(root)
  const files = [...new Set(changedFiles.map(file => resolve(dir, file)))]
  const graph = await readGraph(dir, files, {})
  return selectAffected(graph, files, [], {})
}
