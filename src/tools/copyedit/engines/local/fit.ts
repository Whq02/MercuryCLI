import { boxFacts } from '../../../../models/hosting/boxes.js'
import { hostRunner, inspectBoxMachine } from '../../../../models/hosting/ssh.js'
import { ENGINE_ADMISSION_SHARE } from '../../../../models/local-engine/server/models.js'
import { llamaCardKeptBytes } from '../../../../models/local-engine/server/projection.js'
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

export type CopyeditGpuState = 'present' | 'none' | 'unreadable'

export interface CopyeditMachine {
  ramBytes: number
  usableBytes: number
  gpuBytes?: number
  gpuUsableBytes?: number
  gpuState?: CopyeditGpuState
}

export interface CopyeditFit {
  fits: boolean
  onCpu: boolean
  neededBytes: number
  sentence: string
}

type CopyeditMachineIo = AcceleratorIo & { adapters?: (signal: AbortSignal) => Promise<string> }

type WindowsGpuRead = { state: 'present'; bytes: number } | { state: 'none' } | { state: 'unreadable' }

async function windowsGpuRead(io: CopyeditMachineIo): Promise<WindowsGpuRead> {
  try {
    const facts = await (io.adapters ?? (signal => inspectBoxMachine(undefined, 'windows', hostRunner, signal)))(AbortSignal.timeout(ADAPTERS_WAIT_MS))
    const cards = boxFacts({ name: 'this-computer', kind: 'this-computer' }, facts).gpus.map(gpu => ({ nvidia: /nvidia/i.test(gpu.name), bytes: gpu.memory * 1024 ** 3 }))
    if (cards.some(card => !card.nvidia && card.bytes >= ADAPTER_RAM_CEILING)) return { state: 'unreadable' }
    const best = Math.max(0, ...cards.map(card => card.bytes))
    return best > 0 ? { state: 'present', bytes: best } : { state: 'none' }
  } catch (error) {
    passedOver(error)
    return { state: 'unreadable' }
  }
}

export async function readCopyeditMachine(io: CopyeditMachineIo = {}): Promise<CopyeditMachine> {
  const truth = await readAcceleratorTruth(io)
  const family = hostOsFamily(truth.platform)
  const ramUsable = Math.round(truth.ramBytes * ENGINE_ADMISSION_SHARE)
  if (family === 'darwin') {
    return { ramBytes: truth.ramBytes, usableBytes: truth.usableBytes, gpuBytes: truth.usableBytes, gpuUsableBytes: truth.usableBytes, gpuState: 'present' }
  }
  if (truth.gpu !== undefined) {
    return { ramBytes: truth.ramBytes, usableBytes: Math.max(truth.usableBytes, ramUsable), gpuBytes: truth.gpu.memoryBytes, gpuUsableBytes: truth.usableBytes, gpuState: 'present' }
  }
  if (family === 'windows') {
    const win = await windowsGpuRead(io)
    if (win.state === 'present') {
      const gpuUsableBytes = Math.max(0, win.bytes - llamaCardKeptBytes(win.bytes))
      return { ramBytes: truth.ramBytes, usableBytes: Math.max(gpuUsableBytes, ramUsable), gpuBytes: win.bytes, gpuUsableBytes, gpuState: 'present' }
    }
    return { ramBytes: truth.ramBytes, usableBytes: ramUsable, gpuState: win.state }
  }
  return { ramBytes: truth.ramBytes, usableBytes: ramUsable, gpuState: 'none' }
}

export function copyeditNeededBytes(row: CopyeditEngineRow): number {
  return row.bytes + row.kvBytesPerToken * COPYEDIT_WINDOW + COPYEDIT_RUNTIME_BYTES
}

export function copyeditOnCpu(row: CopyeditEngineRow, machine: CopyeditMachine): boolean {
  if (machine.gpuState === 'none') return true
  const gpuLimit = machine.gpuUsableBytes ?? (machine.gpuBytes !== undefined ? Math.max(0, machine.gpuBytes - llamaCardKeptBytes(machine.gpuBytes)) : undefined)
  if (gpuLimit === undefined) return false
  return copyeditNeededBytes(row) > gpuLimit
}

export function copyeditFit(row: CopyeditEngineRow, machine: CopyeditMachine): CopyeditFit {
  const neededBytes = copyeditNeededBytes(row)
  const onCpu = copyeditOnCpu(row, machine)
  const fits = neededBytes <= machine.usableBytes
  const where = onCpu ? ' (on the CPU, slow)' : ''
  const sentence = fits
    ? `${row.label} needs ${gibWords(neededBytes)} of the ${gibWords(machine.usableBytes)} this machine can give a model${where}.`
    : `${row.label} needs ${gibWords(neededBytes)} and this machine can give a model ${gibWords(machine.usableBytes)} (${gibWords(machine.ramBytes)} memory): pick a smaller engine in /copyedit.`
  return { fits, onCpu, neededBytes, sentence }
}

function copyeditHasRoom(row: CopyeditEngineRow, machine: CopyeditMachine): boolean {
  return copyeditNeededBytes(row) <= machine.ramBytes * COPYEDIT_ROOM_SHARE
}

export function bestCopyeditFit(rows: readonly CopyeditEngineRow[], machine: CopyeditMachine): string | undefined {
  const fitting = rows.filter(row => machine.gpuState !== 'none' && machine.gpuBytes !== undefined && copyeditFit(row, machine).fits && !copyeditOnCpu(row, machine) && copyeditHasRoom(row, machine))
  return fitting.sort((a, b) => b.bytes - a.bytes)[0]?.id
}
