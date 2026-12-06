import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { startTimeout, stopTimeout } from '../../../platform/async/timers.js'
import { passedOver } from '../../../platform/errors/passedOver.js'
import { subprocessEnv } from '../../../platform/processes/subprocessEnv.js'

const MIB = 1024 ** 2
const LLAMA_PROJECTION_ARGS: readonly string[] = ['-lv', '4']
const LLAMA_PROJECTION_WAIT_MS = 20_000
const CARD_KEPT_SHARE = 10
const CARD_KEPT_MOST_BYTES = 1024 * MIB
const BREAKDOWN_HEAD = /memory breakdown \[MiB\]/
const DEVICE_ROW = /\|\s+- (\S+) \((.*)\)\s*\|\s*(\d+) =\s*(\d+) \+ \(/
const PROJECTED = /projected to use (\d+) MiB of device memory vs\. (\d+) MiB of free device memory/
const MEETS_TARGET = /will leave \d+ >= (\d+) MiB of free device memory/
const MISSES_TARGET = /cannot meet free memory target of (\d+) MiB/
const PAST_THE_FIT = /fitting params to free memory took|load_tensors:/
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

export function parseLlamaProjection(text: string): LlamaProjection | undefined {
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
  return {
    device: rows.map(row => row[2]!).join(' + '),
    ...(memory !== undefined ? { memory } : {}),
    totalBytes: rows.reduce((sum, row) => sum + Number(row[3]), 0) * MIB,
    freeBytes: Number(projected[2]) * MIB,
    projectedBytes: Number(projected[1]) * MIB,
    targetBytes: Number(target[1]) * MIB,
    meetsTarget: meets !== null,
  }
}

export function llamaProjectionNeeds(projection: LlamaProjection): { needBytes: number; limitBytes: number } {
  if (projection.memory === 'shared') return { needBytes: projection.projectedBytes + projection.targetBytes, limitBytes: projection.freeBytes }
  if (projection.memory === 'own') return { needBytes: projection.projectedBytes + Math.min(projection.totalBytes / CARD_KEPT_SHARE, CARD_KEPT_MOST_BYTES), limitBytes: projection.totalBytes }
  return { needBytes: projection.projectedBytes, limitBytes: projection.totalBytes }
}

export function llamaProjectionRefuses(projection: LlamaProjection): boolean {
  if (projection.memory === 'shared') return !projection.meetsTarget
  const { needBytes, limitBytes } = llamaProjectionNeeds(projection)
  return projection.memory === 'own' && needBytes > limitBytes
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

export async function askLlamaProjection(command: string, args: readonly string[], io: { signal?: AbortSignal; waitMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<LlamaProjection | undefined> {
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
    const end = (): void => {
      child.kill('SIGKILL')
    }
    const timer = startTimeout(end, io.waitMs ?? LLAMA_PROJECTION_WAIT_MS)
    const hear = (chunk: Buffer): void => {
      said += chunk.toString('utf8')
      if (PAST_THE_FIT.test(said) || parseLlamaProjection(said) !== undefined) end()
    }
    const done = (): void => {
      stopTimeout(timer)
      io.signal?.removeEventListener('abort', end)
      resolve(parseLlamaProjection(said))
    }
    child.stdout?.on('data', hear)
    child.stderr?.on('data', hear)
    child.once('error', done)
    child.once('close', done)
    io.signal?.addEventListener('abort', end, { once: true })
    if (io.signal?.aborted === true) end()
  })
}
