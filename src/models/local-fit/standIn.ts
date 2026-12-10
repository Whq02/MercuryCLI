import { passedOver } from '../../platform/errors/passedOver.js'
import { flagEnv } from '../../platform/substrate/flagRegistry.js'

export type StandInMachineGpuRaw =
  | {
      kind: 'unified'
      backend: 'metal'
      name: string
      totalBytes: number
      usableBytes?: number
      freeBytes?: number
      source?: string
    }
  | {
      kind: 'discrete'
      backend: 'cuda' | 'vulkan'
      name: string
      totalBytes: number
      usableBytes?: number
      freeBytes?: number
      source?: string
      estimated?: boolean
      contextAllowanceBytes?: number
    }

export type StandInMachineRaw = {
  platform: NodeJS.Platform
  ramBytes: number
  availableRamBytes?: number
  memoryPressureLevel?: number
  chip?: string
  gpuState?: 'present' | 'none' | 'unreadable'
  gpu?: StandInMachineGpuRaw
}

const VALID_PLATFORMS = new Set<string>(['darwin', 'linux', 'win32', 'freebsd', 'openbsd', 'sunos', 'aix'])
const VALID_GPU_STATES = new Set<string>(['present', 'none', 'unreadable'])

function positiveNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function nonNegativeNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function readStandInMachineRaw(env?: NodeJS.ProcessEnv): StandInMachineRaw | undefined {
  const raw = env !== undefined ? flagEnv('MERCURY_LOCAL_FIT_MACHINE', env) : flagEnv('MERCURY_LOCAL_FIT_MACHINE')
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const obj = parsed as Record<string, unknown>
    const platform = typeof obj.platform === 'string' && VALID_PLATFORMS.has(obj.platform) ? (obj.platform as NodeJS.Platform) : undefined
    const ramBytes = positiveNum(obj.ramBytes)
    if (platform === undefined || ramBytes === undefined) return undefined
    const availableRamBytes = nonNegativeNum(obj.availableRamBytes)
    const memoryPressureLevel =
      typeof obj.memoryPressureLevel === 'number' && Number.isInteger(obj.memoryPressureLevel) && obj.memoryPressureLevel >= 0 ? obj.memoryPressureLevel : undefined
    const chip = typeof obj.chip === 'string' && obj.chip.trim() !== '' ? obj.chip : undefined
    const gpuState = typeof obj.gpuState === 'string' && VALID_GPU_STATES.has(obj.gpuState) ? (obj.gpuState as StandInMachineRaw['gpuState']) : undefined
    let gpu: StandInMachineGpuRaw | undefined
    if (typeof obj.gpu === 'object' && obj.gpu !== null && !Array.isArray(obj.gpu)) {
      const g = obj.gpu as Record<string, unknown>
      const name = typeof g.name === 'string' && g.name.trim() !== '' ? g.name : undefined
      const totalBytes = positiveNum(g.totalBytes)
      const usableBytes = nonNegativeNum(g.usableBytes)
      const freeBytes = nonNegativeNum(g.freeBytes)
      const source = typeof g.source === 'string' && g.source.trim() !== '' ? g.source : undefined
      const estimated = g.estimated === true ? true : undefined
      const contextAllowanceBytes = nonNegativeNum(g.contextAllowanceBytes)
      const extras = {
        ...(usableBytes !== undefined ? { usableBytes } : {}),
        ...(freeBytes !== undefined ? { freeBytes } : {}),
        ...(source !== undefined ? { source } : {}),
      }
      if (name !== undefined && totalBytes !== undefined) {
        if (g.kind === 'unified' && g.backend === 'metal') {
          gpu = { kind: 'unified', backend: 'metal', name, totalBytes, ...extras }
        } else if (g.kind === 'discrete' && (g.backend === 'cuda' || g.backend === 'vulkan')) {
          gpu = {
            kind: 'discrete',
            backend: g.backend,
            name,
            totalBytes,
            ...extras,
            ...(estimated === true ? { estimated: true } : {}),
            ...(contextAllowanceBytes !== undefined ? { contextAllowanceBytes } : {}),
          }
        }
      }
    }
    return {
      platform,
      ramBytes,
      ...(availableRamBytes !== undefined ? { availableRamBytes } : {}),
      ...(memoryPressureLevel !== undefined ? { memoryPressureLevel } : {}),
      ...(chip !== undefined ? { chip } : {}),
      ...(gpuState !== undefined ? { gpuState } : {}),
      ...(gpu !== undefined ? { gpu } : {}),
    }
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export function readStandInAvailableRamBytes(env?: NodeJS.ProcessEnv): number | undefined {
  return readStandInMachineRaw(env)?.availableRamBytes
}
