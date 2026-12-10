import { totalmem } from 'node:os'
import { passedOver } from '../../platform/errors/passedOver.js'
import { hostOsFamily } from '../../platform/host-os/programs.js'
import { boxFacts } from '../hosting/boxes.js'
import { hostRunner, inspectBoxMachine } from '../hosting/ssh.js'
import { cpuModelWords } from '../local-engine/server/identity.js'
import { llamaCardKeptBytes } from '../local-engine/server/projection.js'
import { readAvailableRamBytes, runProbeOutput } from './availableMemory.js'
import { readStandInMachineRaw } from './standIn.js'

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const METAL_WORKING_SET_SCRIPT = "ObjC.import('Metal'); var d = $.MTLCreateSystemDefaultDevice(); d ? String(d.recommendedMaxWorkingSetSize) + ' ' + d.name.js : ''"
const ADAPTERS_WAIT_MS = 20_000
const ADAPTER_RAM_CEILING = 4095 * MIB

export const LOCAL_FIT_CPU_SHARE = 0.7
export const LOCAL_FIT_METAL_TARGET_BYTES = GIB
export const LOCAL_FIT_EXTERNAL_MARGIN_BYTES = 512 * MIB
export const LOCAL_FIT_CPU_RUNTIME_BYTES = 2 * GIB
export const LOCAL_FIT_CONTEXT_ALLOWANCE_BYTES = 350 * MIB

export type LocalGpuBackend = 'metal' | 'cuda' | 'vulkan'
export type LocalBackend = LocalGpuBackend | 'cpu'
export type LocalGpuState = 'present' | 'none' | 'unreadable'

export type LocalMachineGpu = {
  kind: 'unified' | 'discrete'
  backend: LocalGpuBackend
  name: string
  totalBytes: number
  usableBytes: number
  freeBytes: number
  reserveBytes: number
  source: string
  estimated?: boolean
  contextAllowanceBytes?: number
}

export type LocalMachine = {
  platform: NodeJS.Platform
  ramBytes: number
  ramUsableBytes: number
  availableRamBytes?: number
  chip: string
  gpuState: LocalGpuState
  gpu?: LocalMachineGpu
}

type LocalMachineHardware = Omit<LocalMachine, 'availableRamBytes'>

export type LocalMachineIo = {
  platform?: NodeJS.Platform
  ramBytes?: number
  availableRamBytes?: number
  run?: (file: string, args: string[]) => Promise<string | undefined>
  readText?: (path: string) => string | undefined
  adapters?: (signal: AbortSignal) => Promise<string>
  llamaGpu?: {
    backend: LocalGpuBackend
    name: string
    totalBytes: number
    usableBytes: number
    freeBytes: number
  }
}

const positive = (value: unknown): number | undefined => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

function parseMetalWorkingSet(text: string | undefined): { bytes: number; name: string } | undefined {
  const match = /^\s*(\d+)\s*(.*?)\s*$/s.exec(text ?? '')
  if (!match) return undefined
  const bytes = positive(match[1])
  return bytes === undefined ? undefined : { bytes, name: match[2] ?? '' }
}

function parseNvidiaSmiLine(text: string | undefined): { name: string; totalBytes: number; freeBytes?: number } | undefined {
  const line = (text ?? '').split('\n').map(row => row.trim()).find(row => row !== '')
  if (line === undefined) return undefined
  const [name, totalMib, freeMib] = line.split(',').map(cell => cell.trim())
  const total = positive(totalMib)
  if (!name || total === undefined) return undefined
  const free = positive(freeMib)
  return { name, totalBytes: Math.round(total * MIB), ...(free !== undefined ? { freeBytes: Math.round(free * MIB) } : {}) }
}

