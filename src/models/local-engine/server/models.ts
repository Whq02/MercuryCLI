import type { GgufSource } from '../hfCache.js'
import { discreteGpuOf, discreteGpuRoomBytes, evaluateLocalFit, LOCAL_FIT_CPU_SHARE, localMachineFrom, unifiedGpuOf, type LocalFitLoad, type LocalPlacement, type LocalStartNeed } from '../../local-fit/index.js'
import { llamaProjectionRefuses, type LlamaProjection } from './projection.js'

export const GIB = 1024 ** 3
const MIB = 1024 ** 2
export const ENGINE_AGENT_FLOOR = 65_536
export const ENGINE_ADMISSION_SHARE = LOCAL_FIT_CPU_SHARE

export type EngineKv = 'f16' | 'q8_0'
type EngineOnGpu = { weightsBytes: number; contextBytes: number; computeBytes: number; computeBytesPerToken: number; computeBytesPerTokenByKv?: Partial<Record<EngineKv, number>> }
export type EngineDraft =
  | { type: 'draft-mtp'; depth: number; sinceBuild: number; kvBytesPerToken: number; weightsBytes: number; contextBytes: number }
  | { type: 'draft-dflash2'; depth: number; sinceBuild: number; repo: string; weightsBytes: number; kvBytes: number; gguf: GgufSource }

export type EngineCheckpoint = {
  repo: string
  label: string
  shortName: string
  family: string
  architecture: string
  weightsBytes: number
  downloadBytes: number
  kvBytesPerToken: number
  onGpu: EngineOnGpu
  kvCache: readonly EngineKv[]
  draft?: EngineDraft
  drafters?: readonly Extract<EngineDraft, { type: 'draft-dflash2' }>[]
  trainedMax: number
  promptCacheGib: number
  qualified: boolean
  gguf: GgufSource
}

export type EngineBackend = 'metal' | 'cuda' | 'vulkan' | 'cpu'
export type EngineGpu = { backend: Exclude<EngineBackend, 'cpu'>; name: string; totalBytes: number; usableBytes: number; freeBytes: number; estimated?: boolean; contextAllowanceBytes?: number }
type EngineParts = { weights: number; cache: number; promptCache: number; runtime: number }
export type EnginePlacement = { backend: EngineBackend; placement: LocalPlacement; fitTargetMib?: number; gpuAllocatedBytes?: number; hostMemoryBytes?: number; baseMemoryBytes: number; promptCacheGib: number; kv: EngineKv; draft?: EngineDraft; needBytes: number; limitBytes: number; memoryBytes: number; parts: EngineParts; fits: boolean; refused?: true; cpuFallback?: true; estimatedGpu?: boolean; contextAllowanceBytes?: number }
export const ENGINE_BACKEND_WORDS: Readonly<Record<EngineBackend, string>> = { metal: 'Metal', cuda: 'CUDA', vulkan: 'Vulkan', cpu: 'CPU' }

export const onCard = (backend: EngineBackend | undefined): boolean => backend === 'cuda' || backend === 'vulkan'

export function engineStartNeed(placed: Pick<EnginePlacement, 'fits' | 'backend' | 'placement' | 'baseMemoryBytes'>): LocalStartNeed {
  return { needBytes: placed.baseMemoryBytes, onDiscreteCard: placed.fits && onCard(placed.backend) && placed.placement !== 'gpu-cpu' }
}

export function cardRoomBytes(gpu: Pick<EngineGpu, 'totalBytes' | 'freeBytes' | 'contextAllowanceBytes'>): number {
  return discreteGpuRoomBytes(gpu.totalBytes, gpu.freeBytes, gpu.contextAllowanceBytes)
}

