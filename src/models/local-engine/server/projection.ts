import { registerSyncExit } from '../../../platform/processes/syncExit.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { isENOENT } from '../../../platform/errors/errors.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'
import { publishAtomicSync } from '../../../platform/substrate/fileStore.js'

const MIB = 1024 ** 2
const LLAMA_PROJECTION_ARGS: readonly string[] = ['-lv', '4']
const LLAMA_PROJECTION_WAIT_MS = 20_000
const FIT_TARGET_BYTES = 1024 * MIB
const CARD_KEPT_SHARE = 10
const PROJECTIONS_KEPT = 512
const PROJECTION_FIELDS: readonly (keyof LlamaProjection)[] = ['totalBytes', 'freeBytes', 'projectedBytes', 'targetBytes']
const BREAKDOWN_HEAD = /memory breakdown \[MiB\]/
const DEVICE_ROW = /\|\s+- (\S+) \((.*)\)\s*\|\s*(\d+) =\s*(\d+) \+ \(/
const PROJECTED = /projected to use (\d+) MiB of device memory vs\. (\d+) MiB of free device memory/
const MEETS_TARGET = /will leave \d+ >= (\d+) MiB of free device memory/
const MISSES_TARGET = /cannot meet free memory target of (\d+) MiB/
const PAST_THE_FIT = /fitting params to free memory took|load_tensors:/
const FIT_SUCCEEDED = /successfully fit params to free device memory/
const FITTED_ROW = /- \S+ \(.*?\): +\d+ layers(?: \( *\d+ overflowing\))?, +(\d+) MiB used, +-?\d+ MiB free/g
const PROJECTION_READING = 'to the fit result'
const SHARED_MEMORY = /^MTL/
const OWN_MEMORY = /^(CUDA|Vulkan)/

export interface LlamaProjection {
  device: string
  memory?: 'shared' | 'own'
  totalBytes: number
  freeBytes: number
  projectedBytes: number
  targetBytes: number
  meetsTarget: boolean
}

function memoryOf(tags: readonly string[]): LlamaProjection['memory'] {
  if (tags.length > 0 && tags.every(tag => SHARED_MEMORY.test(tag))) return 'shared'
  if (tags.length > 0 && tags.every(tag => OWN_MEMORY.test(tag))) return 'own'
  return undefined
}

function parseLlamaProjection(text: string): LlamaProjection | undefined {
  const lines = text.split(/\r?\n/)
  const projected = PROJECTED.exec(text)
  const meets = MEETS_TARGET.exec(text)
  const target = meets ?? MISSES_TARGET.exec(text)
  const head = lines.findIndex(line => BREAKDOWN_HEAD.test(line))
  if (projected === null || target === null || head < 0) return undefined
  const rows: RegExpExecArray[] = []
  for (const line of lines.slice(head + 1)) {
    if (BREAKDOWN_HEAD.test(line) || PROJECTED.test(line)) break
    const row = DEVICE_ROW.exec(line)
    if (row !== null) rows.push(row)
  }
  if (rows.length === 0) return undefined
  const memory = memoryOf(rows.map(row => row[1]!))
  const fitted = FIT_SUCCEEDED.test(text) ? [...text.matchAll(FITTED_ROW)] : []
  return {
    device: rows.map(row => row[2]!).join(' + '),
    ...(memory !== undefined ? { memory } : {}),
    totalBytes: rows.reduce((sum, row) => sum + Number(row[3]), 0) * MIB,
    freeBytes: Number(projected[2]) * MIB,
    projectedBytes: (fitted.length > 0 ? fitted.reduce((sum, row) => sum + Number(row[1]), 0) : Number(projected[1])) * MIB,
    targetBytes: Number(target[1]) * MIB,
    meetsTarget: meets !== null || fitted.length > 0,
  }
}

export function llamaCardKeptBytes(totalBytes: number): number {
  return Math.min(FIT_TARGET_BYTES, Math.round(totalBytes / CARD_KEPT_SHARE))
}

export function llamaProjectionNeeds(projection: LlamaProjection): { needBytes: number; limitBytes: number } {
  if (projection.memory === 'shared') return { needBytes: projection.projectedBytes + projection.targetBytes, limitBytes: projection.freeBytes }
  if (projection.memory === 'own') return { needBytes: projection.projectedBytes + Math.max(0, projection.targetBytes - FIT_TARGET_BYTES) + llamaCardKeptBytes(projection.totalBytes), limitBytes: Math.min(projection.totalBytes, projection.freeBytes) }
  return { needBytes: projection.projectedBytes, limitBytes: projection.totalBytes }
}

export function llamaProjectionRefuses(projection: LlamaProjection): boolean {
  if (projection.memory === 'shared') return !projection.meetsTarget
  const { needBytes, limitBytes } = llamaProjectionNeeds(projection)
  return projection.memory === 'own' && needBytes > limitBytes
}

type LlamaProjections = Record<string, LlamaProjection>

export function llamaProjectionsFile(configHome: string): string {
  return join(configHome, 'local-setup', 'fit-projections.json')
}

export function readLlamaProjections(file: string): LlamaProjections {
  try {
    const rows: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof rows !== 'object' || rows === null || Array.isArray(rows)) return {}
    return Object.fromEntries(Object.entries(rows as LlamaProjections).filter(([, row]) => typeof row === 'object' && row !== null && typeof row.device === 'string' && typeof row.meetsTarget === 'boolean' && PROJECTION_FIELDS.every(field => Number.isFinite(row[field]))))
  } catch (error) {
    if (!isENOENT(error) && !(error instanceof SyntaxError)) passedOver(error)
    return {}
  }
}

