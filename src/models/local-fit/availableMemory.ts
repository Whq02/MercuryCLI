import { readFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { passedOver } from '../../platform/errors/passedOver.js'
import { runForOutput } from '../local-server/acceleratorTruth.js'

export function parseDarwinVmStat(text: string): number | undefined {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  if (!Number.isFinite(page) || page <= 0) return undefined
  const required = ['free', 'inactive', 'speculative'].map(name => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1]))
  if (required.some(value => !Number.isFinite(value))) return undefined
  const purgeableMatch = /Pages purgeable:\s+(\d+)/.exec(text)
  const purgeable = purgeableMatch ? Number(purgeableMatch[1]) : 0
  return (required.reduce((sum, value) => sum + value, 0) + (Number.isFinite(purgeable) ? purgeable : 0)) * page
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
  const platform = io.platform ?? process.platform
  if (platform === 'darwin') {
    const text = (await (io.run ?? runForOutput)('/usr/bin/vm_stat', [])) ?? ''
    return parseDarwinVmStat(text) ?? freemem()
  }
  if (platform === 'linux') {
    return readLinuxMemAvailableBytes(io.readText) ?? freemem()
  }
  return freemem()
}
