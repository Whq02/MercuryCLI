import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { passedOver } from '../../platform/errors/passedOver.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { readStandInAvailableRamBytes, readStandInMachineRaw } from './standIn.js'

const DARWIN_CRITICAL_PRESSURE_LEVEL = 4

export type DarwinMemoryPressure = 'critical' | 'below-critical' | 'unread'

function darwinMemoryPressureOf(level: number | undefined): DarwinMemoryPressure {
  return level === undefined ? 'unread' : level >= DARWIN_CRITICAL_PRESSURE_LEVEL ? 'critical' : 'below-critical'
}

export async function readDarwinMemoryPressure(): Promise<DarwinMemoryPressure> {
  const standIn = readStandInMachineRaw()
  if (standIn !== undefined) return darwinMemoryPressureOf(standIn.memoryPressureLevel)
  const level = /^\s*(\d+)\s*$/.exec((await runProbeOutput('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])) ?? '')?.[1]
  return darwinMemoryPressureOf(level === undefined ? undefined : Number(level))
}

export function runProbeOutput(file: string, args: string[]): Promise<string | undefined> {
  return new Promise(resolve => {
    try {
      execFile(file, args, { encoding: 'utf8', timeout: 4_000, maxBuffer: 1 << 20, windowsHide: true, env: subprocessEnv() }, (error, stdout) => resolve(error ? undefined : String(stdout)))
    } catch {
      resolve(undefined)
    }
  })
}

export function parseDarwinVmStat(text: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  if (!Number.isFinite(page) || page <= 0) return undefined
  const readCount = (label: string): number | undefined => {
    const match = new RegExp(`${label}:\\s+(\\d+)`).exec(text)
    if (!match) return undefined
    const n = Number(match[1])
    return Number.isFinite(n) && n >= 0 ? n : undefined
  }
  const free = readCount('Pages free')
  if (free === undefined) return undefined
  const inactive = readCount('Pages inactive')
  const speculative = readCount('Pages speculative') ?? 0
  const purgeable = readCount('Pages purgeable') ?? 0
  const fileBacked = readCount('File-backed pages')
  const reclaimableFile = fileBacked !== undefined ? (inactive !== undefined ? Math.min(inactive + speculative, fileBacked) : fileBacked) : speculative
  return (free + purgeable + reclaimableFile) * page
}

export function parseLinuxMemAvailable(text: string | undefined): number | undefined {
  const match = /^MemAvailable:\s+(\d+)\s*kB\s*$/m.exec(text ?? '')
  if (!match) return undefined
  const kib = Number(match[1])
  return Number.isFinite(kib) && kib >= 0 ? kib * 1024 : undefined
}

export function readLinuxMemAvailableBytes(readText?: (path: string) => string | undefined): number | undefined {
  try {
    const text = readText !== undefined ? readText('/proc/meminfo') : readFileSync('/proc/meminfo', 'utf8')
    return parseLinuxMemAvailable(text)
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export type AvailableRamIo = {
  platform?: NodeJS.Platform
  run?: (file: string, args: string[]) => Promise<string | undefined>
  readText?: (path: string) => string | undefined
}

export async function readAvailableRamBytes(io: AvailableRamIo = {}): Promise<number> {
  const standIn = readStandInAvailableRamBytes()
  if (standIn !== undefined) return standIn
  const platform = io.platform ?? process.platform
  if (platform === 'darwin') {
    const text = (await (io.run ?? runProbeOutput)('/usr/bin/vm_stat', [])) ?? ''
    return parseDarwinVmStat(text) ?? freemem()
  }
  if (platform === 'linux') {
    return readLinuxMemAvailableBytes(io.readText) ?? freemem()
  }
  return freemem()
}
