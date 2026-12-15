
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { errorMessage, isENOENT } from '../errors/errors.js'
import { logError } from '../logs/errorLog.js'
import { getProjectTempDir } from '../../permissions/rules/filesystem.js'
import { passedOver } from '../errors/passedOver.js'

const SCRATCH_LEASE_REGISTRY_VERSION = 1

interface ScratchLease {
  leaseId: string
  owner: { kind: 'session' | 'agent' | 'task'; id: string }
  root: string
  createdAt: number
  lastUsedAt: number
  cleanupPolicy: 'on-complete' | 'preserve'
  recovery: string
}

interface RegistryFile {
  v: typeof SCRATCH_LEASE_REGISTRY_VERSION
  leases: ScratchLease[]
}

function registryPath(): string {
  return join(getProjectTempDir(), 'scratch-leases.json')
}

function loadRegistry(): ScratchLease[] {
  let raw: string
  try {
    raw = readFileSync(registryPath(), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return []
    const failure = new Error(`scratch lease registry ${registryPath()} could not be read: ${errorMessage(error)}`)
    logError(failure)
    throw failure
  }
  let parsed: RegistryFile
  try {
    parsed = JSON.parse(raw) as RegistryFile
  } catch (error) {
    const failure = new Error(`scratch lease registry ${registryPath()} could not be read: ${error instanceof SyntaxError ? 'it is not valid JSON' : errorMessage(error)}`)
    logError(failure)
    throw failure
  }
  if (parsed?.v !== SCRATCH_LEASE_REGISTRY_VERSION || !Array.isArray(parsed.leases)) {
    const failure = new Error(`scratch lease registry ${registryPath()} could not be read: invalid registry shape`)
    logError(failure)
    throw failure
  }
  return parsed.leases
}

interface ScratchLeftover extends ScratchLease {
  sizeBytes: number
}

function dirSizeBytes(root: string): number {
  const budget = 20_000
  let total = 0
  let visited = 0
  const stack = [root]
  while (stack.length > 0 && visited < budget) {
    const dir = stack.pop()!
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch (error) {
      passedOver(error)
      continue
    }
    for (const e of entries) {
      if (visited++ >= budget) break
      const p = join(dir, e)
      try {
        const st = statSync(p)
        if (st.isDirectory()) stack.push(p)
        else total += st.size
      } catch (error) {
        passedOver(error)
      }
    }
  }
  return total
}

export function listScratchLeftovers(): ScratchLeftover[] {
  return loadRegistry()
    .filter(l => existsSync(l.root))
    .map(l => ({ ...l, sizeBytes: dirSizeBytes(l.root) }))
}
