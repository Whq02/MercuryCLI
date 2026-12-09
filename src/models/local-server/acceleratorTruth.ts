import { execFile } from 'node:child_process'
import { totalmem } from 'node:os'
import { subprocessEnv } from '../../platform/processes/subprocessEnv.js'
import { cpuModelWords, type GraphicsDrivers } from '../local-engine/server/identity.js'
import { llamaCardKeptBytes } from '../local-engine/server/projection.js'

const ADMISSION_SHARE = 0.7
const METAL_WORKING_SET_SCRIPT = "ObjC.import('Metal'); var d = $.MTLCreateSystemDefaultDevice(); d ? String(d.recommendedMaxWorkingSetSize) + ' ' + d.name.js : ''"

type AcceleratorUsableSource = 'metal' | 'wired-limit' | 'seventy-percent' | 'cuda'

type AcceleratorTruth = {
  platform: NodeJS.Platform
  ramBytes: number
  usableBytes: number
  usableSource: AcceleratorUsableSource
  chip: string
  gpu?: { name: string; memoryBytes: number; freeBytes?: number }
}

export type AcceleratorIo = {
  platform?: NodeJS.Platform
  ramBytes?: number
  run?: (file: string, args: string[]) => Promise<string | undefined>
}

export function runForOutput(file: string, args: string[]): Promise<string | undefined> {
  return new Promise(resolve => {
    try {
      execFile(file, args, { encoding: 'utf8', timeout: 4_000, maxBuffer: 1 << 20, windowsHide: true, env: subprocessEnv() }, (error, stdout) => resolve(error ? undefined : String(stdout)))
    } catch {
      resolve(undefined)
    }
  })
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

function parseNvidiaSmiLine(text: string | undefined): { name: string; memoryBytes: number; freeBytes?: number } | undefined {
  const line = (text ?? '').split('\n').map(row => row.trim()).find(row => row !== '')
  if (line === undefined) return undefined
  const [name, mib, freeMib] = line.split(',').map(cell => cell.trim())
  const memory = positive(mib)
  if (!name || memory === undefined) return undefined
  const free = positive(freeMib)
  return { name, memoryBytes: Math.round(memory * 1024 * 1024), ...(free !== undefined ? { freeBytes: Math.round(free * 1024 * 1024) } : {}) }
}

function parseVulkanDevice(text: string | undefined): string | undefined {
  for (const device of (text ?? '').split(/^GPU\d+:/m).slice(1)) {
    const name = /deviceName\s*=\s*(.+)/.exec(device)?.[1]?.trim()
    if (name && /deviceType\s*=\s*PHYSICAL_DEVICE_TYPE_DISCRETE_GPU/.test(device)) return name
  }
  return undefined
}

export async function readGraphicsDrivers(io: Pick<AcceleratorIo, 'run'> = {}): Promise<GraphicsDrivers> {
  const run = io.run ?? runForOutput
  const cards = ((await run('nvidia-smi', ['--query-gpu=driver_version,compute_cap', '--format=csv,noheader'])) ?? '').split('\n').flatMap(row => {
    const [driver, computeCap] = row.split(',').map(cell => cell.trim())
    return driver !== undefined && /^\d+(\.\d+)+$/.test(driver) && positive(computeCap) !== undefined ? [{ driver, computeCap: Number(computeCap) }] : []
  })
  const nvidia = cards.sort((a, b) => b.computeCap - a.computeCap)[0]
  const vulkanDevice = parseVulkanDevice(await run('vulkaninfo', ['--summary']))
  return { ...(nvidia !== undefined ? { nvidia } : {}), ...(vulkanDevice !== undefined ? { vulkanDevice } : {}) }
}

export async function readGlibcVersion(io: Pick<AcceleratorIo, 'run'> = {}): Promise<string | undefined> {
  return /^glibc (\d+(?:\.\d+)+)\s*$/.exec((await (io.run ?? runForOutput)('getconf', ['GNU_LIBC_VERSION'])) ?? '')?.[1]
}

export async function readAcceleratorTruth(io: AcceleratorIo = {}): Promise<AcceleratorTruth> {
  const platform = io.platform ?? process.platform
  const ramBytes = io.ramBytes ?? totalmem()
  const run = io.run ?? runForOutput
  const seventy = { usableBytes: Math.round(ramBytes * ADMISSION_SHARE), usableSource: 'seventy-percent' as const }
  if (platform === 'darwin') {
    const wiredText = (await run('sysctl', ['-n', 'iogpu.wired_limit_mb']))?.trim()
    const wired = wiredText !== undefined && /^\d+$/.test(wiredText) ? Number(wiredText) : undefined
    const brand = (await run('sysctl', ['-n', 'machdep.cpu.brand_string']))?.trim()
    const metal = parseMetalWorkingSet(await run('osascript', ['-l', 'JavaScript', '-e', METAL_WORKING_SET_SCRIPT]))
    const chip = metal?.name || brand || 'Apple silicon'
    const base = { platform, ramBytes, chip }
    if (metal !== undefined) return { ...base, usableBytes: metal.bytes, usableSource: 'metal' }
    if (wired !== undefined && wired > 0) return { ...base, usableBytes: Math.round(wired * 1024 * 1024), usableSource: 'wired-limit' }
    return { ...base, ...seventy }
  }
  if (platform === 'linux' || platform === 'win32') {
    const card = parseNvidiaSmiLine(await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits']))
    if (card !== undefined) return { platform, ramBytes, chip: card.name, gpu: card, usableBytes: card.memoryBytes - llamaCardKeptBytes(card.memoryBytes), usableSource: 'cuda' }
    return { platform, ramBytes, chip: platform === 'win32' ? (cpuModelWords() ?? 'Windows') : 'no NVIDIA GPU found', ...seventy }
  }
  return { platform, ramBytes, chip: platform, ...seventy }
}