type EngineLoad = Pick<EngineCheckpoint, 'weightsBytes' | 'kvBytesPerToken' | 'onGpu' | 'kvCache' | 'promptCacheGib' | 'draft'>
export type EngineSeat = { backend: EngineBackend; placement?: LocalPlacement; fitTargetMib?: number; kv: EngineKv; draft?: EngineDraft }
type EngineLimits = { cpuBytes: number; availableRamBytes?: number; promptCacheExplicit?: boolean; gpu?: Pick<EngineGpu, 'backend' | 'usableBytes'> & Partial<Pick<EngineGpu, 'name' | 'totalBytes' | 'freeBytes' | 'estimated' | 'contextAllowanceBytes'>>; llamaBuild?: number; projected?: (seat: EngineSeat) => LlamaProjection | undefined }

function engineFitLoad(load: EngineLoad, window: number, draft: EngineDraft | undefined, cacheTypes: readonly EngineKv[], projected?: (seat: EngineSeat) => LlamaProjection | undefined, promptCacheExplicit?: boolean): LocalFitLoad {
  const head = draft?.type === 'draft-mtp' ? draft : undefined
  const drafter = draft?.type === 'draft-dflash2' ? draft : undefined
  const fitDraft =
    head !== undefined
      ? { weightsBytes: head.weightsBytes, contextBytes: head.contextBytes, kvBytesPerToken: head.kvBytesPerToken, extraCompute: true }
      : drafter !== undefined
        ? { weightsBytes: drafter.weightsBytes, kvBytes: drafter.kvBytes }
        : undefined
  return {
    weightsBytes: load.weightsBytes,
    kv: { bytesPerToken: load.kvBytesPerToken },
    window,
    cacheTypes,
    gpu: {
      weightsBytes: load.onGpu.weightsBytes,
      contextBytes: load.onGpu.contextBytes,
      computeBytes: load.onGpu.computeBytes,
      computeBytesPerToken: load.onGpu.computeBytesPerToken,
      ...(load.onGpu.computeBytesPerTokenByKv !== undefined ? { computeBytesPerTokenByKv: load.onGpu.computeBytesPerTokenByKv } : {}),
    },
    ...(fitDraft !== undefined ? { draft: fitDraft } : {}),
    ...(promptCacheExplicit === true
      ? { promptCacheMib: Math.round(load.promptCacheGib * 1024) }
      : { promptCacheMaxMib: Math.round(load.promptCacheGib * 1024) }),
    ...(projected !== undefined
      ? {
          projected: ({ backend, cacheType, placement, fitTargetMib }) =>
            backend === 'cpu'
              ? undefined
              : projected({
                  backend,
                  ...(placement !== undefined ? { placement } : {}),
                  ...(fitTargetMib !== undefined ? { fitTargetMib } : {}),
                  kv: cacheType as EngineKv,
                  ...(draft !== undefined && placement !== 'gpu-cpu' ? { draft } : {}),
                }),
        }
      : {}),
  }
}

function seatMachine(
  gpuInput: EngineLimits['gpu'] | undefined,
  cpuBytes: number,
  availableRamBytes?: number,
) {
  if (gpuInput === undefined) return localMachineFrom({ ramBytes: Math.round(cpuBytes / ENGINE_ADMISSION_SHARE), ramUsableBytes: cpuBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), gpuState: 'none' })
  const gpu =
    gpuInput.backend === 'metal'
      ? unifiedGpuOf(gpuInput.name ?? 'Metal', gpuInput.usableBytes, 'llama.cpp')
      : discreteGpuOf(
          gpuInput.backend,
          gpuInput.name ?? 'GPU',
          gpuInput.totalBytes ?? gpuInput.usableBytes,
          gpuInput.freeBytes ?? gpuInput.usableBytes,
          gpuInput.estimated === true ? 'system' : 'llama.cpp',
          {
            usableBytes: gpuInput.usableBytes,
            ...(gpuInput.estimated === true ? { estimated: true } : {}),
            ...(gpuInput.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: gpuInput.contextAllowanceBytes } : {}),
          },
        )
  return localMachineFrom({ ramBytes: Math.round(cpuBytes / ENGINE_ADMISSION_SHARE), ramUsableBytes: cpuBytes, ...(availableRamBytes !== undefined ? { availableRamBytes } : {}), gpuState: 'present', gpu })
}