function parseRocmVramBytes(text: string | undefined): { name: string; totalBytes: number } | undefined {
  if (!text) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    let total = 0
    for (const card of Object.values(parsed as Record<string, unknown>)) {
      if (typeof card !== 'object' || card === null || Array.isArray(card)) continue
      for (const [key, value] of Object.entries(card as Record<string, unknown>)) {
        if (!/VRAM Total Memory/i.test(key)) continue
        const bytes = positive(typeof value === 'string' ? value.trim() : value)
        if (bytes !== undefined) total += Math.round(bytes)
      }
    }
    return total > 0 ? { name: 'AMD GPU', totalBytes: total } : undefined
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

type WindowsAdapterProbe = { state: 'present'; name: string; totalBytes: number } | { state: 'none' } | { state: 'unreadable' }

async function probeWindowsAdapters(io: LocalMachineIo): Promise<WindowsAdapterProbe> {
  try {
    const facts = await (io.adapters ?? (signal => inspectBoxMachine(undefined, 'windows', hostRunner, signal)))(AbortSignal.timeout(ADAPTERS_WAIT_MS))
    const cards = boxFacts({ name: 'this-computer', kind: 'this-computer' }, facts).gpus.map(gpu => ({ name: gpu.name, nvidia: /nvidia/i.test(gpu.name), bytes: gpu.memory * GIB }))
    if (cards.some(card => !card.nvidia && card.bytes >= ADAPTER_RAM_CEILING)) return { state: 'unreadable' }
    const best = cards.sort((a, b) => b.bytes - a.bytes)[0]
    return best !== undefined && best.bytes > 0 ? { state: 'present', name: best.name, totalBytes: best.bytes } : { state: 'none' }
  } catch (error) {
    passedOver(error)
    return { state: 'unreadable' }
  }
}

export function discreteGpuRoomBytes(totalBytes: number, freeBytes: number, contextAllowanceBytes = 0): number {
  const effectiveFree = Math.max(0, Math.min(totalBytes, freeBytes) - Math.max(0, contextAllowanceBytes))
  return Math.max(0, effectiveFree - llamaCardKeptBytes(totalBytes))
}

export function discreteGpuOf(
  backend: 'cuda' | 'vulkan',
  name: string,
  totalBytes: number,
  freeBytes: number,
  source: string,
  options?: number | { usableBytes?: number; estimated?: boolean; contextAllowanceBytes?: number },
): LocalMachineGpu {
  const opts = typeof options === 'number' ? { usableBytes: options } : options
  const reserveBytes = llamaCardKeptBytes(totalBytes)
  const contextAllowanceBytes = opts?.contextAllowanceBytes ?? (opts?.estimated === true ? LOCAL_FIT_CONTEXT_ALLOWANCE_BYTES : 0)
  const usable = opts?.usableBytes ?? discreteGpuRoomBytes(totalBytes, freeBytes, contextAllowanceBytes)
  return {
    kind: 'discrete',
    backend,
    name,
    totalBytes,
    usableBytes: usable,
    freeBytes,
    reserveBytes,
    source,
    ...(opts?.estimated === true ? { estimated: true, contextAllowanceBytes } : {}),
  }
}

export function unifiedGpuOf(name: string, workingSetBytes: number, source: string): LocalMachineGpu {
  return { kind: 'unified', backend: 'metal', name, totalBytes: workingSetBytes, usableBytes: workingSetBytes, freeBytes: workingSetBytes, reserveBytes: LOCAL_FIT_METAL_TARGET_BYTES, source }
}

export function readStandInLocalMachine(env?: NodeJS.ProcessEnv): LocalMachine | undefined {
  const raw = readStandInMachineRaw(env)
  if (raw === undefined) return undefined
  const ramUsableBytes = Math.round(raw.ramBytes * LOCAL_FIT_CPU_SHARE)
  const gpu: LocalMachineGpu | undefined =
    raw.gpu === undefined
      ? undefined
      : raw.gpu.kind === 'unified'
        ? unifiedGpuOf(raw.gpu.name, raw.gpu.usableBytes ?? raw.gpu.totalBytes, raw.gpu.source ?? "Metal's working set")
        : discreteGpuOf(raw.gpu.backend, raw.gpu.name, raw.gpu.totalBytes, raw.gpu.freeBytes ?? raw.gpu.totalBytes, raw.gpu.source ?? 'stand-in', {
            ...(raw.gpu.usableBytes !== undefined ? { usableBytes: raw.gpu.usableBytes } : {}),
            ...(raw.gpu.estimated === true ? { estimated: true } : {}),
            ...(raw.gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: raw.gpu.contextAllowanceBytes } : {}),
          })
  const gpuState: LocalGpuState = raw.gpuState ?? (gpu !== undefined ? 'present' : 'none')
  const chip = raw.chip ?? gpu?.name ?? (raw.platform === 'darwin' ? 'this Mac' : 'this machine')
  return {
    platform: raw.platform,
    ramBytes: raw.ramBytes,
    ramUsableBytes,
    ...(raw.availableRamBytes !== undefined ? { availableRamBytes: raw.availableRamBytes } : {}),
    chip,
    gpuState,
    ...(gpu !== undefined ? { gpu } : {}),
  }
}

