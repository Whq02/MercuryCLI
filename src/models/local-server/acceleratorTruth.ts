import type { GraphicsDrivers } from '../local-engine/server/identity.js'
import { runProbeOutput } from '../local-fit/index.js'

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

export async function readGraphicsDrivers(): Promise<GraphicsDrivers> {
  const cards = ((await runForOutput('nvidia-smi', ['--query-gpu=driver_version,compute_cap', '--format=csv,noheader'])) ?? '').split('\n').flatMap(row => {
    const [driver, computeCap] = row.split(',').map(cell => cell.trim())
    return driver !== undefined && /^\d+(\.\d+)+$/.test(driver) && positive(computeCap) !== undefined ? [{ driver, computeCap: Number(computeCap) }] : []
  })
  const nvidia = cards.sort((a, b) => b.computeCap - a.computeCap)[0]
  const vulkanDevice = parseVulkanDevice(await runForOutput('vulkaninfo', ['--summary']))
  return { ...(nvidia !== undefined ? { nvidia } : {}), ...(vulkanDevice !== undefined ? { vulkanDevice } : {}) }
}

export async function readGlibcVersion(): Promise<string | undefined> {
  return /^glibc (\d+(?:\.\d+)+)\s*$/.exec((await runForOutput('getconf', ['GNU_LIBC_VERSION'])) ?? '')?.[1]
}

