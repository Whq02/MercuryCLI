import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod/v4'
import { relativeKey } from '../../../platform/host-os/paths.js'
import { inside, readWorkspaceText, type ReadScope } from './files.js'
import { unit, type Unit } from './manifests.js'

const index = z.object({ objects: z.array(z.object({ kind: z.string(), jsonFile: z.string() })) })
const model = z.object({ paths: z.object({ source: z.string(), build: z.string() }), configurations: z.array(z.object({ targets: z.array(z.object({ name: z.string(), id: z.string(), jsonFile: z.string() })) })) })
const targetDetails = z.object({ sources: z.array(z.object({ path: z.string() })).optional(), dependencies: z.array(z.object({ id: z.string() })).optional() })

async function codemodel(file: string, root: string, files: Set<string>, scope: ReadScope): Promise<Unit[]> {
  const read = async (name: string): Promise<unknown> => {
    const path = join(dirname(file), name)
    if (basename(name) !== name || !files.has(path)) throw new Error('missing CMake File API reply')
    return JSON.parse(await readWorkspaceText(path, scope))
  }
  const reply = index.parse(await read(basename(file))).objects.find(o => o.kind === 'codemodel')
  if (!reply) throw new Error('no CMake codemodel')
  const { paths, configurations } = model.parse(await read(reply.jsonFile))
  if (!inside(root, paths.source) || !inside(root, paths.build)) throw new Error('CMake reply belongs to another tree')
  const targets = new Map<string, Unit>()
  for (const config of configurations) {
    const names = new Map(config.targets.map(t => [t.id, t.name]))
    for (const target of config.targets) {
      const row = targetDetails.parse(await read(target.jsonFile))
      const current = targets.get(target.name) ?? unit('cmake', paths.source, target.name)
      current.build = paths.build
      current.sources ??= []
      for (const source of row.sources ?? []) current.sources.push(resolve(paths.source, source.path))
      for (const dep of row.dependencies ?? []) {
        const name = names.get(dep.id)
        if (name) current.deps.push({ name })
      }
      targets.set(target.name, current)
    }
  }
  return [...targets.values()]
}

export async function cmakeTargets(root: string, files: Set<string>, scope: ReadScope, gaps: string[]): Promise<Unit[]> {
  const targets: Unit[] = []
  const seen = new Set<string>()
  for (const file of [...files].reverse()) {
    if (!/^index-.*\.json$/.test(basename(file)) || !dirname(file).endsWith(join('.cmake', 'api', 'v1', 'reply')) || seen.has(dirname(file))) continue
    seen.add(dirname(file))
    try {
      targets.push(...await codemodel(file, root, files, scope))
    } catch (error) {
      gaps.push(`${relativeKey(root, file)}: ${error instanceof Error ? error.message : 'could not read CMake replies'}`)
    }
  }
  const links: string[][] = []
  const tests: string[][] = []
  const literal = new Map<string, Unit>()
  for (const file of files) {
    if (basename(file) !== 'CMakeLists.txt') continue
    try {
      const text = await readWorkspaceText(file, scope)
      const dir = dirname(file)
      const configured = targets.some(t => inside(t.dir, dir))
      for (const match of text.replace(/#[^\n]*/g, '').matchAll(/^\s*(add_library|add_executable|target_link_libraries|add_test)\s*\(([^()]*)\)/gim)) {
        const command = match[1]!.toLowerCase()
        const words = match[2]!.trim().split(/\s+/).map(s => s.replace(/^"|"$/g, ''))
        const name = words[0]
        if (!name || name.includes('$')) continue
        if (command === 'add_test') tests.push(words)
        else if (!configured && command === 'target_link_libraries') links.push(words)
        else if (!configured) {
          const target = unit('cmake', dir, name)
          target.sources = words.slice(1).filter(w => !w.includes('$') && w.includes('.')).map(w => resolve(dir, w))
          if (files.has(join(dir, 'build', 'CMakeCache.txt'))) target.build = join(dir, 'build')
          literal.set(name, target)
        }
      }
    } catch {
      gaps.push(`could not read ${relativeKey(root, file)}`)
    }
  }
  if (literal.size) gaps.push('only literal CMake targets and links were visible without a File API codemodel')
  for (const [name, ...deps] of links) for (const dep of deps) if (name && literal.has(dep)) literal.get(name)?.deps.push({ name: dep })
  targets.push(...literal.values())
  for (const words of tests) {
    const named = words[0]?.toUpperCase() === 'NAME'
    const test = words[named ? 1 : 0]
    const command = words[named ? 3 : 1]
    if (!test || !command || !/^[\w.:+-]+$/.test(test)) continue
    for (const target of targets) if (target.name === command) (target.testNames ??= []).push(test)
  }
  return targets
}