export function localMachineFrom(input: {
  platform?: NodeJS.Platform
  ramBytes?: number
  ramUsableBytes?: number
  availableRamBytes?: number
  chip?: string
  gpuState?: LocalGpuState
  gpu?: LocalMachineGpu | { backend: LocalGpuBackend; name: string; totalBytes: number; usableBytes: number; freeBytes: number; source?: string; estimated?: boolean; contextAllowanceBytes?: number }
}): LocalMachine {
  const standIn = input.ramBytes === undefined ? readStandInLocalMachine() : undefined
  const platform = input.platform ?? standIn?.platform ?? process.platform
  const ramBytes = input.ramBytes ?? standIn?.ramBytes ?? totalmem()
  const ramUsableBytes = input.ramUsableBytes ?? standIn?.ramUsableBytes ?? Math.round(ramBytes * LOCAL_FIT_CPU_SHARE)
  const chip = input.chip ?? standIn?.chip ?? cpuModelWords() ?? (platform === 'darwin' ? 'this Mac' : 'this machine')
  const gpu: LocalMachineGpu | undefined =
    input.gpu === undefined
      ? standIn?.gpu
      : 'kind' in input.gpu
        ? input.gpu
        : input.gpu.backend === 'metal'
          ? unifiedGpuOf(input.gpu.name, input.gpu.usableBytes, input.gpu.source ?? 'llama.cpp')
          : discreteGpuOf(input.gpu.backend, input.gpu.name, input.gpu.totalBytes, input.gpu.freeBytes, input.gpu.source ?? 'llama.cpp', {
              usableBytes: input.gpu.usableBytes,
              ...(input.gpu.estimated === true ? { estimated: true } : {}),
              ...(input.gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: input.gpu.contextAllowanceBytes } : {}),
            })
  const gpuState: LocalGpuState = input.gpuState ?? (input.gpu === undefined && standIn !== undefined ? standIn.gpuState : gpu !== undefined ? 'present' : 'none')
  const availableRamBytes = input.availableRamBytes ?? standIn?.availableRamBytes
  return {
    platform,
    ramBytes,
    ramUsableBytes,
    ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
    chip,
    gpuState,
    ...(gpu !== undefined ? { gpu } : {}),
  }
}

