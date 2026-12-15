import { foldPathCase } from '../../platform/host-os/paths.js'

const fold = (s: string): string => foldPathCase(s.replace(/\\/g, '/'), process.platform)

export function isPathInside(filePath: string, dir: string): boolean {
  const f = fold(filePath)
  const d = fold(dir)
  return f === d || f.startsWith(`${d}/`)
}