export function engineDeviceBytes(load: EngineLoad, window: number, seat: EngineSeat): number {
  const machine = seat.backend === 'cpu' ? seatMachine(undefined, Number.MAX_SAFE_INTEGER) : seatMachine({ backend: seat.backend, usableBytes: Number.MAX_SAFE_INTEGER }, Number.MAX_SAFE_INTEGER)
  const res = evaluateLocalFit(machine, { ...engineFitLoad(load, window, seat.draft, [seat.kv], undefined, true), backendPolicy: seat.backend === 'cpu' ? 'cpu-only' : 'gpu-only' })
  return res.deviceNeedBytes
}

export function engineMemoryBytes(load: EngineLoad, window: number, seat: EngineSeat): number {
  const machine = seat.backend === 'cpu' ? seatMachine(undefined, Number.MAX_SAFE_INTEGER) : seatMachine({ backend: seat.backend, usableBytes: Number.MAX_SAFE_INTEGER }, Number.MAX_SAFE_INTEGER)
  const res = evaluateLocalFit(machine, { ...engineFitLoad(load, window, seat.draft, [seat.kv], undefined, true), backendPolicy: seat.backend === 'cpu' ? 'cpu-only' : 'gpu-only' })
  return res.totalMemoryBytes
}

export function placeEngine(load: EngineLoad, window: number, limits: EngineLimits): EnginePlacement {
  const draft = load.draft !== undefined && (limits.llamaBuild ?? 0) >= load.draft.sinceBuild ? load.draft : undefined
  const machine = seatMachine(limits.gpu, limits.cpuBytes, limits.availableRamBytes)
  const res = evaluateLocalFit(machine, engineFitLoad(load, window, draft, load.kvCache, limits.projected, limits.promptCacheExplicit))
  const kv = res.cacheType as EngineKv
  const seatDraft = res.placement === 'gpu' ? draft : undefined
  const said =
    res.backend === 'cpu'
      ? undefined
      : limits.projected?.({
          backend: res.backend,
          placement: res.placement,
          ...(res.fitTargetMib !== undefined ? { fitTargetMib: res.fitTargetMib } : {}),
          kv,
          ...(seatDraft !== undefined ? { draft: seatDraft } : {}),
        })
  const refused = said !== undefined && llamaProjectionRefuses(said)
  const fits = (res.verdict === 'fits' || res.verdict === 'close-apps') && !refused
  const limitBytes = res.limitBytes
  return {
    backend: res.backend,
    placement: res.placement,
    ...(res.fitTargetMib !== undefined ? { fitTargetMib: res.fitTargetMib } : {}),
    ...(res.gpuAllocatedBytes !== undefined ? { gpuAllocatedBytes: res.gpuAllocatedBytes } : {}),
    ...(res.placement === 'gpu-cpu' ? { hostMemoryBytes: res.hostBytes } : {}),
    baseMemoryBytes: res.baseMemoryBytes,
    promptCacheGib: res.promptCacheMib / 1024,
    kv,
    ...(seatDraft !== undefined ? { draft: seatDraft } : {}),
    needBytes: res.deviceNeedBytes,
    limitBytes,
    memoryBytes: res.totalMemoryBytes,
    parts: { weights: res.parts.weightsBytes + res.parts.draftBytes, cache: res.parts.cacheBytes, promptCache: res.parts.promptCacheBytes, runtime: res.parts.computeBytes },
    fits,
    ...(refused ? { refused: true as const } : {}),
    ...(res.cpuFallback ? { cpuFallback: true as const } : {}),
    ...(res.estimatedGpu === true ? { estimatedGpu: true, ...(res.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: res.contextAllowanceBytes } : {}) } : {}),
  }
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
  onGpu: { weightsBytes: 1_211 * MIB, contextBytes: 21 * MIB, computeBytes: 52 * MIB, computeBytesPerToken: 1_024 },
  kvCache: ['f16'],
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
  onGpu: { weightsBytes: 2_603 * MIB, contextBytes: 52 * MIB, computeBytes: 79 * MIB, computeBytesPerToken: 1_024 },
  kvCache: ['f16'],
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
  onGpu: { weightsBytes: 22_796 * MIB, contextBytes: 49 * MIB, computeBytes: 79 * MIB, computeBytesPerToken: 2_048 },
  kvCache: ['f16'],
  trainedMax: 262_144,
  promptCacheGib: 1,
  qualified: false,
  gguf: { repo: 'unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF', file: 'NVIDIA-Nemotron-3.5-Lightning-30B-A3B-UD-Q4_K_M.gguf', quant: 'UD-Q4_K_M', revision: 'f2d3fe3694501008786e81e5f20360cbf715496a', sha256: 'edcb5d4650796ed2fb412498de6f83b585862312c747ddb74f0ea04b22206181', bytes: 25_266_255_936 },
}