async function readMachineShape(io: LocalMachineIo, includeAvailableRam: boolean): Promise<LocalMachine> {
  const standIn = readStandInLocalMachine()
  if (standIn !== undefined) {
    const availableRamBytes = includeAvailableRam ? io.availableRamBytes ?? standIn.availableRamBytes : undefined
    if (io.llamaGpu !== undefined) {
      return localMachineFrom({
        platform: standIn.platform,
        ramBytes: standIn.ramBytes,
        ramUsableBytes: standIn.ramUsableBytes,
        ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
        chip: io.llamaGpu.name,
        gpuState: 'present',
        gpu: { ...io.llamaGpu, source: 'llama.cpp' },
      })
    }
    const { availableRamBytes: _ignored, ...rest } = standIn
    return {
      ...rest,
      ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
    }
  }
  const platform = io.platform ?? process.platform
  const ramBytes = io.ramBytes ?? totalmem()
  const ramUsableBytes = Math.round(ramBytes * LOCAL_FIT_CPU_SHARE)
  const run = io.run ?? runProbeOutput
  const availableRamBytes = includeAvailableRam
    ? io.availableRamBytes ?? (await readAvailableRamBytes({ platform, run, ...(io.readText !== undefined ? { readText: io.readText } : {}) }))
    : undefined
  if (io.llamaGpu !== undefined) {
    return localMachineFrom({
      platform,
      ramBytes,
      ramUsableBytes,
      ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
      chip: io.llamaGpu.name,
      gpuState: 'present',
      gpu: { ...io.llamaGpu, source: 'llama.cpp' },
    })
  }
  const family = hostOsFamily(platform)
  if (family === 'darwin') {
    const wiredText = (await run('sysctl', ['-n', 'iogpu.wired_limit_mb']))?.trim()
    const wired = wiredText !== undefined && /^\d+$/.test(wiredText) ? Number(wiredText) : undefined
    const brand = (await run('sysctl', ['-n', 'machdep.cpu.brand_string']))?.trim()
    const metal = parseMetalWorkingSet(await run('osascript', ['-l', 'JavaScript', '-e', METAL_WORKING_SET_SCRIPT]))
    const chip = metal?.name || brand || 'Apple silicon'
    if (metal !== undefined) {
      return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip, gpuState: 'present', gpu: unifiedGpuOf(chip, metal.bytes, "Metal's working set") }
    }
    if (wired !== undefined && wired > 0) {
      return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip, gpuState: 'present', gpu: unifiedGpuOf(chip, Math.round(wired * MIB), 'iogpu.wired_limit_mb') }
    }
    return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip, gpuState: 'none' }
  }
  if (family === 'linux' || family === 'windows') {
    const card = parseNvidiaSmiLine(await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']))
    if (card !== undefined) {
      return {
        platform,
        ramBytes,
        ramUsableBytes,
        ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
        chip: card.name,
        gpuState: 'present',
        gpu: discreteGpuOf('cuda', card.name, card.totalBytes, card.freeBytes ?? card.totalBytes, 'nvidia-smi', { estimated: true }),
      }
    }
    if (family === 'linux') {
      const amd = parseRocmVramBytes(await run('rocm-smi', ['--showmeminfo', 'vram', '--json']))
      if (amd !== undefined) {
        return {
          platform,
          ramBytes,
          ramUsableBytes,
          ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
          chip: amd.name,
          gpuState: 'present',
          gpu: discreteGpuOf('vulkan', amd.name, amd.totalBytes, amd.totalBytes, 'rocm-smi', { estimated: true }),
        }
      }
      return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip: cpuModelWords() ?? 'Linux', gpuState: 'none' }
    }
    const win = await probeWindowsAdapters(io)
    if (win.state === 'present') {
      return {
        platform,
        ramBytes,
        ramUsableBytes,
        ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
        chip: win.name,
        gpuState: 'present',
        gpu: discreteGpuOf('vulkan', win.name, win.totalBytes, win.totalBytes, 'Windows display adapter', { estimated: true }),
      }
    }
    return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip: cpuModelWords() ?? 'Windows', gpuState: win.state }
  }
  return { platform, ramBytes, ramUsableBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), chip: cpuModelWords() ?? platform, gpuState: 'none' }
}

export async function readLocalMachine(io: LocalMachineIo = {}): Promise<LocalMachine> {
  return readMachineShape(io, true)
}

export async function readLocalMachineHardware(io: Omit<LocalMachineIo, 'availableRamBytes'> = {}): Promise<LocalMachineHardware> {
  return readMachineShape(io, false)
}
