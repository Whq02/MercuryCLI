import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { controlCharacterPathRefusal } from '../../../platform/files/path.js'
import { toPosixSeparators } from '../../../platform/host-os/paths.js'
import type { ToolUseContext } from '../../kit/tool.js'
import { collection, type TestRun } from './collection.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import { dependants, family, readGraph, type Graph } from './graph.js'
import { importReach } from './imports.js'
import type { Unit } from './manifests.js'
import { cargoTestTargets, goTags } from './targets.js'
import { DECLARED_CHECKS, TEST_MAP, declaredTests, type DeclaredTests } from './testMap.js'

export type TestCommand = { cwd: string; argv: string[] }
type TestFile = { dir: string; path: string; framework?: string }
export type SuggestedTest = { path: string; basis: 'symbol' | 'changed' | 'imports' | 'declared' | 'package'; through: string[] }
export type Affected = { packages: string[]; tests: string[]; suggestions: SuggestedTest[]; selections: TestFile[]; commands: TestCommand[]; limitations: string[] }

function pathArg(cwd: string, file: string): string {
  const local = toPosixSeparators(relative(cwd, file))
  return !local ? '.' : local.startsWith('../') ? local : `./${local}`
}

function beside(file: string): string {
  const name = basename(file, extname(file)).replace(/^(?:test_)/, '').replace(/(?:[.](?:spec|test)|_test)$/, '')
  return join(dirname(file), name === '__init__' || name === 'index' ? basename(dirname(file)) : name)
}

function testSelection(root: string, file: string, run: TestRun | undefined, paired: boolean): TestFile | undefined {
  const cwd = run?.cwd ?? root
  const path = toPosixSeparators(relative(cwd, file))
  if (!inside(cwd, file) || controlCharacterPathRefusal(file) || path !== path.trim() || path.startsWith('~')) return
  const dir = relative(root, cwd)
  if (run && run.framework !== 'bun') return { dir, path, framework: run.framework }
  if (paired) return { dir, path }
}

function runArgv(run: TestRun, related: boolean, paths: readonly string[]): string[] {
  if (run.framework === 'jest') return ['./node_modules/.bin/jest', ...run.flags, related ? '--findRelatedTests' : '--runTestsByPath', ...paths]
  if (run.framework === 'vitest') return ['./node_modules/.bin/vitest', ...(related ? ['related', '--run'] : ['run']), ...run.flags, ...paths]
  if (run.framework === 'node-test') return ['node', ...run.flags, '--test', ...paths]
  return run.framework === 'bun' ? ['bun', 'test', ...paths] : ['python', '-m', 'pytest', ...paths]
}