const QWEN_27B_DFLASH2 = {
  type: 'draft-dflash2',
  depth: 7,
  sinceBuild: 12_977,
  repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF',
  weightsBytes: 1_143_006_816,
  kvBytes: 41_943_040,
  gguf: { repo: 'z-lab/Qwen3.8-27B-DFlash2-GGUF', file: 'Qwen3.8-27B-DFlash2-Q4_K_M.gguf', quant: 'Q4_K_M', revision: '2d9571f8ce46e151f61c6499c99dee6079e1d610', sha256: '1a25c56858e1ebe93f2718ac1d49d1151f9323325c1bbfd6209370f4db131ebd', bytes: 1_143_006_816 },
} as const

const QWEN_27B_GGUF: EngineCheckpoint = {
  repo: 'unsloth/Qwen3.8-27B-GGUF',
  label: 'Qwen3.8 27B',
  shortName: 'qwen3.8-27b',
  family: 'qwen3_5',
  architecture: 'qwen35',
  weightsBytes: 16_564_259_744,
  downloadBytes: 16_564_259_744,
  kvBytesPerToken: 65_536,
  onGpu: { weightsBytes: 14_769 * MIB, contextBytes: 155 * MIB, computeBytes: 124 * MIB, computeBytesPerToken: 1_024, computeBytesPerTokenByKv: { q8_0: 5_120 } },
  kvCache: ['f16', 'q8_0'],
  draft: { type: 'draft-mtp', depth: 3, sinceBuild: 13_024, kvBytesPerToken: 4_096, weightsBytes: 335 * MIB, contextBytes: 14 * MIB },
  drafters: [QWEN_27B_DFLASH2],
  trainedMax: 262_144,
  promptCacheGib: 1,
  qualified: true,
  gguf: { repo: 'unsloth/Qwen3.8-27B-GGUF', file: 'Qwen3.8-27B-UD-Q4_K_M.gguf', quant: 'UD-Q4_K_M', revision: '4af51b3542f775b0a8e4b310bfb3f17e01c306c9', sha256: '1bce504dfecd84153666928a41d8a66706f0158d3a317bc5196b72819d7dc529', bytes: 16_564_259_744 },
}

export const ENGINE_CHECKPOINTS: readonly EngineCheckpoint[] = [QWEN_4B_GGUF, QWEN_2B_GGUF, QWEN_27B_GGUF, LIGHTNING_GGUF]

export function engineDrafterOf(point: EngineCheckpoint, repo: string): Extract<EngineDraft, { type: 'draft-dflash2' }> | undefined {
  return point.drafters?.find(drafter => drafter.repo.toLowerCase() === repo.toLowerCase())
}

export function engineGgufOf(repo: string): GgufSource | undefined {
  const wanted = repo.toLowerCase()
  return engineCheckpointOf(repo)?.gguf ?? ENGINE_CHECKPOINTS.flatMap(point => point.drafters ?? []).find(drafter => drafter.repo.toLowerCase() === wanted)?.gguf
}

export function engineCheckpointOf(model: string): EngineCheckpoint | undefined {
  const wanted = model.toLowerCase()
  return ENGINE_CHECKPOINTS.find(point => point.repo.toLowerCase() === wanted || point.shortName === wanted)
}

export function ggufWords(point: EngineCheckpoint): string {
  return `${point.gguf.repo} · ${point.gguf.file} (${point.gguf.quant})`
}
