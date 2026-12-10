import { readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

const IN_TREE = /^(?:\.{1,2}|src)\//
const REACT = /^react(?:-reconciler)?(?:\/|$)/
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']

type Edge = { kind: 'import-statement' | 'require-call' | 'dynamic-import'; spec: string; to: string }

export type RoleFile = { readonly entry: string; readonly folders: readonly string[]; readonly loads: readonly string[]; readonly draws?: true }

export type ImportsLeaving = Readonly<Record<string, Readonly<Record<string, { readonly side: string; readonly id: string }>>>>

export type RoleSides = ReadonlyMap<string, ReadonlyArray<readonly [id: string, target: string]>>

export type RoleSources = ReadonlyMap<string, ReadonlySet<string>>

export function importsLeavingRoleFiles(root: string, src: string, roles: Readonly<Record<string, RoleFile>>): { leaving: ImportsLeaving; sides: RoleSides; sources: RoleSources } {
  const parsers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }
  const name = (path: string): string => relative(root, path).split(sep).join('/')
  const isFile = (path: string): boolean => {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  }
  const found = (base: string): string | null => {
    const stripped = base.replace(/\.(js|jsx|mjs|cjs)$/, '')
    for (const candidate of [base, ...EXTENSIONS.map(ext => stripped + ext), ...EXTENSIONS.map(ext => stripped + '/index' + ext)]) {
      if (isFile(candidate)) return candidate
    }
    return null
  }
  const edges = new Map<string, Edge[]>()
  const importsReact = new Set<string>()
  const edgesOf = (path: string): Edge[] => {
    const known = edges.get(path)
    if (known !== undefined) return known
    const rows: Edge[] = []
    if (/\.tsx?$/.test(path)) {
      for (const row of parsers[path.endsWith('x') ? 'tsx' : 'ts'].scanImports(readFileSync(path, 'utf8'))) {
        if (REACT.test(row.path)) importsReact.add(path)
        if (!IN_TREE.test(row.path) || (row.kind !== 'import-statement' && row.kind !== 'require-call' && row.kind !== 'dynamic-import')) continue
        const to = found(row.path.startsWith('src/') ? resolve(src, row.path.slice(4)) : resolve(dirname(path), row.path))
        if (to !== null) rows.push({ kind: row.kind, spec: row.path, to })
      }
    }
    edges.set(path, rows)
    return rows
  }
  const brings = new Map<string, boolean>()
  const bringsReact = (target: string): boolean => {
    const known = brings.get(target)
    if (known !== undefined) return known
    const seen = new Set<string>([target])
    const queue = [target]
    for (let at = 0; at < queue.length; at++) {
      const path = queue[at]!
      const rows = edgesOf(path)
      if (importsReact.has(path) || brings.get(path) === true) {
        brings.set(target, true)
        return true
      }
      for (const edge of rows) {
        if (edge.kind === 'dynamic-import' || seen.has(edge.to)) continue
        seen.add(edge.to)
        queue.push(edge.to)
      }
    }
    for (const path of seen) brings.set(path, false)
    return false
  }
  const fileOf = (role: RoleFile): Set<string> => {
    const start = resolve(root, role.entry)
    const under = (folders: readonly string[]): ((path: string) => boolean) => {
      const roots = folders.map(folder => resolve(root, folder) + sep)
      return path => roots.some(folder => path.startsWith(folder))
    }
    const isTheRoles = under(role.folders)
    const loadsInFile = under(role.loads)
    const loadedByTheRoles = new Set<string>()
    const own = new Set<string>([start])
    const queue = [start]
    for (let at = 0; at < queue.length; at++) {
      const path = queue[at]!
      for (const edge of edgesOf(path)) {
        if (edge.kind === 'dynamic-import') {
          if (!loadsInFile(path) && !loadedByTheRoles.has(path) && !isTheRoles(edge.to)) continue
          if (role.draws !== true && bringsReact(edge.to)) continue
          if (loadsInFile(path) && !loadedByTheRoles.has(edge.to)) {
            loadedByTheRoles.add(edge.to)
            if (own.has(edge.to)) queue.push(edge.to)
          }
        }
        if (!own.has(edge.to)) {
          own.add(edge.to)
          queue.push(edge.to)
        }
      }
    }
    return own
  }
  const files = Object.entries(roles).map(([role, file]) => [role, fileOf(file)] as const)
  const sideOf = new Map<string, string>()
  for (const [, own] of files) {
    for (const path of own) {
      for (const edge of edgesOf(path)) {
        if (edge.kind !== 'dynamic-import' || own.has(edge.to) || sideOf.has(edge.to)) continue
        const holders = files.filter(([, held]) => held.has(edge.to)).map(([role]) => role).join('-') || 'beyond'
        sideOf.set(edge.to, bringsReact(edge.to) ? `${holders}-drawn` : holders)
      }
    }
  }
  const idOf = new Map([...sideOf.keys()].sort().map((target, at) => [target, `m${at}`] as const))
  const sides = new Map<string, Array<readonly [string, string]>>()
  for (const [target, id] of idOf) {
    const side = sideOf.get(target)!
    sides.set(side, [...(sides.get(side) ?? []), [id, target]])
  }
  const leaving: Record<string, Record<string, { side: string; id: string }>> = {}
  for (const [, own] of files) {
    for (const path of own) {
      for (const edge of edgesOf(path)) {
        if (edge.kind === 'dynamic-import' && !own.has(edge.to)) (leaving[name(path)] ??= {})[edge.spec] = { side: sideOf.get(edge.to)!, id: idOf.get(edge.to)! }
      }
    }
  }
  return { leaving, sides, sources: new Map(files.map(([role, own]) => [role, new Set([...own].map(name))])) }
}