export async function selectAffected(graph: Graph, changed: string[], uses: string[], scope: ReadScope, pairs?: ReadonlySet<string>, map?: DeclaredTests): Promise<Affected> {
  const { root, owners } = graph
  const limitations = [...graph.gaps]
  const inputs = [...new Set([...changed, ...uses])].filter(file => inside(root, file))
  const affected = dependants(graph, inputs.flatMap(owners))
  const altered = new Set(changed)
  const used = new Set(uses)
  const adjacent = new Set(inputs.map(beside))
  const known = new Set(graph.files)
  const collected = await collection(graph, scope)
  const declared = new Map<string, TestRun[]>()
  for (const file of graph.files) {
    scope.signal?.throwIfAborted()
    const owner = owners(file)[0]
    const runs = !owner || affected.has(owner) || map?.files.has(file) ? await collected.runs(file) ?? (pairs?.has(file) ? [] : undefined) : undefined
    if (runs) declared.set(file, runs)
  }
  const scripted = new Set([...declared.keys()].filter(file => family(file) === 'node' || family(file) === 'python'))
  const conftests = (file: string): string[] => {
    if (!file.endsWith('.py') || !declared.has(file)) return []
    const top = owners(file)[0]?.dir ?? root
    const found: string[] = []
    for (let dir = dirname(file); inside(top, dir); dir = dirname(dir)) {
      if (known.has(join(dir, 'conftest.py'))) found.push(join(dir, 'conftest.py'))
      if (dir === top) break
    }
    return found
  }
  const reach = await importReach(graph, scope, [...scripted], inputs, pairs ? () => [] : conftests)
  const narrowed = new Map<Unit, Array<{ name: string; root: string }>>()
  for (const unit of new Set(changed.flatMap(owners))) {
    const targets = unit.kind === 'cargo' ? await cargoTestTargets(graph, unit, changed, scope) : undefined
    if (targets) narrowed.set(unit, targets)
  }
  const crates = dependants(graph, inputs.flatMap(owners).filter(unit => unit.kind === 'cargo' && !narrowed.has(unit)))
  for (const unit of crates) narrowed.delete(unit)
  const mappedCargo = new Set<string>()
  const cargoEntries = new Map<Unit, string[]>()
  for (const file of map?.files.keys() ?? []) {
    const [owner] = owners(file)
    if (owner?.kind !== 'cargo' || !declared.has(file)) continue
    const top = join(owner.dir, 'tests')
    if (dirname(file) !== top && !(basename(file) === 'main.rs' && dirname(dirname(file)) === top)) continue
    cargoEntries.set(owner, [...cargoEntries.get(owner) ?? [], file])
  }
  for (const [owner, files] of cargoEntries) {
    const targets = await cargoTestTargets(graph, owner, files, scope)
    if (!targets) continue
    for (const target of targets) mappedCargo.add(target.root)
    if (!crates.has(owner)) {
      const distinct = new Map([...narrowed.get(owner) ?? [], ...targets].map(target => [target.root, target]))
      narrowed.set(owner, [...distinct.values()])
    }
  }
  const goDirs = new Set(inputs.filter(path => path.endsWith('.go')).map(file => dirname(file)))
  for (const dir of goDirs) for (const next of graph.goImporters.get(dir) ?? []) goDirs.add(next)
  const show = (file: string): string => toPosixSeparators(relative(root, file))
  const suggestions: SuggestedTest[] = []
  const selections: TestFile[] = []
  const commands = new Map<string, TestCommand>()
  const byUnit = new Map<Unit, string[]>()
  const tagged = new Map<string, string[]>()
  const constrained: string[] = []
  const chosen = new Set<string>()
  const explicit = new Set<string>()
  for (const [file, runs] of declared) {
    scope.signal?.throwIfAborted()
    const owner = owners(file)[0]
    const paired = !!pairs?.has(file) && adjacent.has(beside(file))
    const stated = altered.has(file) || paired ? 'changed' : used.has(file) ? 'symbol' : undefined
    const unreadable = (): number => limitations.push(`an unreadable test in ${owner?.name ?? 'the workspace'} was omitted`)
    let basis: SuggestedTest['basis'] | undefined = stated
    let hops: string[] = []
    let through: string[] = []
    if (scripted.has(file)) {
      if (reach.unread.has(file)) {
        unreadable()
        continue
      }
      const link = stated ? undefined : await reach.link(file)
      basis ??= link?.unit ? 'package' : link ? 'imports' : undefined
      hops = link?.files.slice(1) ?? []
      through = link?.unit ? [...hops.map(show), link.unit] : hops.filter(hop => !altered.has(hop)).map(show)
    } else if (owner?.kind === 'go') {
      if (!stated && !map?.files.has(file) && !goDirs.has(dirname(file)) && !inputs.some(input => basename(input) === 'go.mod' && dirname(input) === owner.dir)) continue
      const tags = await readWorkspaceText(file, scope).then(text => goTags(file, text), () => null)
      scope.signal?.throwIfAborted()
      if (!tags) {
        if (tags === null) unreadable()
        else constrained.push(show(file))
        continue
      }
      tagged.set(file, tags)
      basis ??= 'package'
    } else {
      const targets = owner?.kind === 'cargo' ? narrowed.get(owner) : undefined
      const tests = owner ? join(owner.dir, 'tests') : ''
      const entry = dirname(file) === tests || basename(file) === 'main.rs' && dirname(dirname(file)) === tests
      if (!stated && !(targets ? targets.some(found => found.root === file) : entry && owner?.kind === 'cargo' && crates.has(owner))) continue
      if (scope.allow && !scope.allow(file)) {
        unreadable()
        continue
      }
      basis ??= mappedCargo.has(file) ? 'declared' : targets ? 'imports' : 'package'
    }
    const areas = map?.files.get(file)
    if (areas && (runs.length || owner?.kind === 'go' || mappedCargo.has(file))) {
      chosen.add(file)
      if (!basis || basis === 'package' || basis === 'declared') {
        basis = 'declared'
        through = [...areas]
        explicit.add(file)
      }
    }
    if (!basis) continue
    suggestions.push({ path: show(file), basis, through })
    const target = pairs && testSelection(root, file, runs.find(run => run.main), paired)
    if (target && (basis === 'changed' || basis === 'imports' && hops.length > 0)) selections.push(basis === 'imports' && hops.length > 1 ? Object.assign(target, { between: hops.length - 1 }) : target)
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
  if (map) {
    const taken = new Set(selections.map(test => resolve(root, test.dir, test.path)))
    const more: TestFile[] = []
    if (pairs) for (const file of map.files.keys()) {
      if (!chosen.has(file) || taken.has(file)) continue
      const target = testSelection(root, file, declared.get(file)?.find(run => run.main), false)
      if (target) more.push(target)
    }
    selections.push(...more.slice(0, DECLARED_CHECKS))
    limitations.push(...map.limits(chosen))
    if (more.length > DECLARED_CHECKS) limitations.push(`${TEST_MAP}: ${more.length - DECLARED_CHECKS} more declared test(s) were left out of the combined check; the first ${DECLARED_CHECKS} in its order were taken`)
  }
  const cargo = new Map<Unit, Set<string>>()
  const listed = new Map<string, { run: TestRun; files: string[] }>()
  const related = new Map<string, { run: TestRun; sources: Set<string> }>()
  const keyed = <Row>(rows: Map<string, Row & { run: TestRun }>, run: TestRun, make: () => Row): Row => {
    const key = JSON.stringify([run.framework, run.cwd, run.flags])
    const row = rows.get(key) ?? { ...make(), run }
    rows.set(key, row)
    return row
  }
  for (const project of affected) {
    const run = project.kind === 'node' ? await collected.main(project) : undefined
    if (run?.framework !== 'jest' && run?.framework !== 'vitest') continue
    const { sources } = keyed(related, run, () => ({ sources: new Set<string>() }))
    for (const file of inputs) if (family(file) === 'node' && !declared.has(file) && !file.endsWith('.json')) sources.add(pathArg(run.cwd, file))
  }
  for (const project of new Set([...affected, ...byUnit.keys()])) {
    const home = graph.workspace.get(project)
    const files = byUnit.get(project) ?? []
    if (project.kind === 'cargo') {
      if (!/^[\w][\w-]*$/.test(project.name)) {
        limitations.push(`no Cargo selector for ${project.name}`)
        continue
      }
      const targets = narrowed.get(project)
      if (targets) add((home ?? project).dir, ['cargo', 'test', '-p', project.name, ...targets.map(target => target.name).sort().flatMap(name => ['--test', name])])
      else if (crates.has(project)) cargo.set(home ?? project, (cargo.get(home ?? project) ?? new Set<string>()).add(project.name))
    } else if (project.kind === 'go') {
      for (const tags of new Set(files.map(file => tagged.get(file)!.join(',')))) {
        const dirs = new Set(files.filter(file => tagged.get(file)!.join(',') === tags).map(file => pathArg(project.dir, dirname(file))))
        add(project.dir, ['go', 'test', ...(tags ? ['-tags', tags] : []), ...dirs])
      }
    } else if (project.kind === 'cmake' && project.testNames?.length) {
      if (!project.build) limitations.push(`configure ${project.name} before selecting CTest tests`)
      else {
        const names = project.testNames.map(name => name.replace(/[.+]/g, '\\$&'))
        add(project.build, ['ctest', '-R', `^(${names.join('|')})$`, '--output-on-failure'])
      }
    } else if (project.kind === 'node' || project.kind === 'python') {
      const loose: string[] = []
      for (const file of files) {
        const runs = declared.get(file)!
        const run = runs.find(candidate => candidate.main) ?? runs[0]
        if (!run) loose.push(file)
        else if (!run.main || !related.get(JSON.stringify([run.framework, run.cwd, run.flags]))?.sources.size || altered.has(file) || explicit.has(file)) keyed(listed, run, () => ({ files: [] as string[] })).files.push(file)
      }
      if (loose.every(file => /\.[cm]?js$/.test(file))) {
        if (loose.length) add(project.dir, ['node', '--test', ...loose.map(file => pathArg(project.dir, file))])
      } else limitations.push(`${project.name}: no declared runner for the test files`)
    }
  }
  for (const { run, files } of listed.values()) add(run.cwd, runArgv(run, false, files.map(file => pathArg(run.cwd, file))))
  for (const [home, names] of cargo) add(home.dir, ['cargo', 'test', ...[...names].sort().flatMap(name => ['-p', name])])
  for (const { run, sources } of related.values()) if (sources.size) add(run.cwd, runArgv(run, true, [...sources]))
  if (constrained.length) limitations.push(`${constrained.length} Go test file(s) are left out by a build constraint and do not run here: ${constrained.slice(0, 3).join(', ')}${constrained.length > 3 ? ', …' : ''}`)
  const unread = [...reach.unread].filter(file => !scripted.has(file)).length
  if (unread) limitations.push(`${unread} source file(s) could not be read for imports`)
  limitations.push(...reach.gaps(), ...await collected.gaps(affected))
  for (const file of changed) if (!owners(file).length) limitations.push(`no package owner found for ${relative(root, file)}`)
  if (!commands.size) limitations.push('no native test selection was established')
  return { packages: [...new Set([...affected].map(item => item.name))].sort(), tests: suggestions.map(test => test.path).sort(), suggestions, selections, commands: [...commands.values()], limitations: [...new Set(limitations)] }
}

export async function affectedByFiles(root: string, changedFiles: readonly string[], scope: ReadScope = {}, paired: readonly string[] = [], map?: DeclaredTests): Promise<Affected> {
  scope.signal?.throwIfAborted()
  const dir = resolve(root)
  const files = [...new Set(changedFiles.map(file => resolve(dir, file)))].filter(file => inside(dir, file) && (!scope.allow || scope.allow(file)))
  if (!files.length) return { packages: [], tests: [], suggestions: [], selections: [], commands: [], limitations: ['no readable changed files'] }
  const graph = await readGraph(dir, [...files, ...map?.files.keys() ?? []], scope)
  const selected = await selectAffected(graph, files, [], scope, new Set(paired.map(file => resolve(dir, file))), map)
  scope.signal?.throwIfAborted()
  return selected
}

export async function foldSelections(root: string, shared: readonly string[], paired: readonly string[], scope: ReadScope, honoured?: (root: string) => boolean | Promise<boolean>): Promise<TestFile[]> {
  const named = shared.filter(file => !isAbsolute(file) && !controlCharacterPathRefusal(file))
  if (!named.length) return []
  const dir = resolve(root)
  const map = await declaredTests(dir, named.map(file => resolve(dir, file)), scope, honoured)
  const files = named.filter(file => {
    const kind = family(file)
    return kind === 'node' || kind === 'python' || map.sources.has(resolve(dir, file))
  })
  if (!files.length) return []
  return (await affectedByFiles(root, files, scope, paired, map)).selections
}

export async function foldTests(context: ToolUseContext, root: string, shared: readonly string[], paired: readonly string[]): Promise<TestFile[]> {
  const { scopeFor } = await import('./scope.js')
  return foldSelections(root, shared, paired, scopeFor(context, []))
}
