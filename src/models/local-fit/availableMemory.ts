import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { passedOver } from '../../platform/errors/passedOver.js'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { readStandInAvailableRamBytes } from './standIn.js'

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
  const required = ['free', 'inactive'].map(name => Number(new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)?.[1]))
  if (required.some(value => !Number.isFinite(value))) return undefined
  const optional = ['speculative', 'purgeable'].map(name => {
    const match = new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text)
    const n = match ? Number(match[1]) : 0
    return Number.isFinite(n) ? n : 0
  })
  return [...required, ...optional].reduce((sum, value) => sum + value, 0) * page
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
