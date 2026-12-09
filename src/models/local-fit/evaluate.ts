import { gibWords, kvCacheBytes, KV_CACHE_DEFAULT_TYPE, type KvGeometry } from '../local-server/localServerMemory.js'
import { llamaCardKeptBytes, type LlamaProjection } from '../local-engine/server/projection.js'
import { LOCAL_FIT_CPU_RUNTIME_BYTES, LOCAL_FIT_EXTERNAL_MARGIN_BYTES, LOCAL_FIT_METAL_TARGET_BYTES, type LocalBackend, type LocalMachine } from './machine.js'
import { sizedPromptCacheMib } from './promptCache.js'

const MIB = 1024 ** 2

const KV_SHARE: Readonly<Record<string, number>> = {
  f32: 2,
  f16: 1,
  bf16: 1,
  q8_0: 17 / 32,
  q4_0: 9 / 32,
  q4_1: 10 / 32,
  q5_0: 11 / 32,
  q5_1: 12 / 32,
  iq4_nl: 9 / 32,
}

export type LocalFitVerdict = 'fits' | 'close-apps' | 'does-not-fit' | 'unknown'
export type LocalFitSource = 'projection' | 'measured' | 'estimate'
export type LocalFitBackendPolicy = 'gpu-preferred' | 'gpu-only' | 'cpu-only'
export type LocalPlacement = 'gpu' | 'gpu-cpu' | 'cpu'

export const LOCAL_FIT_PARTIAL_MIN_SHARE = 0.5
const LOCAL_FIT_PARTIAL_MIN_VRAM_BYTES = 256 * MIB

export type LocalFitKv = { geometry: KvGeometry } | { bytesPerToken: number }

export type LocalFitMeasured = {
  bytes: number
  window: number
  slots?: number
}

export type LocalFitLoad = {
  name?: string
  weightsBytes: number
  kv?: LocalFitKv
  window: number
  slots?: number
  cacheTypes?: readonly string[]
  gpu?: {
    weightsBytes: number
    contextBytes?: number
    computeBytes?: number
    computeBytesPerToken?: number
    computeBytesPerTokenByKv?: Readonly<Record<string, number>>
    hostBytes?: number
  }
  projector?: { bytes: number; offload: 'gpu' | 'cpu' }
  draft?: {
    weightsBytes: number
    contextBytes?: number
    kvBytesPerToken?: number
    kvBytes?: number
    extraCompute?: boolean
  }
  promptCacheMib?: number
  promptCacheMaxMib?: number
  externalMargin?: boolean
  measured?: LocalFitMeasured
  projected?: (seat: { backend: LocalBackend; cacheType: string; placement?: LocalPlacement; fitTargetMib?: number }) => LlamaProjection | undefined
  reserved?: { gpuBytes?: number; ramBytes?: number }
  backendPolicy?: LocalFitBackendPolicy
  requireGpuRead?: boolean
}

export type LocalFitParts = {
  weightsBytes: number
  cacheBytes: number
  promptCacheBytes: number
  computeBytes: number
  projectorBytes: number
  draftBytes: number
}

export type LocalFitResult = {
  verdict: LocalFitVerdict
  reason?: string
  backend: LocalBackend
  placement: LocalPlacement
  cpuFallback: boolean
  fitTargetMib?: number
  gpuAllocatedBytes?: number
  cacheType: string
  window: number
  deviceNeedBytes: number
  deviceAllocatedBytes: number
  hostBytes: number
  promptCacheMib: number
  promptCacheBytes: number
  baseMemoryBytes: number
  totalMemoryBytes: number
  limitBytes: number
  freeBytes?: number
  headroomBytes: number
  source: LocalFitSource
  estimatedGpu?: boolean
  contextAllowanceBytes?: number
  parts: LocalFitParts
  figure: string
  words: string
}

function kvShareOf(cacheType: string): number {
  return KV_SHARE[cacheType.toLowerCase()] ?? 1
}

function computeKvBytes(kv: LocalFitKv, window: number, slots: number, cacheType: string): number {
  if ('geometry' in kv) return kvCacheBytes(kv.geometry, window, slots, cacheType)
  return Math.round(kv.bytesPerToken * window * kvShareOf(cacheType) * Math.max(1, slots))
}

export function freeMemoryGapWords(needBytes: number, freeBytes: number): string {
  return `free ${gibWords(Math.max(0, needBytes - freeBytes))} more`
}

