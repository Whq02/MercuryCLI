import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { refuseProofWriteIntoAccountStore } from '../roads/proofHomeGuard.js'
import { logForDebugging } from '../../platform/logs/debugLog.js'
import { passedOver } from '../../platform/errors/passedOver.js'

interface RememberedFile {
  version: 1
  ports: number[]
  windows?: Record<string, number>
}

function storePath(): string {
  return join(getMercuryHome(), 'local-engine', 'remembered.json')
}

function readStoreStrict(): RememberedFile {
  let raw: string
  try {
    raw = readFileSync(storePath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { version: 1, ports: [] }
    throw error
  }
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new SyntaxError(`${storePath()} is not a JSON object`)
  const file = parsed as { ports?: unknown; windows?: unknown }
  const ports = Array.isArray(file.ports) ? file.ports.filter((port): port is number => Number.isInteger(port) && port > 0 && port < 65536) : []
  const windows = Object.fromEntries(Object.entries(typeof file.windows === 'object' && file.windows !== null && !Array.isArray(file.windows) ? file.windows : {}).filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && (entry[1] as number) > 0))
  return { version: 1, ports, ...(Object.keys(windows).length > 0 ? { windows } : {}) }
}

function readStore(): RememberedFile {
  try {
    return readStoreStrict()
  } catch (error) {
    passedOver(error)
    logForDebugging(`[local-engine] could not read ${storePath()}: ${error instanceof Error ? error.message : String(error)}`, { level: 'error' })
    return { version: 1, ports: [] }
  }
}

function writeStore(next: RememberedFile): void {
  refuseProofWriteIntoAccountStore(getMercuryHome(), "the record of Mercury's engine")
  publishAtomicSync(storePath(), JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
}

export function enginePorts(): readonly number[] {
  return readStore().ports
}

export function rememberEnginePort(port: number): void {
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new Error(`a port is 1 to 65535, not ${port}`)
  const store = readStoreStrict()
  if (store.ports.includes(port)) return
  writeStore({ ...store, ports: [...store.ports, port] })
}

export function forgetEnginePort(port: number): void {
  const store = readStoreStrict()
  if (!store.ports.includes(port)) return
  writeStore({ ...store, ports: store.ports.filter(row => row !== port) })
}

export function rememberEngineWindow(repo: string, window: number): void {
  if (repo.trim() === '' || !Number.isInteger(window) || window <= 0) return
  const store = readStoreStrict()
  const key = repo.toLowerCase()
  if (store.windows?.[key] === window) return
  writeStore({ ...store, windows: { ...store.windows, [key]: window } })
}

export function rememberedEngineWindow(repo: string): number | undefined {
  return readStore().windows?.[repo.toLowerCase()]
}

export function rememberedEngineRepos(): readonly string[] {
  return Object.keys(readStore().windows ?? {})
}
