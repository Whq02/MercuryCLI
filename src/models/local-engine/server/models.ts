import type { GgufSource } from '../hfCache.js'

export const GIB = 1024 ** 3
export const ENGINE_RUNTIME_MARGIN = 2 * GIB
export const ENGINE_AGENT_FLOOR = 65_536
export const ENGINE_ADMISSION_SHARE = 0.7

export type EngineCheckpoint = {
  repo: string
  label: string
  shortName: string
  family: string
  architecture: string
  weightsBytes: number
  downloadBytes: number
  kvBytesPerToken: number
  trainedMax: number
  promptCacheGib: number
  qualified: boolean
  gguf: GgufSource
}

export type EngineBackend = 'metal' | 'cuda' | 'vulkan' | 'cpu'
export type EngineGpu = { backend: Exclude<EngineBackend, 'cpu'>; name: string; usableBytes: number; freeBytes: number }
export type EnginePlacement = { backend: EngineBackend; needBytes: number; limitBytes: number; fits: boolean }
export const ENGINE_BACKEND_WORDS: Readonly<Record<EngineBackend, string>> = { metal: 'Metal', cuda: 'CUDA', vulkan: 'Vulkan', cpu: 'CPU' }

type EngineLoad = Pick<EngineCheckpoint, 'weightsBytes' | 'kvBytesPerToken' | 'promptCacheGib'>

export function engineNeedBytes(point: EngineLoad, window: number): number {
  return point.weightsBytes + ENGINE_RUNTIME_MARGIN + point.kvBytesPerToken * window + point.promptCacheGib * GIB
}

export function engineDeviceBytes(point: EngineLoad, window: number, backend: EngineBackend): number {
  return engineNeedBytes(point, window) - (backend === 'cuda' || backend === 'vulkan' ? point.promptCacheGib * GIB : 0)
}

export function placeEngine(point: EngineLoad, window: number, limits: { cpuBytes: number; gpu?: Pick<EngineGpu, 'backend' | 'usableBytes'> }): EnginePlacement {
  const onCpu = { backend: 'cpu' as const, needBytes: engineNeedBytes(point, window), limitBytes: limits.cpuBytes }
  const onGpu = limits.gpu === undefined ? undefined : { backend: limits.gpu.backend, needBytes: engineDeviceBytes(point, window, limits.gpu.backend), limitBytes: limits.gpu.usableBytes }
  if (onGpu !== undefined && onGpu.needBytes <= onGpu.limitBytes) return { ...onGpu, fits: true }
  if (onCpu.needBytes <= onCpu.limitBytes) return { ...onCpu, fits: true }
  return { ...(onGpu !== undefined && onGpu.limitBytes > onCpu.limitBytes ? onGpu : onCpu), fits: false }
}

export const QWEN_2B_GGUF: EngineCheckpoint = {
  repo: 'unsloth/Qwen3.5-2B-GGUF',
  label: 'Qwen3.5 2B',
  shortName: 'qwen3.5-2b',
  family: 'qwen3_5',
  architecture: 'qwen35',
  weightsBytes: 1_280_835_840,
  downloadBytes: 1_280_835_840,
  kvBytesPerToken: 12_288,
  trainedMax: 262_144,
  promptCacheGib: 1,
  qualified: true,
  gguf: { repo: 'unsloth/Qwen3.5-2B-GGUF', file: 'Qwen3.5-2B-Q4_K_M.gguf', quant: 'Q4_K_M', revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae', sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223', bytes: 1_280_835_840 },
}

const QWEN_4B_GGUF: EngineCheckpoint = {
  repo: 'unsloth/Qwen3.5-4B-GGUF',
  label: 'Qwen3.5 4B',
  shortName: 'qwen3.5-4b',
  family: 'qwen3_5',
  architecture: 'qwen35',
  weightsBytes: 2_740_937_888,
  downloadBytes: 2_740_937_888,
  kvBytesPerToken: 32_768,
  trainedMax: 262_144,
  promptCacheGib: 1,
  qualified: true,
  gguf: { repo: 'unsloth/Qwen3.5-4B-GGUF', file: 'Qwen3.5-4B-Q4_K_M.gguf', quant: 'Q4_K_M', revision: 'e87f176479d0855a907a41277aca2f8ee7a09523', sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4', bytes: 2_740_937_888 },
}

const LIGHTNING_GGUF: EngineCheckpoint = {
  repo: 'unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF',
  label: 'Nemotron Lightning',
  shortName: 'nemotron-lightning',
  family: 'nemotron_h',
  architecture: 'nemotron_h',
  weightsBytes: 25_266_255_936,
  downloadBytes: 25_266_255_936,
  kvBytesPerToken: 6_144,
  trainedMax: 262_144,
  promptCacheGib: 1,
  qualified: false,
  gguf: { repo: 'unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF', file: 'NVIDIA-Nemotron-3.5-Lightning-30B-A3B-UD-Q4_K_M.gguf', quant: 'UD-Q4_K_M', revision: 'f2d3fe3694501008786e81e5f20360cbf715496a', sha256: 'edcb5d4650796ed2fb412498de6f83b585862312c747ddb74f0ea04b22206181', bytes: 25_266_255_936 },
}

export const ENGINE_CHECKPOINTS: readonly EngineCheckpoint[] = [QWEN_4B_GGUF, QWEN_2B_GGUF, LIGHTNING_GGUF]

export function engineCheckpointOf(model: string): EngineCheckpoint | undefined {
  const wanted = model.toLowerCase()
  return ENGINE_CHECKPOINTS.find(point => point.repo.toLowerCase() === wanted || point.shortName === wanted)
}

export function engineFamilies(): Record<string, string[]> {
  const families: Record<string, string[]> = {}
  for (const point of ENGINE_CHECKPOINTS) {
    const format = `gguf-${point.gguf.quant.toLowerCase()}`
    families[point.family] = [...new Set([...(families[point.family] ?? []), format])]
  }
  return families
}

export function ggufWords(point: EngineCheckpoint): string {
  return `${point.gguf.repo} · ${point.gguf.file} (${point.gguf.quant})`
}
