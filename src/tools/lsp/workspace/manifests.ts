import { dirname, resolve } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import { readToml } from './toml.js'
import { goEntries } from './go.js'

export type Ecosystem = 'node' | 'cargo' | 'go' | 'python' | 'cmake'
export type Dependency = { name?: string; dir?: string; inherited?: string }
export type Unit = {
  dir: string
  name: string
  kind: Ecosystem
  deps: Dependency[]
  configs: string[]
  members?: string[]
  excluded?: string[]
  inherited?: Map<string, Dependency>
  runner?: 'jest' | 'vitest' | 'node' | 'bun'
  sources?: string[]
  testNames?: string[]
  build?: string
}

export function unit(kind: Ecosystem, dir: string, name = ''): Unit {
  return { kind, dir, name, deps: [], configs: [] }
}

export function pyName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-')
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function jsonManifest(text: string): Record<string, unknown> {
  const errors: ParseError[] = []
  const parsed: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid JSON manifest')
  return record(parsed)
}

export function nodeManifest(target: Unit, file: string, text: string): void {
  const data = jsonManifest(text)
  if (!file.endsWith('package.json')) {
    target.configs.push(file)
    if (Array.isArray(data.references)) for (const reference of data.references) {
      const path = record(reference).path
      if (typeof path === 'string') target.deps.push({ dir: resolve(target.dir, path.endsWith('.json') ? dirname(path) : path) })
    }
    return
  }
  if (typeof data.name === 'string') target.name = data.name
  const members = strings(Array.isArray(data.workspaces) ? data.workspaces : record(data.workspaces).packages)
  if (members.length) target.members = members
  const dependencies = { ...record(data.dependencies), ...record(data.devDependencies), ...record(data.peerDependencies), ...record(data.optionalDependencies) }
  for (const [name, version] of Object.entries(dependencies)) {
    const local = typeof version === 'string' && /^(?:file|link|workspace):\.{1,2}\//.test(version)
    const alias = typeof version === 'string' && /^(?:npm|workspace):((?:@[^/]+\/)?[^@]+)@/.exec(version)
    target.deps.push(local ? { dir: resolve(target.dir, version.slice(version.indexOf(':') + 1)) } : { name: alias ? alias[1] : name })
  }
  const script = record(data.scripts).test
  const test = typeof script === 'string' ? script : ''
  if (/\bvitest\b/.test(test) || 'vitest' in dependencies) target.runner = 'vitest'
  else if (/\bjest\b/.test(test) || 'jest' in dependencies) target.runner = 'jest'
  else if (/\bnode\s+--test\b/.test(test)) target.runner = 'node'
  else if (/\bbun test\b/.test(test)) target.runner = 'bun'
}

export async function tomlManifest(target: Unit, text: string): Promise<void> {
  const { pairs } = await readToml(text)
  const cargo = target.kind === 'cargo'
  const dependencies = new Map<string, Dependency>()
  for (const { key, values } of pairs) {
    const field = key.join('.')
    const first = values[0]
    if (field === (cargo ? 'package.name' : 'project.name') || (!cargo && field === 'tool.poetry.name')) target.name = first ?? ''
    const workspace = cargo ? 'workspace' : 'tool.uv.workspace'
    if (field === `${workspace}.members`) target.members = values
    if (field === `${workspace}.exclude`) target.excluded = values
    if (!cargo) {
      if (field === 'project.dependencies' || field.startsWith('project.optional-dependencies.') || field === 'tool.uv.dev-dependencies' || field.startsWith('dependency-groups.')) {
        for (const spec of values) {
          const name = /^\s*([\w.-]+)/.exec(spec)?.[1]
          if (name) target.deps.push({ name: pyName(name) })
        }
      }
      if (key[0] === 'tool' && ((key[1] === 'uv' && key[2] === 'sources') || (key[1] === 'poetry' && key[2] === 'dependencies')) && key[3]) {
        if (key[4] === 'path' && first) target.deps.push({ dir: resolve(target.dir, first) })
        else if (key[1] === 'poetry' || key[4] === 'workspace' && first === 'true') target.deps.push({ name: pyName(key[3]) })
      }
      continue
    }
    const start = key.findIndex(part => /^(?:dev-|build-)?dependencies$/.test(part))
    const name = key[start + 1]
    if (start < 0 || !name) continue
    const entries = key[0] === 'workspace' ? (target.inherited ??= new Map()) : dependencies
    const dep = entries.get(name) ?? { name }
    if (first && key[start + 2] === 'path') dep.dir = resolve(target.dir, first)
    if (first && key[start + 2] === 'package') dep.name = first
    if (first === 'true' && key[start + 2] === 'workspace') dep.inherited = name
    entries.set(name, dep)
  }
  target.deps.push(...dependencies.values())
}

export function goManifest(target: Unit, text: string, work: boolean): void {
  if (work) target.members = goEntries(text, 'use').flatMap(row => row.slice(0, 1))
  else {
    target.name = goEntries(text, 'module')[0]?.[0] ?? ''
    for (const [name] of goEntries(text, 'require')) if (name) target.deps.push({ name })
  }
  for (const row of goEntries(text, 'replace')) {
    const arrow = row.indexOf('=>')
    const local = row[arrow + 1]
    if (arrow > 0 && local && local.startsWith('.')) (target.inherited ??= new Map()).set(row[0]!, { dir: resolve(target.dir, local) })
  }
}
