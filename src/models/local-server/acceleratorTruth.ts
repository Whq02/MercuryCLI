import type { GraphicsDrivers } from '../local-engine/server/identity.js'
import { readLocalMachine, runProbeOutput } from '../local-fit/index.js'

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
  return runProbeOutput(file, args)
}

const positive = (value: unknown): number | undefined => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : undefined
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
  const machine = await readLocalMachine({
    ...(io.platform !== undefined ? { platform: io.platform } : {}),
    ...(io.ramBytes !== undefined ? { ramBytes: io.ramBytes } : {}),
    ...(io.run !== undefined ? { run: io.run } : {}),
    readAvailableRam: false,
  })
  if (machine.gpu !== undefined) {
    if (machine.gpu.kind === 'unified') {
      const usableSource: AcceleratorUsableSource = machine.gpu.source === 'iogpu.wired_limit_mb' ? 'wired-limit' : 'metal'
      return { platform: machine.platform, ramBytes: machine.ramBytes, chip: machine.chip, usableBytes: machine.gpu.usableBytes, usableSource }
    }
    return {
      platform: machine.platform,
      ramBytes: machine.ramBytes,
      chip: machine.gpu.name,
      gpu: { name: machine.gpu.name, memoryBytes: machine.gpu.totalBytes, freeBytes: machine.gpu.freeBytes },
      usableBytes: machine.gpu.usableBytes,
      usableSource: 'cuda',
    }
  }
  return {
    platform: machine.platform,
    ramBytes: machine.ramBytes,
    chip: machine.chip,
    usableBytes: machine.ramUsableBytes,
    usableSource: 'seventy-percent',
  }
}