function formatFitWords(result: Omit<LocalFitResult, 'figure' | 'words'>, name?: string): { figure: string; words: string } {
  const figure = gibWords(result.totalMemoryBytes)
  const prefix = name ? `${name} ` : ''
  const cpuSuffix =
    result.placement === 'gpu-cpu'
      ? result.gpuAllocatedBytes !== undefined
        ? ` (GPU + CPU · ${gibWords(result.gpuAllocatedBytes)} on the card)`
        : ' (GPU + CPU)'
      : result.cpuFallback
        ? ' (on the CPU, slow)'
        : result.backend === 'cpu'
          ? ' (on the CPU)'
          : ''
  const estimateSuffix = result.source === 'estimate' && result.headroomBytes === 0 && result.parts.computeBytes === LOCAL_FIT_EXTERNAL_MARGIN_BYTES ? ' · estimate' : ''
  if (result.verdict === 'unknown') {
    return { figure: '', words: `${prefix}cannot be sized: ${result.reason ?? 'machine or model facts missing'}` }
  }
  if (result.verdict === 'does-not-fit') {
    return { figure, words: `${prefix}needs ${gibWords(result.deviceNeedBytes)} of ${gibWords(result.limitBytes)} usable — does not fit` }
  }
  if (result.verdict === 'close-apps') {
    const freeWords = result.freeBytes !== undefined ? `${gibWords(result.freeBytes)} free now (${freeMemoryGapWords(result.baseMemoryBytes, result.freeBytes)})` : 'not enough free memory now'
    return { figure, words: `${prefix}needs ${gibWords(result.baseMemoryBytes)} · ${freeWords} — fits with other apps closed${cpuSuffix}` }
  }
  return { figure, words: `${prefix}needs ${figure} of ${gibWords(result.limitBytes)} usable${cpuSuffix}${estimateSuffix}` }
}

function measuredResidentOf(load: LocalFitLoad, kv: LocalFitKv, slots: number, cacheType: string): number | undefined {
  const measured = load.measured
  if (measured === undefined) return undefined
  const measuredSlots = Math.max(1, Math.floor(measured.slots ?? slots))
  const cacheAt = computeKvBytes(kv, measured.window, measuredSlots, cacheType)
  if (measured.bytes <= cacheAt) return undefined
  return measured.bytes - cacheAt
}

function seatRank(candidate: Omit<LocalFitResult, 'figure' | 'words'>): number {
  if (candidate.verdict === 'fits' && candidate.placement === 'gpu') return 6
  if (candidate.verdict === 'close-apps' && candidate.placement === 'gpu') return 5
  if (candidate.verdict === 'fits' && candidate.placement === 'gpu-cpu') return 4
  if (candidate.verdict === 'close-apps' && candidate.placement === 'gpu-cpu') return 3
  if (candidate.verdict === 'fits' && candidate.placement === 'cpu') return 2
  if (candidate.verdict === 'close-apps' && candidate.placement === 'cpu') return 1
  return 0
}

