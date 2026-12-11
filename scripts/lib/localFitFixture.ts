import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nodeBinPath } from './nodeBin.ts'

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const builtStandIns = new Map<string, string>()

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function screenReads(rows: ReadonlyArray<readonly string[]>, words: readonly string[] = []): string {
  const row = (parts: readonly string[]): string => `(?=.*^${parts.map(part => `(?=[^\\n]*${literal(part)})`).join('')})`
  return `(?ms)\\A${rows.map(row).join('')}${words.map(word => `(?=.*${literal(word)})`).join('')}`
}

export function writeLlamaServerStandIn(bin: string, script: string): void {
  if (process.platform !== 'win32') {
    const file = join(bin, 'llama-server')
    writeFileSync(file, `#!/bin/sh\nexec '${nodeBinPath()}' '${script}' "$@"\n`)
    chmodSync(file, 0o755)
    return
  }
  const file = join(bin, 'llama-server.exe')
  const source = readFileSync(script, 'utf8')
  const built = builtStandIns.get(source)
  if (built !== undefined && existsSync(built)) {
    linkSync(built, file)
    return
  }
  const config = `${file}.sea.json`
  writeFileSync(config, JSON.stringify({ main: script, mainFormat: 'module', output: file, disableExperimentalSEAWarning: true }))
  const made = spawnSync(nodeBinPath(), ['--build-sea', config], { encoding: 'utf8', windowsHide: true })
  if (made.status !== 0) throw new Error(`the llama-server stand-in did not build (${nodeBinPath()} --build-sea ${config}): ${made.stderr || made.error?.message}`)
  builtStandIns.set(source, file)
}

export type StandInMachineSpec =
  | {
      kind: 'mac'
      ramGib: number
      freeRamGib: number
      metalMib?: number
      chip?: string
      memoryPressureLevel?: number
    }
  | {
      kind: 'discrete'
      platform: 'linux' | 'win32'
      ramGib: number
      freeRamGib: number
      backend?: 'cuda' | 'vulkan'
      gpuName: string
      vramGib: number
      freeVramGib?: number
      usableVramGib?: number
      estimated?: boolean
      contextAllowanceMib?: number
    }
  | {
      kind: 'cpu'
      platform: 'linux' | 'win32' | 'darwin'
      ramGib: number
      freeRamGib: number
      chip?: string
    }

export function standInMachineJson(spec: StandInMachineSpec): string {
  if (spec.kind === 'mac') {
    const ramBytes = Math.round(spec.ramGib * GIB)
    const metalBytes = Math.round((spec.metalMib ?? Math.round((spec.ramGib * 1024 * 2) / 3)) * MIB)
    const chip = spec.chip ?? 'Apple M2'
    return JSON.stringify({
      platform: 'darwin',
      ramBytes,
      availableRamBytes: Math.round(spec.freeRamGib * GIB),
      ...(spec.memoryPressureLevel !== undefined ? { memoryPressureLevel: spec.memoryPressureLevel } : {}),
      chip,
      gpuState: 'present',
      gpu: {
        kind: 'unified',
        backend: 'metal',
        name: chip,
        totalBytes: metalBytes,
        usableBytes: metalBytes,
        freeBytes: metalBytes,
        source: "Metal's working set",
      },
    })
  }
  if (spec.kind === 'discrete') {
    const totalBytes = Math.round(spec.vramGib * GIB)
    const freeBytes = Math.round((spec.freeVramGib ?? spec.vramGib) * GIB)
    return JSON.stringify({
      platform: spec.platform,
      ramBytes: Math.round(spec.ramGib * GIB),
      availableRamBytes: Math.round(spec.freeRamGib * GIB),
      chip: spec.gpuName,
      gpuState: 'present',
      gpu: {
        kind: 'discrete',
        backend: spec.backend ?? 'cuda',
        name: spec.gpuName,
        totalBytes,
        freeBytes,
        ...(spec.usableVramGib !== undefined ? { usableBytes: Math.round(spec.usableVramGib * GIB) } : {}),
        ...(spec.estimated === true ? { estimated: true } : {}),
        ...(spec.contextAllowanceMib !== undefined ? { contextAllowanceBytes: Math.round(spec.contextAllowanceMib * MIB) } : {}),
        source: spec.backend === 'vulkan' ? 'Vulkan' : 'nvidia-smi',
      },
    })
  }
  return JSON.stringify({
    platform: spec.platform,
    ramBytes: Math.round(spec.ramGib * GIB),
    availableRamBytes: Math.round(spec.freeRamGib * GIB),
    chip: spec.chip ?? 'x86_64 CPU',
    gpuState: 'none',
  })
}

export function standInMachineEnv(spec: StandInMachineSpec): Record<string, string> {
  return { MERCURY_LOCAL_FIT_MACHINE: standInMachineJson(spec) }
}
