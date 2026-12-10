import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { startService } from '../../tools/engines/project-services/serviceManager.js'
import { gibWords } from '../local-server/localServerMemory.js'
import { readAvailableRamBytes, runProbeOutput } from './availableMemory.js'
import { freeMemoryGapWords } from './evaluate.js'
import { sizedPromptCacheMib } from './promptCache.js'
import { readStandInMachineRaw } from './standIn.js'

const LOCAL_START_GATE_BRAND: unique symbol = Symbol('local-start-gate')
const DARWIN_CRITICAL_PRESSURE_LEVEL = 4

export const START_REFUSED_WORDS = 'the start is refused until that much is free'
const CRITICAL_PRESSURE_WORDS = 'macOS reports critical memory pressure right now · the start is refused until it eases'

export type LocalStartNeed = { needBytes: number; onDiscreteCard: boolean }

export type LocalStartGatePass = LocalStartNeed & { readonly [LOCAL_START_GATE_BRAND]: true; readonly promptCacheMib: number }

type LocalStartGateVerdict =
  | { readonly ok: true; readonly pass: LocalStartGatePass }
  | { readonly ok: false; readonly reason: 'critical-pressure'; readonly sentence: string }
  | { readonly ok: false; readonly reason: 'free-memory'; readonly freeBytes: number; readonly sentence: string }

type LocalStartGateInput = LocalStartNeed & { availableRamBytes?: number; promptCache?: { maxMib: number; hardwareRoomBytes?: number } }

export function localStartShort(need: LocalStartNeed, freeBytes: number): boolean {
  return !need.onDiscreteCard && freeBytes < need.needBytes
}

export async function admitLocalEngineStart(input: LocalStartGateInput): Promise<LocalStartGateVerdict> {
  const standIn = readStandInMachineRaw()
  const platform = standIn?.platform ?? process.platform
  if (platform === 'darwin') {
    const level = standIn !== undefined ? standIn.memoryPressureLevel : Number(await runProbeOutput('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']))
    if (level !== undefined && level >= DARWIN_CRITICAL_PRESSURE_LEVEL) return { ok: false, reason: 'critical-pressure', sentence: CRITICAL_PRESSURE_WORDS }
  }
  const freeBytes = input.availableRamBytes ?? (await readAvailableRamBytes({ platform }))
  if (localStartShort(input, freeBytes)) {
    const sentence = `${gibWords(input.needBytes)} needed · ${gibWords(freeBytes)} free on ${platform === 'darwin' ? 'this Mac' : 'this machine'} · ${freeMemoryGapWords(input.needBytes, freeBytes)} · ${START_REFUSED_WORDS}`
    return { ok: false, reason: 'free-memory', freeBytes, sentence }
  }
  const freeRoomBytes = input.onDiscreteCard ? freeBytes : freeBytes - input.needBytes
  const promptCacheMib = input.promptCache === undefined ? 0 : sizedPromptCacheMib(Math.min(freeRoomBytes, input.promptCache.hardwareRoomBytes ?? freeRoomBytes), input.promptCache.maxMib)
  return { ok: true, pass: { [LOCAL_START_GATE_BRAND]: true, needBytes: input.needBytes, onDiscreteCard: input.onDiscreteCard, promptCacheMib } }
}

function admitted(gate: LocalStartGatePass): void {
  if (gate[LOCAL_START_GATE_BRAND] !== true) throw new Error('A local engine starts only with a verdict of admitLocalEngineStart.')
}

export function startLocalEngineService(gate: LocalStartGatePass, start: Parameters<typeof startService>[0]): ReturnType<typeof startService> {
  admitted(gate)
  return startService(start)
}

export function spawnLocalEngineProcess(gate: LocalStartGatePass, command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  admitted(gate)
  return spawn(command, [...args], options)
}