export function evaluateLocalFit(machine: LocalMachine, load: LocalFitLoad): LocalFitResult {
  const slots = Math.max(1, Math.floor(load.slots ?? 1))
  const cacheTypes = load.cacheTypes !== undefined && load.cacheTypes.length > 0 ? load.cacheTypes : [KV_CACHE_DEFAULT_TYPE]
  const policy = load.backendPolicy ?? 'gpu-preferred'
  const emptyParts: LocalFitParts = { weightsBytes: load.weightsBytes, cacheBytes: 0, promptCacheBytes: 0, computeBytes: 0, projectorBytes: load.projector?.bytes ?? 0, draftBytes: load.draft?.weightsBytes ?? 0 }

  if (load.kv === undefined) {
    const base: Omit<LocalFitResult, 'figure' | 'words'> = {
      verdict: 'unknown',
      reason: 'no KV cache geometry read',
      backend: machine.gpu?.backend ?? 'cpu',
      placement: machine.gpu !== undefined ? 'gpu' : 'cpu',
      cpuFallback: false,
      cacheType: cacheTypes[0]!,
      window: load.window,
      deviceNeedBytes: 0,
      deviceAllocatedBytes: 0,
      hostBytes: 0,
      promptCacheMib: 0,
      promptCacheBytes: 0,
      baseMemoryBytes: 0,
      totalMemoryBytes: 0,
      limitBytes: machine.gpu?.usableBytes ?? machine.ramUsableBytes,
      headroomBytes: 0,
      source: 'estimate',
      parts: emptyParts,
    }
    return { ...base, ...formatFitWords(base, load.name) }
  }

  if (load.requireGpuRead === true && machine.gpuState === 'unreadable') {
    const base: Omit<LocalFitResult, 'figure' | 'words'> = {
      verdict: 'unknown',
      reason: 'GPU memory could not be read',
      backend: 'cpu',
      placement: 'cpu',
      cpuFallback: false,
      cacheType: cacheTypes[0]!,
      window: load.window,
      deviceNeedBytes: 0,
      deviceAllocatedBytes: 0,
      hostBytes: 0,
      promptCacheMib: 0,
      promptCacheBytes: 0,
      baseMemoryBytes: 0,
      totalMemoryBytes: 0,
      limitBytes: machine.ramUsableBytes,
      ...(machine.availableRamBytes !== undefined ? { freeBytes: machine.availableRamBytes } : {}),
      headroomBytes: 0,
      source: 'estimate',
      parts: emptyParts,
    }
    return { ...base, ...formatFitWords(base, load.name) }
  }

  const kv = load.kv
  const reservedGpu = Math.max(0, load.reserved?.gpuBytes ?? 0)
  const reservedRam = Math.max(0, load.reserved?.ramBytes ?? 0)
  const backends: Array<{ backend: LocalBackend; cpuFallback: boolean }> = []
  if (machine.gpu !== undefined && policy !== 'cpu-only') {
    backends.push({ backend: machine.gpu.backend, cpuFallback: false })
  }
  if (policy !== 'gpu-only' && (machine.gpu === undefined || machine.gpu.kind === 'discrete' || policy === 'cpu-only')) {
    backends.push({ backend: 'cpu', cpuFallback: machine.gpu !== undefined && policy !== 'cpu-only' })
  }
  if (backends.length === 0) {
    backends.push({ backend: 'cpu', cpuFallback: false })
  }

  const candidates: Array<Omit<LocalFitResult, 'figure' | 'words'>> = []

  for (const { backend, cpuFallback } of backends) {
    for (const rawCacheType of cacheTypes) {
      const cacheType = rawCacheType.toLowerCase()
      const baseKvBytes = computeKvBytes(kv, load.window, slots, cacheType)
      const draftKvBytes = load.draft !== undefined ? Math.round((load.draft.kvBytesPerToken ?? 0) * load.window * kvShareOf(cacheType) * slots) + (load.draft.kvBytes ?? 0) : 0
      const cacheBytes = baseKvBytes + draftKvBytes
      const projectorBytes = load.projector?.bytes ?? 0
      const draftWeightsBytes = load.draft?.weightsBytes ?? 0

      if (backend !== 'cpu' && machine.gpu !== undefined) {
        const gpu = machine.gpu
        const resident = measuredResidentOf(load, kv, slots, cacheType)
        const gpuWeights = (resident ?? load.gpu?.weightsBytes ?? load.weightsBytes) + draftWeightsBytes + (load.projector?.offload === 'gpu' ? projectorBytes : 0)
        const gpuContext = (load.gpu?.contextBytes ?? 0) + (load.draft?.contextBytes ?? 0) + cacheBytes
        const computePerToken = load.gpu?.computeBytesPerTokenByKv?.[cacheType] ?? load.gpu?.computeBytesPerToken ?? 0
        const rawCompute = (load.gpu?.computeBytes ?? 0) + computePerToken * load.window
        const computeBytes = resident !== undefined ? 0 : rawCompute * (load.draft?.extraCompute ? 2 : 1) + (load.externalMargin === true ? LOCAL_FIT_EXTERNAL_MARGIN_BYTES : 0)
        const hostBytes = (load.gpu?.hostBytes ?? 0) + (load.projector?.offload === 'cpu' ? projectorBytes : 0)
        const projection = load.projected?.({ backend, cacheType })

        let source: LocalFitSource
        let deviceAllocatedBytes: number
        let headroomBytes: number
        let limitBytes: number
        let freeDeviceBytes: number
        let hardwareFits: boolean
        let freeDeviceFits: boolean

        if (projection !== undefined) {
          source = 'projection'
          deviceAllocatedBytes = projection.projectedBytes
          headroomBytes = gpu.kind === 'unified' ? projection.targetBytes : Math.max(0, projection.targetBytes - LOCAL_FIT_METAL_TARGET_BYTES) + llamaCardKeptBytes(projection.totalBytes)
          if (gpu.kind === 'unified') {
            limitBytes = Math.max(0, projection.totalBytes - reservedGpu)
            freeDeviceBytes = Math.max(0, projection.freeBytes - reservedGpu)
            hardwareFits = deviceAllocatedBytes + headroomBytes <= limitBytes
            freeDeviceFits = projection.meetsTarget && deviceAllocatedBytes + headroomBytes <= freeDeviceBytes
          } else {
            limitBytes = Math.max(0, Math.min(projection.totalBytes, projection.freeBytes) - headroomBytes - reservedGpu)
            freeDeviceBytes = limitBytes
            hardwareFits = deviceAllocatedBytes <= limitBytes
            freeDeviceFits = true
          }
        } else if (resident !== undefined) {
          source = 'measured'
          deviceAllocatedBytes = resident + cacheBytes
          headroomBytes = 0
          limitBytes = Math.max(0, gpu.usableBytes - reservedGpu)
          freeDeviceBytes = limitBytes
          hardwareFits = deviceAllocatedBytes <= limitBytes
          freeDeviceFits = true
        } else {
          source = 'estimate'
          deviceAllocatedBytes = gpuWeights + gpuContext + computeBytes
          if (gpu.kind === 'unified') {
            headroomBytes = load.externalMargin === true ? 0 : gpu.reserveBytes
            limitBytes = Math.max(0, (load.externalMargin === true ? gpu.usableBytes : gpu.totalBytes) - reservedGpu)
            freeDeviceBytes = Math.max(0, gpu.freeBytes - reservedGpu)
            hardwareFits = deviceAllocatedBytes + headroomBytes <= limitBytes
            freeDeviceFits = true
          } else {
            headroomBytes = 0
            limitBytes = Math.max(0, gpu.usableBytes - reservedGpu)
            freeDeviceBytes = limitBytes
            hardwareFits = deviceAllocatedBytes <= limitBytes
            freeDeviceFits = true
          }
        }

        const deviceNeedBytes = gpu.kind === 'unified' ? deviceAllocatedBytes + headroomBytes : deviceAllocatedBytes
        const availableRam = machine.availableRamBytes !== undefined ? Math.max(0, machine.availableRamBytes - reservedRam) : undefined
        const baseUnifiedBytes = deviceAllocatedBytes + hostBytes
        const ramUsableLeft = Math.max(0, machine.ramUsableBytes - reservedRam - hostBytes)
        const cacheHeadroom =
          gpu.kind === 'unified'
            ? availableRam !== undefined
              ? Math.min(limitBytes - deviceNeedBytes, availableRam - baseUnifiedBytes)
              : limitBytes - deviceNeedBytes
            : availableRam !== undefined
              ? Math.min(ramUsableLeft, availableRam - hostBytes)
              : ramUsableLeft
        const promptCacheMib =
          load.promptCacheMib !== undefined
            ? load.promptCacheMib
            : load.promptCacheMaxMib !== undefined && load.promptCacheMaxMib > 0
              ? sizedPromptCacheMib(cacheHeadroom, load.promptCacheMaxMib)
              : 0
        const promptCacheBytes = promptCacheMib * MIB
        const optionalCache = load.promptCacheMib === undefined && load.promptCacheMaxMib !== undefined
        const baseMemoryBytes = gpu.kind === 'unified' ? baseUnifiedBytes : deviceAllocatedBytes
        const totalMemoryBytes = gpu.kind === 'unified' ? baseUnifiedBytes + promptCacheBytes : deviceAllocatedBytes
        const hostRamNeed = hostBytes + (optionalCache ? 0 : promptCacheBytes)
        const hostFits = gpu.kind === 'unified' ? true : hostBytes + promptCacheBytes <= Math.max(0, machine.ramUsableBytes - reservedRam)
        const unifiedGateNeed = optionalCache ? baseUnifiedBytes : totalMemoryBytes
        const freeRamFits = availableRam === undefined ? true : gpu.kind === 'unified' ? availableRam >= unifiedGateNeed : availableRam >= hostRamNeed
        const verdict: LocalFitVerdict = !hardwareFits || !hostFits ? 'does-not-fit' : !freeDeviceFits || !freeRamFits ? 'close-apps' : 'fits'
        const freeBytes = gpu.kind === 'discrete' ? limitBytes : availableRam

        candidates.push({
          verdict,
          backend,
          placement: 'gpu',
          cpuFallback: false,
          cacheType,
          window: load.window,
          deviceNeedBytes,
          deviceAllocatedBytes,
          hostBytes,
          promptCacheMib,
          promptCacheBytes,
          baseMemoryBytes,
          totalMemoryBytes,
          limitBytes,
          ...(freeBytes !== undefined ? { freeBytes } : {}),
          headroomBytes,
          source,
          ...(gpu.estimated === true ? { estimatedGpu: true, ...(gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: gpu.contextAllowanceBytes } : {}) } : {}),
          parts: {
            weightsBytes: load.gpu?.weightsBytes ?? load.weightsBytes,
            cacheBytes: gpuContext,
            promptCacheBytes,
            computeBytes,
            projectorBytes,
            draftBytes: draftWeightsBytes,
          },
        })

        if (gpu.kind === 'discrete' && !hardwareFits && policy !== 'gpu-only' && policy !== 'cpu-only') {
          const partialLimit = Math.max(0, gpu.usableBytes - reservedGpu)
          const partialFitTargetMib = Math.max(1, Math.round(gpu.reserveBytes / MIB))
          const eligible = partialLimit >= LOCAL_FIT_PARTIAL_MIN_VRAM_BYTES && deviceAllocatedBytes > 0 && partialLimit >= deviceAllocatedBytes * LOCAL_FIT_PARTIAL_MIN_SHARE
          if (eligible) {
            const partialProj = load.projected?.({ backend, cacheType, placement: 'gpu-cpu', fitTargetMib: partialFitTargetMib })
            const partialRefused =
              partialProj !== undefined &&
              (!partialProj.meetsTarget || partialProj.projectedBytes <= 0 || partialProj.projectedBytes + llamaCardKeptBytes(partialProj.totalBytes) > Math.min(partialProj.totalBytes, partialProj.freeBytes) - reservedGpu)
            if (!partialRefused) {
              const gpuPartBytes = partialProj !== undefined ? partialProj.projectedBytes : partialLimit
              const fullCpuNeed = (load.weightsBytes + draftWeightsBytes + projectorBytes) + cacheBytes
              const spilloverBytes = Math.max(0, fullCpuNeed - gpuPartBytes)
              const partialComputeBytes = load.externalMargin === true ? LOCAL_FIT_EXTERNAL_MARGIN_BYTES : LOCAL_FIT_CPU_RUNTIME_BYTES
              const ramLimit = Math.max(0, machine.ramUsableBytes - reservedRam)
              const partialBaseRam = spilloverBytes + hostBytes + partialComputeBytes
              const partialOptionalCache = load.promptCacheMib === undefined && load.promptCacheMaxMib !== undefined
              const partialCacheHeadroom = availableRam !== undefined ? Math.min(ramLimit - partialBaseRam, availableRam - partialBaseRam) : ramLimit - partialBaseRam
              const partialPromptCacheMib =
                load.promptCacheMib !== undefined
                  ? load.promptCacheMib
                  : load.promptCacheMaxMib !== undefined && load.promptCacheMaxMib > 0
                    ? sizedPromptCacheMib(partialCacheHeadroom, load.promptCacheMaxMib)
                    : 0
              const partialPromptCacheBytes = partialPromptCacheMib * MIB
              const partialHostRam = partialBaseRam + partialPromptCacheBytes
              const partialRamFits = partialHostRam <= ramLimit
              const partialGateRam = partialOptionalCache ? partialBaseRam : partialHostRam
              const partialFreeRamFits = availableRam === undefined || availableRam >= partialGateRam
              const partialVerdict: LocalFitVerdict = !partialRamFits ? 'does-not-fit' : !partialFreeRamFits ? 'close-apps' : 'fits'
              candidates.push({
                verdict: partialVerdict,
                backend,
                placement: 'gpu-cpu',
                cpuFallback: false,
                fitTargetMib: partialFitTargetMib,
                ...(partialProj !== undefined ? { gpuAllocatedBytes: partialProj.projectedBytes } : {}),
                cacheType,
                window: load.window,
                deviceNeedBytes: gpuPartBytes,
                deviceAllocatedBytes: gpuPartBytes,
                hostBytes: partialHostRam,
                promptCacheMib: partialPromptCacheMib,
                promptCacheBytes: partialPromptCacheBytes,
                baseMemoryBytes: partialBaseRam,
                totalMemoryBytes: gpuPartBytes + partialHostRam,
                limitBytes: ramLimit,
                ...(availableRam !== undefined ? { freeBytes: availableRam } : {}),
                headroomBytes: gpu.reserveBytes,
                source: partialProj !== undefined ? 'projection' : 'estimate',
                ...(gpu.estimated === true ? { estimatedGpu: true, ...(gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: gpu.contextAllowanceBytes } : {}) } : {}),
                parts: {
                  weightsBytes: load.weightsBytes,
                  cacheBytes,
                  promptCacheBytes: partialPromptCacheBytes,
                  computeBytes: partialComputeBytes,
                  projectorBytes,
                  draftBytes: draftWeightsBytes,
                },
              })
            }
          }
        }
      } else {
        const resident = measuredResidentOf(load, kv, slots, cacheType)
        const source: LocalFitSource = resident !== undefined ? 'measured' : 'estimate'
        const cpuWeights = (resident ?? load.weightsBytes) + draftWeightsBytes + projectorBytes
        const computeBytes = resident !== undefined ? 0 : load.externalMargin === true ? LOCAL_FIT_EXTERNAL_MARGIN_BYTES : LOCAL_FIT_CPU_RUNTIME_BYTES
        const limitBytes = Math.max(0, machine.ramUsableBytes - reservedRam)
        const modelNeed = cpuWeights + cacheBytes + computeBytes
        const availableRam = machine.availableRamBytes !== undefined ? Math.max(0, machine.availableRamBytes - reservedRam) : undefined
        const cpuOptionalCache = load.promptCacheMib === undefined && load.promptCacheMaxMib !== undefined
        const cpuCacheHeadroom = availableRam !== undefined ? Math.min(limitBytes - modelNeed, availableRam - modelNeed) : limitBytes - modelNeed
        const promptCacheMib =
          load.promptCacheMib !== undefined
            ? load.promptCacheMib
            : load.promptCacheMaxMib !== undefined && load.promptCacheMaxMib > 0
              ? sizedPromptCacheMib(cpuCacheHeadroom, load.promptCacheMaxMib)
              : 0
        const promptCacheBytes = promptCacheMib * MIB
        const totalMemoryBytes = modelNeed + promptCacheBytes
        const hardwareFits = totalMemoryBytes <= limitBytes
        const cpuGateNeed = cpuOptionalCache ? modelNeed : totalMemoryBytes
        const freeRamFits = availableRam === undefined || availableRam >= cpuGateNeed
        const verdict: LocalFitVerdict = !hardwareFits ? 'does-not-fit' : !freeRamFits ? 'close-apps' : 'fits'

        candidates.push({
          verdict,
          backend: 'cpu',
          placement: 'cpu',
          cpuFallback,
          cacheType,
          window: load.window,
          deviceNeedBytes: totalMemoryBytes,
          deviceAllocatedBytes: totalMemoryBytes,
          hostBytes: 0,
          promptCacheMib,
          promptCacheBytes,
          baseMemoryBytes: modelNeed,
          totalMemoryBytes,
          limitBytes,
          ...(availableRam !== undefined ? { freeBytes: availableRam } : {}),
          headroomBytes: 0,
          source,
          parts: {
            weightsBytes: load.weightsBytes,
            cacheBytes,
            promptCacheBytes,
            computeBytes,
            projectorBytes,
            draftBytes: draftWeightsBytes,
          },
        })
      }
    }
  }

  let best = candidates[0]!
  for (const candidate of candidates.slice(1)) {
    const rCand = seatRank(candidate)
    const rBest = seatRank(best)
    if (rCand > rBest) {
      best = candidate
    } else if (rCand === 0 && rBest === 0 && candidate.limitBytes - candidate.deviceNeedBytes > best.limitBytes - best.deviceNeedBytes) {
      best = candidate
    }
  }
  return { ...best, ...formatFitWords(best, load.name) }
}