export function keepLlamaProjection(file: string, key: string, projection: LlamaProjection): void {
  const rows = Object.entries({ ...readLlamaProjections(file), [key]: projection }).slice(-PROJECTIONS_KEPT)
  try {
    publishAtomicSync(file, JSON.stringify(Object.fromEntries(rows)) + '\n', { mode: 0o600 })
  } catch (error) {
    passedOver(error)
  }
}

export function llamaProjectionKey(server: { path: string; build?: string | number; commit?: string }, deviceBytes: number, files: readonly string[], args: readonly string[]): string | undefined {
  try {
    const stats = files.map(path => {
      const stat = statSync(path)
      return [path, stat.size, stat.mtimeMs]
    })
    return createHash('sha256').update(JSON.stringify([PROJECTION_READING, server.path, String(server.build ?? ''), server.commit ?? '', deviceBytes, stats, args])).digest('hex')
  } catch (error) {
    if (isENOENT(error)) return undefined
    throw error
  }
}

function freePort(): Promise<number | undefined> {
  return new Promise(resolve => {
    const probe = createServer()
    probe.once('error', () => resolve(undefined))
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === 'object' && address !== null ? address.port : undefined))
    })
  })
}

const asking = new Set<ChildProcess>()
let askingEndsWithProcess = false

function endWithProcess(child: ChildProcess): void {
  if (!askingEndsWithProcess) {
    askingEndsWithProcess = true
    registerSyncExit(() => {
      for (const live of asking) live.kill('SIGKILL')
    })
  }
  asking.add(child)
}

export async function askLlamaProjection(command: string, args: readonly string[], io: { signal?: AbortSignal; waitMs?: number; env?: NodeJS.ProcessEnv; onChild?: (pid: number) => void } = {}): Promise<LlamaProjection | undefined> {
  const port = await freePort()
  const at = args.indexOf('--port')
  const asked = at < 0 || port === undefined ? [...args] : [...args.slice(0, at + 1), String(port), ...args.slice(at + 2)]
  return new Promise(resolve => {
    let said = ''
    let child: ChildProcess
    try {
      child = spawn(command, [...asked, ...LLAMA_PROJECTION_ARGS], { env: io.env ?? subprocessEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      passedOver(error)
      resolve(undefined)
      return
    }
    endWithProcess(child)
    if (child.pid !== undefined) io.onChild?.(child.pid)
    let cut = false
    const end = (): void => {
      child.kill('SIGKILL')
    }
    const cutShort = (): void => {
      cut = true
      end()
    }
    const answered = (): boolean => PAST_THE_FIT.test(said) || parseLlamaProjection(said)?.meetsTarget === true
    const timer = startTimeout(cutShort, io.waitMs ?? LLAMA_PROJECTION_WAIT_MS)
    const hear = (chunk: Buffer): void => {
      said += chunk.toString('utf8')
      if (answered()) end()
    }
    const done = (): void => {
      asking.delete(child)
      stopTimeout(timer)
      io.signal?.removeEventListener('abort', cutShort)
      resolve(cut && !answered() ? undefined : parseLlamaProjection(said))
    }
    child.stdout?.on('data', hear)
    child.stderr?.on('data', hear)
    child.once('error', done)
    child.once('close', done)
    io.signal?.addEventListener('abort', cutShort, { once: true })
    if (io.signal?.aborted === true) cutShort()
  })
}
