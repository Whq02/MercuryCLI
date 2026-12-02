import { posix } from 'node:path'
import { MERCURY_PROJECT_DIR } from '../../platform/settings/projectConfig.js'

export const LEASE_FILENAME = 'project-leases.sqlite'
export const LEASE_STORAGE_NAMES = [LEASE_FILENAME, `${LEASE_FILENAME}-journal`, `${LEASE_FILENAME}-wal`, `${LEASE_FILENAME}-shm`]
export const LEASE_SIDECAR_NAMES = LEASE_STORAGE_NAMES.slice(1)
export const WHOLE_TREE = ''

const GIT_STORAGE = '.git'

export function isDirectoryLease(lease: string): boolean {
  return lease === WHOLE_TREE || lease.endsWith(posix.sep)
}

function segmentsOf(lease: string): string[] {
  return (lease.endsWith(posix.sep) ? lease.slice(0, -1) : lease).split(posix.sep)
}

export function coveringDirectories(lease: string): string[] {
  const parts = segmentsOf(lease)
  const dirs: string[] = []
  for (let i = 1; i < parts.length; i++) dirs.push(`${parts.slice(0, i).join(posix.sep)}${posix.sep}`)
  return dirs
}

export function directoryUpperBound(directory: string): string {
  return `${directory.slice(0, -1)}0`
}

export function commonDirectory(first: string, last: string): string {
  let i = 0
  while (i < first.length && i < last.length && first[i] === last[i]) i++
  const shared = first.slice(0, i)
  const cut = isDirectoryLease(first) && first === last ? shared.length : shared.lastIndexOf(posix.sep) + 1
  return shared.slice(0, cut)
}

export function isGitStorage(lease: string): boolean {
  return lease !== WHOLE_TREE && segmentsOf(lease).includes(GIT_STORAGE)
}

export function isLeaseStorage(lease: string): boolean {
  return LEASE_STORAGE_NAMES.some(name => lease === `${MERCURY_PROJECT_DIR}${posix.sep}${name}`)
}

export function isLeaseStorageHome(lease: string): boolean {
  return lease === `${MERCURY_PROJECT_DIR}${posix.sep}`
}

function leaseCovers(lease: string, target: string): boolean {
  if (lease === target) return true
  if (!isDirectoryLease(lease)) return false
  return lease === WHOLE_TREE || target.startsWith(lease)
}

export function uncoveredBy(leases: readonly string[], targets: readonly string[]): string[] {
  return targets.filter(target => !leases.some(lease => leaseCovers(lease, target)))
}
