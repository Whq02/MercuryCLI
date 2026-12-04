import { createRequire } from 'node:module'
import path from 'node:path'

const NATIVE_LIBRARY_SUFFIX = '.node'

function openStandIn(file: string): Record<string, unknown> {
  const load = createRequire(file)
  const standIn: string = file
  return load(standIn) as Record<string, unknown>
}

export function openNativeFile(file: string): Record<string, unknown> {
  if (path.extname(file) !== NATIVE_LIBRARY_SUFFIX) return openStandIn(file)
  const module = { exports: {} as Record<string, unknown> }
  process.dlopen(module, path.toNamespacedPath(file))
  return module.exports
}

export function nativeOpenScript(fileExpression: string = 'process.argv[1]'): string {
  return `((f) => { if (!f.endsWith(${JSON.stringify(NATIVE_LIBRARY_SUFFIX)})) return require(f); const m = { exports: {} }; process.dlopen(m, require("node:path").toNamespacedPath(f)); return m.exports })(${fileExpression})`
}
