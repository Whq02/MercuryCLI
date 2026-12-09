import { localMachineFrom } from '../local-fit/index.js'
import { localWindowRungs } from '../local-server/localWindowFit.js'
import type { EngineFit, EngineLadderRung } from './contracts.js'
import { ENGINE_AGENT_FLOOR, GIB, onCard, placeEngine, type EngineBackend, type EngineCheckpoint, type EngineGpu, type EngineSeat } from './server/models.js'
import type { LlamaProjection } from './server/projection.js'

export type EngineVerdicts = (point: EngineCheckpoint, window: number, name?: string) => (seat: EngineSeat) => LlamaProjection | undefined

export type EngineMachine = {
  platform: NodeJS.Platform
  ramBytes: number
  usableBytes: number
  chip: string
  gpu?: EngineGpu
  llamaBuild?: number
  verdicts?: EngineVerdicts
  freeBytes?: number
}

export type MachineIo = {
  platform?: NodeJS.Platform
  ramBytes?: number
  gpu?: EngineGpu
  llamaBuild?: number
}

export function readEngineMachine(io: MachineIo = {}): EngineMachine {
  const base = localMachineFrom({ ...(io.platform !== undefined ? { platform: io.platform } : {}), ...(io.ramBytes !== undefined ? { ramBytes: io.ramBytes } : {}), ...(io.gpu !== undefined ? { gpu: io.gpu } : {}) })
  const gpu: EngineGpu | undefined =
    io.gpu ??
    (base.gpu !== undefined
      ? {
          backend: base.gpu.backend,
          name: base.gpu.name,
          totalBytes: base.gpu.totalBytes,
          usableBytes: base.gpu.usableBytes,
          freeBytes: base.gpu.freeBytes,
          ...(base.gpu.estimated === true ? { estimated: true, ...(base.gpu.contextAllowanceBytes !== undefined ? { contextAllowanceBytes: base.gpu.contextAllowanceBytes } : {}) } : {}),
        }
      : undefined)
  return {
    platform: base.platform,
    ramBytes: base.ramBytes,
    usableBytes: base.ramUsableBytes,
    chip: base.chip,
    ...(gpu !== undefined ? { gpu } : {}),
    ...(base.availableRamBytes !== undefined ? { freeBytes: base.availableRamBytes } : {}),
    ...(io.llamaBuild !== undefined ? { llamaBuild: io.llamaBuild } : {}),
  }
}

function gibOf(bytes: number): number {
  return bytes / GIB
}

export function engineLimits(machine: Pick<EngineMachine, 'usableBytes' | 'gpu' | 'llamaBuild' | 'verdicts' | 'freeBytes'>, line?: { point: EngineCheckpoint; window: number; name?: string }): Parameters<typeof placeEngine>[2] {
  const projected = line === undefined ? undefined : machine.verdicts?.(line.point, line.window, line.name)
  return {
    cpuBytes: machine.usableBytes,
    ...(machine.freeBytes !== undefined ? { availableRamBytes: machine.freeBytes } : {}),
    ...(machine.gpu !== undefined ? { gpu: machine.gpu } : {}),
    ...(machine.llamaBuild !== undefined ? { llamaBuild: machine.llamaBuild } : {}),
    ...(projected !== undefined ? { projected } : {}),
  }
}

export function engineStartTight(placed: { fits: boolean; backend: EngineBackend; placement?: string; memoryBytes: number; baseMemoryBytes?: number; hostMemoryBytes?: number }, freeBytes: number): boolean {
  if (placed.fits && onCard(placed.backend) && placed.placement !== 'gpu-cpu') return false
  const need = placed.baseMemoryBytes ?? (placed.placement === 'gpu-cpu' ? (placed.hostMemoryBytes ?? placed.memoryBytes) : placed.memoryBytes)
  return freeBytes < need
}

function fitEngine(point: EngineCheckpoint, window: number, machine: EngineMachine): EngineFit {
  const placed = placeEngine(point, window, engineLimits(machine, { point, window }))
  return {
    ...(machine.freeBytes !== undefined && engineStartTight(placed, machine.freeBytes) ? { tight: true as const } : {}),
    ...(placed.cpuFallback === true ? { cpuFallback: true as const } : {}),
    ...(placed.estimatedGpu === true ? { estimatedGpu: true as const, ...(placed.contextAllowanceBytes !== undefined ? { contextAllowanceMib: Math.round(placed.contextAllowanceBytes / (1024 ** 2)) } : {}) } : {}),
    verdict: placed.fits ? 'fits' : 'too-big',
    neededGib: gibOf(placed.needBytes),
    availableGib: gibOf(placed.limitBytes),
    memoryGib: gibOf(placed.memoryBytes),
    baseMemoryGib: gibOf(placed.baseMemoryBytes),
    promptCacheGib: placed.promptCacheGib,
    backend: placed.backend,
    placement: placed.placement,
    ...(placed.fitTargetMib !== undefined ? { fitTargetMib: placed.fitTargetMib } : {}),
    ...(placed.gpuAllocatedBytes !== undefined ? { gpuAllocatedGib: gibOf(placed.gpuAllocatedBytes) } : {}),
    kv: placed.kv,
    parts: { weightsGib: gibOf(placed.parts.weights), cacheGib: gibOf(placed.parts.cache), promptCacheGib: gibOf(placed.parts.promptCache), runtimeGib: gibOf(placed.parts.runtime) },
  }
}

export function engineLadder(point: EngineCheckpoint, machine: EngineMachine): EngineLadderRung[] {
  return localWindowRungs(point.trainedMax)
    .filter(window => window <= point.trainedMax)
    .map(window => ({ window, fit: fitEngine(point, window, machine) }))
}

export function chosenEngineWindow(ladder: readonly EngineLadderRung[]): number {
  const fitting = ladder.filter(rung => rung.fit.verdict === 'fits')
  const starting = fitting.filter(rung => rung.fit.tight !== true)
  const onGpuWhole = starting.filter(rung => rung.fit.placement === 'gpu')
  const onGpuPartial = starting.filter(rung => rung.fit.placement === 'gpu-cpu')
  const fittingWhole = fitting.filter(rung => rung.fit.placement === 'gpu')
  const fittingPartial = fitting.filter(rung => rung.fit.placement === 'gpu-cpu')
  return onGpuWhole.at(-1)?.window ?? onGpuPartial.at(-1)?.window ?? starting.at(-1)?.window ?? fittingWhole.at(-1)?.window ?? fittingPartial.at(-1)?.window ?? fitting.at(-1)?.window ?? ladder[0]?.window ?? ENGINE_AGENT_FLOOR
}

export function reachesAgentFloor(ladder: readonly EngineLadderRung[]): boolean {
  return ladder.some(rung => rung.window >= ENGINE_AGENT_FLOOR && rung.fit.verdict === 'fits')
}
