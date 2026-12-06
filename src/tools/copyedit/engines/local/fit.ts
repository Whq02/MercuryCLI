import { boxFacts } from '../../../../models/hosting/boxes.js'
import { hostRunner, inspectBoxMachine } from '../../../../models/hosting/ssh.js'
import { gibWords } from '../../../../models/local-server/localServerMemory.js'
import { readAcceleratorTruth, type AcceleratorIo } from '../../../../models/local-server/acceleratorTruth.js'
import { passedOver } from '../../../../platform/errors/passedOver.js'
import { hostOsFamily } from '../../../../platform/host-os/programs.js'
import type { CopyeditEngineRow } from '../../engine.js'

export const COPYEDIT_WINDOW = 4096
const COPYEDIT_RUNTIME_BYTES = 512 * 1024 ** 2
const COPYEDIT_ROOM_SHARE = 0.5
const ADAPTERS_WAIT_MS = 20_000
const ADAPTER_RAM_CEILING = 4095 * 1024 ** 2

export interface CopyeditMachine {
  ramBytes: number
  usableBytes: number
  gpuBytes?: number
}

export interface CopyeditFit {
  fits: boolean
  neededBytes: number
  sentence: string
}

type CopyeditMachineIo = AcceleratorIo & { adapters?: (signal: AbortSignal) => Promise<string> }

async function windowsGpuBytes(io: CopyeditMachineIo): Promise<number | undefined> {
  try {
    const facts = await (io.adapters ?? (signal => inspectBoxMachine(undefined, 'windows', hostRunner, signal)))(AbortSignal.timeout(ADAPTERS_WAIT_MS))
    const cards = boxFacts({ name: 'this-computer', kind: 'this-computer' }, facts).gpus.map(gpu => ({ nvidia: /nvidia/i.test(gpu.name), bytes: gpu.memory * 1024 ** 3 }))
    if (cards.some(card => !card.nvidia && card.bytes >= ADAPTER_RAM_CEILING)) return undefined
    return Math.max(0, ...cards.map(card => card.bytes))
  } catch (error) {
    passedOver(error)
    return undefined
  }
}

export async function readCopyeditMachine(io: CopyeditMachineIo = {}): Promise<CopyeditMachine> {
  const truth = await readAcceleratorTruth(io)
  const family = hostOsFamily(truth.platform)
  const gpuBytes = family === 'darwin' ? truth.usableBytes : truth.gpu !== undefined ? truth.gpu.memoryBytes : family === 'windows' ? await windowsGpuBytes(io) : undefined
  return { ramBytes: truth.ramBytes, usableBytes: truth.usableBytes, ...(gpuBytes !== undefined ? { gpuBytes } : {}) }
}

export function copyeditNeededBytes(row: CopyeditEngineRow): number {
  return row.bytes + row.kvBytesPerToken * COPYEDIT_WINDOW + COPYEDIT_RUNTIME_BYTES
}

export function copyeditFit(row: CopyeditEngineRow, machine: CopyeditMachine): CopyeditFit {
  const neededBytes = copyeditNeededBytes(row)
  const fits = neededBytes <= machine.usableBytes
  const sentence = fits
    ? `${row.label} needs ${gibWords(neededBytes)} of the ${gibWords(machine.usableBytes)} this machine can give a model.`
    : `${row.label} needs ${gibWords(neededBytes)} and this machine can give a model ${gibWords(machine.usableBytes)} (${gibWords(machine.ramBytes)} memory): pick a smaller engine in /copyedit.`
  return { fits, neededBytes, sentence }
}

export function copyeditOnCpu(row: CopyeditEngineRow, machine: CopyeditMachine): boolean {
  return machine.gpuBytes !== undefined && row.bytes > machine.gpuBytes
}

function copyeditHasRoom(row: CopyeditEngineRow, machine: CopyeditMachine): boolean {
  return copyeditNeededBytes(row) <= machine.ramBytes * COPYEDIT_ROOM_SHARE
}

export function bestCopyeditFit(rows: readonly CopyeditEngineRow[], machine: CopyeditMachine): string | undefined {
  const fitting = rows.filter(row => machine.gpuBytes !== undefined && copyeditFit(row, machine).fits && !copyeditOnCpu(row, machine) && copyeditHasRoom(row, machine))
  return fitting.sort((a, b) => b.bytes - a.bytes)[0]?.id
}
