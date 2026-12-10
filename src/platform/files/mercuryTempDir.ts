import { sep } from 'node:path'
import { flagEnv } from '../substrate/flagRegistry.js'
import { defaultMercuryTempBase, mercuryTempDirName } from '../host-os/files.js'
import { getFsImplementation, safeResolvePath } from './fsOperations.js'

let tempDirCache: string | null = null

export function getMercuryTempDir(): string {
  if (tempDirCache) return tempDirCache
  const base = flagEnv('MERCURY_TMPDIR') ?? defaultMercuryTempBase()
  let resolvedBase = base
  try {
    resolvedBase = safeResolvePath(getFsImplementation(), base).resolvedPath
  } catch {
    resolvedBase = base
  }
  const named = `${resolvedBase.endsWith(sep) ? resolvedBase.slice(0, -1) : resolvedBase}${sep}${mercuryTempDirName()}`
  tempDirCache = named.endsWith(sep) ? named : named + sep
  return tempDirCache
}
