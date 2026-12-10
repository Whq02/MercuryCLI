import type { ChildProcess, spawn, SpawnOptions } from 'node:child_process'
import { startService } from '../../tools/engines/project-services/serviceManager.js'
import { gibWords } from '../local-server/localServerMemory.js'
import { readAvailableRamBytes, readDarwinMemoryPressure, type DarwinMemoryPressure } from './availableMemory.js'
import { freeMemoryGapWords } from './evaluate.js'
import { sizedPromptCacheMib } from './promptCache.js'
import { readStandInMachineRaw } from './standIn.js'

const LOCAL_START_GATE_BRAND: unique symbol = Symbol('local-start-gate')

export const START_REFUSED_WORDS = 'the start is refused until that much is free'
export const CRITICAL_PRESSURE_WORDS = 'macOS reports critical memory pressure right now · the start is refused until it eases'

export type LocalStartNeed = { needBytes: number; onDiscreteCard: boolean }

export type LocalStartGatePass = LocalStartNeed & {
  readonly [LOCAL_START_GATE_BRAND]: true
  readonly freeBytes?: number
  readonly promptCacheMib: number
  readonly darwinPressure?: DarwinMemoryPressure
}

type LocalStartGateRefusal = { readonly ok: false; readonly needBytes: number; readonly darwinPressure?: DarwinMemoryPressure; readonly sentence: string } & (
  | { readonly reason: 'critical-pressure' }
  | { readonly reason: 'free-memory'; readonly freeBytes: number }
)

export type LocalStartGateVerdict = { readonly ok: true; readonly pass: LocalStartGatePass } | LocalStartGateRefusal

type LocalStartGateInput = LocalStartNeed & {
  platform: NodeJS.Platform
  availableRamBytes?: number
  promptCache?: { maxMib: number; hardwareRoomBytes?: number }
}

export function localStartShort(need: LocalStartNeed, freeBytes: number): boolean {
  return !need.onDiscreteCard && freeBytes < need.needBytes
}

function freeMemoryRefusalWords(needBytes: number, freeBytes: number, platform: NodeJS.Platform): string {
  return `${gibWords(needBytes)} needed · ${gibWords(freeBytes)} free on ${platform === 'darwin' ? 'this Mac' : 'this machine'} · ${freeMemoryGapWords(needBytes, freeBytes)} · ${START_REFUSED_WORDS}`
}

export async function admitLocalEngineStart(input: LocalStartGateInput): Promise<LocalStartGateVerdict> {
  const platform = readStandInMachineRaw()?.platform ?? input.platform
  const darwinPressure = platform === 'darwin' ? await readDarwinMemoryPressure() : undefined
  const pressure = darwinPressure !== undefined ? { darwinPressure } : {}
  if (darwinPressure === 'critical') return { ok: false, reason: 'critical-pressure', needBytes: input.needBytes, ...pressure, sentence: CRITICAL_PRESSURE_WORDS }
  const freeBytes = input.availableRamBytes ?? (input.onDiscreteCard && input.promptCache === undefined ? undefined : await readAvailableRamBytes({ platform }))
  if (freeBytes !== undefined && localStartShort(input, freeBytes)) {
    return { ok: false, reason: 'free-memory', needBytes: input.needBytes, freeBytes, ...pressure, sentence: freeMemoryRefusalWords(input.needBytes, freeBytes, platform) }
  }
  const freeRoomBytes = freeBytes === undefined ? 0 : input.onDiscreteCard ? freeBytes : freeBytes - input.needBytes
  const promptCacheMib = input.promptCache === undefined ? 0 : sizedPromptCacheMib(Math.min(freeRoomBytes, input.promptCache.hardwareRoomBytes ?? freeRoomBytes), input.promptCache.maxMib)
  return {
    ok: true,
    pass: {
      [LOCAL_START_GATE_BRAND]: true,
      needBytes: input.needBytes,
      onDiscreteCard: input.onDiscreteCard,
      ...(freeBytes !== undefined ? { freeBytes } : {}),
      promptCacheMib,
      ...pressure,
    },
  }
}

function admitted(gate: LocalStartGatePass): void {
  if (gate[LOCAL_START_GATE_BRAND] !== true) throw new Error('A local engine starts only with a verdict of admitLocalEngineStart.')
}

export function startLocalEngineService(gate: LocalStartGatePass, start: Parameters<typeof startService>[0]): ReturnType<typeof startService> {
  admitted(gate)
  return startService(start)
}

export function spawnLocalEngineProcess(gate: LocalStartGatePass, launch: typeof spawn, command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  admitted(gate)
  return launch(command, [...args], options)
}
