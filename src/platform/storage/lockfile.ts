import type { LockOptions } from 'proper-lockfile'

type Lockfile = typeof import('proper-lockfile')
let cached: Lockfile | null = null

function getLockfile(): Lockfile {
  if (cached) return cached
  const loaded: Lockfile = require('proper-lockfile')
  cached = loaded
  return loaded
}

export function lock(file: string, options?: LockOptions): Promise<() => Promise<void>> {
  return getLockfile().lock(file, options)
}

export function lockSync(file: string, options?: LockOptions): () => void {
  return getLockfile().lockSync(file, options)
}
