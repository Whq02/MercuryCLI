import path from 'node:path'

export function openNativeFile(file: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> }
  process.dlopen(module, path.toNamespacedPath(file))
  return module.exports
}

export function nativeOpenScript(fileExpression: string = 'process.argv[1]'): string {
  return `((f) => { const m = { exports: {} }; process.dlopen(m, require("node:path").toNamespacedPath(f)); return m.exports })(${fileExpression})`
}
