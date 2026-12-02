import { gibWords } from '../../../../models/local-server/localServerMemory.js'
import { readTensorFoldMachineTruth, type MachineIo } from '../../../../models/tensorfold/fit.js'
import type { CopyeditEngineRow, CopyeditLocalRow } from '../../engine.js'

export const COPYEDIT_WINDOW = 8192
const COPYEDIT_RUNTIME_BYTES = 512 * 1024 ** 2

export interface CopyeditMachine {
  ramBytes: number
  usableBytes: number
}

export interface CopyeditFit {
  fits: boolean
  neededBytes: number
  sentence: string
}

export async function readCopyeditMachine(io: MachineIo = {}): Promise<CopyeditMachine> {
  const truth = await readTensorFoldMachineTruth(io)
  return { ramBytes: truth.ramBytes, usableBytes: truth.usableBytes }
}

export function copyeditNeededBytes(row: CopyeditLocalRow): number {
  return row.bytes + row.cacheBytes + COPYEDIT_RUNTIME_BYTES
}

export function copyeditFit(row: CopyeditLocalRow, machine: CopyeditMachine): CopyeditFit {
  const neededBytes = copyeditNeededBytes(row)
  const fits = neededBytes <= machine.usableBytes
  const sentence = fits
    ? `${row.label} needs ${gibWords(neededBytes)} of the ${gibWords(machine.usableBytes)} this machine can give a model.`
    : `${row.label} needs ${gibWords(neededBytes)} and this machine can give a model ${gibWords(machine.usableBytes)} (${gibWords(machine.ramBytes)} memory): pick a smaller engine in /copyedit.`
  return { fits, neededBytes, sentence }
}

export function bestCopyeditFit(rows: readonly CopyeditEngineRow[], machine: CopyeditMachine): string | undefined {
  const fitting = rows.filter((row): row is CopyeditLocalRow => row.kind === 'local' && row.group === 'humanizer' && copyeditFit(row, machine).fits)
  return fitting.sort((a, b) => b.bytes - a.bytes)[0]?.id
}
