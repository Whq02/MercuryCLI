import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { publishAtomicSync } from '../../platform/substrate/fileStore.js'
import { getMercuryHome } from '../../platform/environment/envUtils.js'
import { errorMessage, isENOENT } from '../../platform/errors/errors.js'
import { logError } from '../../platform/logs/errorLog.js'
import type { LocalStartNeed } from '../local-fit/index.js'
import type { LocalServerKind } from '../roads/local/localDiscovery.js'

interface RememberedServer { root: string; kind: LocalServerKind; cwd?: string; name?: string; typed?: true; startNeed?: LocalStartNeed }
const KINDS: readonly LocalServerKind[] = ['ollama', 'lmstudio', 'vllm', 'llamacpp', 'mercury', 'openai-compatible']
const registry = (): string => join(getMercuryHome(), 'local-setup', 'gguf-servers.json')
const loopbackRoot = (root: string): boolean => /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(root) && Number(new URL(root).port) > 0
const typedRoot = (root: string): boolean => {
  try {
    const url = new URL(root)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '' && root === url.origin
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}
function startNeedOf(value: unknown): LocalStartNeed | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { needBytes, onDiscreteCard } = value as Record<string, unknown>
  return typeof needBytes === 'number' && Number.isFinite(needBytes) && needBytes >= 0 && typeof onDiscreteCard === 'boolean' ? { needBytes, onDiscreteCard } : undefined
}
function entryOf(row: unknown): RememberedServer | undefined {
  if (typeof row === 'string') return loopbackRoot(row) ? { root: row, kind: 'llamacpp' } : undefined
  if (typeof row !== 'object' || row === null) return undefined
  const { root, kind, cwd, name, typed, startNeed } = row as Record<string, unknown>
  if (typeof root !== 'string' || typeof kind !== 'string' || !KINDS.includes(kind as LocalServerKind)) return undefined
  if (typed === true ? !typedRoot(root) : !loopbackRoot(root)) return undefined
  const need = startNeedOf(startNeed)
  return { root, kind: kind as LocalServerKind, ...(typeof cwd === 'string' && typeof name === 'string' ? { cwd, name } : {}), ...(typed === true ? { typed: true } : {}), ...(need !== undefined ? { startNeed: need } : {}) }
}
function readForWrite(): RememberedServer[] {
  let raw: string
  try {
    raw = readFileSync(registry(), 'utf8')
  } catch (error) {
    if (isENOENT(error)) return []
    throw error
  }
  try {
    const rows: unknown = JSON.parse(raw)
    if (!Array.isArray(rows)) {
      logError(new Error(`the remembered GGUF servers ${registry()} could not be read: it is not a JSON array`))
      return []
    }
    return rows.map(entryOf).filter((row): row is RememberedServer => row !== undefined)
  } catch (error) {
    logError(new Error(`the remembered GGUF servers ${registry()} could not be read: ${error instanceof SyntaxError ? 'it is not valid JSON' : errorMessage(error)}`))
    return []
  }
}
function write(rows: readonly RememberedServer[]): void {
  publishAtomicSync(registry(), JSON.stringify(rows.map(row => (row.kind === 'llamacpp' && row.cwd === undefined && row.typed === undefined ? row.root : row))) + '\n', { mode: 0o600 })
}
export function rememberedServers(): RememberedServer[] {
  try {
    return readForWrite()
  } catch (error) {
    logError(new Error(`the remembered GGUF servers ${registry()} could not be read: ${errorMessage(error)}`))
    return []
  }
}
export function ggufServerRoots(): string[] {
  return rememberedServers().filter(row => row.kind === 'llamacpp' && row.typed === undefined).map(row => row.root)
}
export function rememberedServerTargets(): { kind: LocalServerKind; root: string }[] {
  return rememberedServers().map(row => ({ kind: row.kind, root: row.root }))
}
export function ggufServiceOf(root: string): { cwd: string; name: string; startNeed?: LocalStartNeed } | undefined {
  const row = rememberedServers().find(entry => entry.root === root && entry.cwd !== undefined && entry.name !== undefined)
  return row === undefined ? undefined : { cwd: row.cwd!, name: row.name!, ...(row.startNeed !== undefined ? { startNeed: row.startNeed } : {}) }
}
export function rememberGgufServer(root: string, service?: { cwd: string; name: string; startNeed: LocalStartNeed }): void {
  const rows = readForWrite().filter(row => row.root !== root)
  write([...rows, { root, kind: 'llamacpp', ...(service ?? {}) }])
}
export function forgetGgufServer(root: string): void {
  write(readForWrite().filter(row => row.root !== root))
}
export function rememberServerAddress(root: string, kind: LocalServerKind): void {
  if (!typedRoot(root)) throw new Error('Type an address such as http://192.168.1.20:8080: http or https, a host and a port, nothing after it.')
  write([...readForWrite().filter(row => row.root !== root), { root, kind, typed: true }])
}
