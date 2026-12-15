import { normalizeGlobPattern } from '../../glob/globPattern.js'
import { pathModuleFor, toPosixSeparators } from '../../../platform/host-os/paths.js'

export function posixRelative(root: string, full: string): string {
  const rel = pathModuleFor(process.platform).relative(root, full)
  return toPosixSeparators(rel, process.platform)
}

export function normalizeFileGlobs(globs: readonly string[] | undefined): string[] | undefined {
  return globs?.map(g => normalizeGlobPattern(g).replace(/^\.\//, ''))
}
