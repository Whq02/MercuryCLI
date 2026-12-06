import { totalmem } from 'node:os'
import { localWindowRungs } from '../local-server/localWindowFit.js'
import type { EngineFit, EngineLadderRung } from './contracts.js'
import { cpuModelWords } from './server/identity.js'
import { ENGINE_ADMISSION_SHARE, ENGINE_AGENT_FLOOR, GIB, placeEngine, type EngineCheckpoint, type EngineGpu } from './server/models.js'

export type EngineMachine = {
  platform: NodeJS.Platform
  ramBytes: number
  usableBytes: number
  chip: string
  gpu?: EngineGpu
  llamaBuild?: number
}

export type MachineIo = {
  platform?: NodeJS.Platform
  ramBytes?: number
  gpu?: EngineGpu
  llamaBuild?: number
}

export function readEngineMachine(io: MachineIo = {}): EngineMachine {
  const platform = io.platform ?? process.platform
  const ramBytes = io.ramBytes ?? totalmem()
  return { platform, ramBytes, usableBytes: Math.round(ramBytes * ENGINE_ADMISSION_SHARE), chip: cpuModelWords() ?? (platform === 'darwin' ? 'this Mac' : 'this machine'), ...(io.gpu !== undefined ? { gpu: io.gpu } : {}), ...(io.llamaBuild !== undefined ? { llamaBuild: io.llamaBuild } : {}) }
}

function gibOf(bytes: number): number {
  return bytes / GIB
}

export function engineLimits(machine: Pick<EngineMachine, 'usableBytes' | 'gpu' | 'llamaBuild'>): { cpuBytes: number; gpu?: EngineGpu; llamaBuild?: number } {
  return { cpuBytes: machine.usableBytes, ...(machine.gpu !== undefined ? { gpu: machine.gpu } : {}), ...(machine.llamaBuild !== undefined ? { llamaBuild: machine.llamaBuild } : {}) }
}

function fitEngine(point: EngineCheckpoint, window: number, machine: EngineMachine): EngineFit {
  const placed = placeEngine(point, window, engineLimits(machine))
  return {
    verdict: placed.fits ? 'fits' : 'too-big',
    neededGib: gibOf(placed.needBytes),
    availableGib: gibOf(placed.limitBytes),
    backend: placed.backend,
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
  return fitting.length > 0 ? fitting[fitting.length - 1]!.window : (ladder[0]?.window ?? ENGINE_AGENT_FLOOR)
}

export function reachesAgentFloor(ladder: readonly EngineLadderRung[]): boolean {
  return ladder.some(rung => rung.window >= ENGINE_AGENT_FLOOR && rung.fit.verdict === 'fits')
}
