import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export type BundledPayload = string | { base64: string; executable: boolean }
type Executable = (file: string, key: string) => boolean

function fileTree(dir: string, prefix: string, executable: Executable, skip: (name: string) => boolean): Record<string, BundledPayload> {
  const out: Record<string, BundledPayload> = {}
  const walk = (path: string): void => {
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (skip(item.name)) continue
      const full = join(path, item.name)
      if (item.isSymbolicLink()) throw new Error(`Bundled sources must not contain links: ${full}`)
      if (item.isDirectory()) walk(full)
      else {
        const bytes = readFileSync(full)
        const key = prefix + relative(dir, full).replaceAll('\\', '/')
        out[key] = bytes.includes(0) ? { base64: bytes.toString('base64'), executable: executable(full, key) } : bytes.toString('utf8')
      }
    }
  }
  walk(dir)
  return out
}

export function payloadFromSource(bundledDir: string, name: string, bootstrap: object | undefined, executable: Executable): Record<string, BundledPayload> {
  const files = fileTree(join(bundledDir, name), '', executable, item => name === 'paraphrase' && (item === 'runtime' || item === 'tools.ts'))
  if (bootstrap === undefined) return files
  return { ...files, ...fileTree(join(bundledDir, 'shared'), 'shared/', executable, () => false), 'server/bootstrap.json': JSON.stringify(bootstrap, null, 2) + '\n' }
}
