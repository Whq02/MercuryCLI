import { readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'

const IN_TREE = /^(?:\.{1,2}|src)\//
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']

type Edge = { kind: 'import-statement' | 'require-call' | 'dynamic-import'; spec: string; to: string }

export type ImportsLeaving = Readonly<Record<string, Readonly<Record<string, string>>>>

export function importsLeavingTheDaemonFile(root: string, src: string, entry: string): ImportsLeaving {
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
  const edgesOf = (path: string): Edge[] => {
    const known = edges.get(path)
    if (known !== undefined) return known
    const rows: Edge[] = []
    if (/\.tsx?$/.test(path)) {
      for (const row of parsers[path.endsWith('x') ? 'tsx' : 'ts'].scanImports(readFileSync(path, 'utf8'))) {
        if (!IN_TREE.test(row.path) || (row.kind !== 'import-statement' && row.kind !== 'require-call' && row.kind !== 'dynamic-import')) continue
        const to = found(row.path.startsWith('src/') ? resolve(src, row.path.slice(4)) : resolve(dirname(path), row.path))
        if (to !== null) rows.push({ kind: row.kind, spec: row.path, to })
      }
    }
    edges.set(path, rows)
    return rows
  }
  const start = resolve(root, entry)
  const daemonFolder = resolve(src, 'daemon') + sep
  const bootFolder = dirname(start) + sep
  const isTheDaemons = (path: string): boolean => path.startsWith(daemonFolder) || path.startsWith(bootFolder)
  const loadedByTheDaemons = new Set<string>()
  const own = new Set<string>([start])
  const queue = [start]
  for (let at = 0; at < queue.length; at++) {
    const path = queue[at]!
    for (const edge of edgesOf(path)) {
      if (edge.kind === 'dynamic-import') {
        if (!isTheDaemons(path) && !loadedByTheDaemons.has(path) && !edge.to.startsWith(daemonFolder)) continue
        if (isTheDaemons(path) && !loadedByTheDaemons.has(edge.to)) {
          loadedByTheDaemons.add(edge.to)
          if (own.has(edge.to)) queue.push(edge.to)
        }
      }
      if (!own.has(edge.to)) {
        own.add(edge.to)
        queue.push(edge.to)
      }
    }
  }
  const leaving: Record<string, Record<string, string>> = {}
  for (const path of own) {
    for (const edge of edgesOf(path)) {
      if (edge.kind === 'dynamic-import' && !own.has(edge.to)) (leaving[name(path)] ??= {})[edge.spec] = edge.to
    }
  }
  return leaving
}
