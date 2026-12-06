import { totalmem } from 'node:os'
import { localWindowRungs } from '../local-server/localWindowFit.js'
import type { EngineFit, EngineLadderRung } from './contracts.js'
import { cpuModelWords } from './server/identity.js'
import { ENGINE_ADMISSION_SHARE, ENGINE_AGENT_FLOOR, ENGINE_RUNTIME_MARGIN, GIB, placeEngine, type EngineCheckpoint, type EngineGpu } from './server/models.js'

export type EngineMachine = {
  platform: NodeJS.Platform
  ramBytes: number
  usableBytes: number
  chip: string
  gpu?: EngineGpu
}

export type MachineIo = {
  platform?: NodeJS.Platform
  ramBytes?: number
  gpu?: EngineGpu
}

export function readEngineMachine(io: MachineIo = {}): EngineMachine {
  const platform = io.platform ?? process.platform
  const ramBytes = io.ramBytes ?? totalmem()
  return { platform, ramBytes, usableBytes: Math.round(ramBytes * ENGINE_ADMISSION_SHARE), chip: cpuModelWords() ?? (platform === 'darwin' ? 'this Mac' : 'this machine'), ...(io.gpu !== undefined ? { gpu: io.gpu } : {}) }
}

function gibOf(bytes: number): number {
  return bytes / GIB
}

function fitEngine(point: EngineCheckpoint, window: number, machine: EngineMachine): EngineFit {
  const placed = placeEngine(point, window, { cpuBytes: machine.usableBytes, ...(machine.gpu !== undefined ? { gpu: machine.gpu } : {}) })
  return {
    verdict: placed.fits ? 'fits' : 'too-big',
    neededGib: gibOf(placed.needBytes),
    availableGib: gibOf(placed.limitBytes),
    backend: placed.backend,
    parts: { weightsGib: gibOf(point.weightsBytes), cacheGib: gibOf(point.kvBytesPerToken * window), promptCacheGib: point.promptCacheGib, runtimeGib: gibOf(ENGINE_RUNTIME_MARGIN) },
  }
}

export function engineLadder(point: EngineCheckpoint, machine: EngineMachine): EngineLadderRung[] {
  return localWindowRungs(point.trainedMax)
    .filter(window => window <= point.trainedMax)
    .map(window => ({ window, fit: fitEngine(point, window, machine) }))
}

export function chosenEngineWindow(ladder: readonly EngineLadderRung[]): number {
  const fitting = ladder.filter(rung => rung.fit.verdict === 'fits')
  return fitting.length > 0 ? fitting[fitting.length - 1]!.window : (ladder[0]?.window ?? ENGINE_AGENT_FLOOR)
}

export function reachesAgentFloor(ladder: readonly EngineLadderRung[]): boolean {
  return ladder.some(rung => rung.window >= ENGINE_AGENT_FLOOR && rung.fit.verdict === 'fits')
}
