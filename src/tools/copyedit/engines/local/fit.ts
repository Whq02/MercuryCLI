import {
  START_REFUSED_WORDS,
  discreteGpuOf,
  evaluateLocalFit,
  freeMemoryGapWords,
  localMachineFrom,
  readLocalMachineHardware,
  readStandInLocalMachine,
  unifiedGpuOf,
  type LocalFitLoad,
  type LocalGpuState,
  type LocalMachine,
  type LocalMachineIo,
  type LocalPlacement,
  type LocalStartNeed,
} from '../../../../models/local-fit/index.js'
import { readLlamaFacts } from '../../../../models/local-engine/server/main.js'
import { gibWords } from '../../../../models/local-server/localServerMemory.js'
import type { CopyeditEngineRow } from '../../engine.js'

export const COPYEDIT_WINDOW = 4096
const COPYEDIT_ROOM_SHARE = 0.5
const COPYEDIT_PROMPT_CACHE_MAX_MIB = 0

export type CopyeditGpuState = LocalGpuState

export interface CopyeditMachine {
  ramBytes: number
  usableBytes: number
  gpuBytes?: number
  gpuUsableBytes?: number
  gpuEstimated?: boolean
  gpuContextAllowanceBytes?: number
  gpuState?: CopyeditGpuState
  local?: LocalMachine
}

export interface CopyeditFit {
  fits: boolean
  onCpu: boolean
  placement: LocalPlacement
  fitTargetMib?: number
  neededBytes: number
  promptCacheMib: number
  sentence: string
}

type CopyeditMachineIo = Pick<LocalMachineIo, 'platform' | 'ramBytes' | 'run' | 'adapters'>

function toLocalMachine(machine: CopyeditMachine): LocalMachine {
  if (machine.local !== undefined) return machine.local
  const isUnified = machine.gpuBytes !== undefined && machine.gpuUsableBytes !== undefined && machine.gpuBytes === machine.gpuUsableBytes && machine.gpuUsableBytes === machine.usableBytes
  const gpu =
    machine.gpuBytes === undefined
      ? undefined
      : isUnified
        ? unifiedGpuOf('Metal', machine.gpuBytes, 'Metal')
        : discreteGpuOf('cuda', 'GPU', machine.gpuBytes, machine.gpuBytes, 'GPU', machine.gpuUsableBytes)
  return localMachineFrom({
    ramBytes: machine.ramBytes,
    ...(machine.gpuState !== undefined ? { gpuState: machine.gpuState } : {}),
    ...(gpu !== undefined ? { gpu } : {}),
  })
}

function copyeditLoad(row: CopyeditEngineRow): LocalFitLoad {
  return {
    name: row.label,
    weightsBytes: row.bytes,
    kv: { bytesPerToken: row.kvBytesPerToken },
    window: COPYEDIT_WINDOW,
    ...(row.onGpu !== undefined ? { gpu: { weightsBytes: row.onGpu.weightsBytes, computeBytes: row.onGpu.computeBytes, hostBytes: row.onGpu.hostBytes } } : {}),
    promptCacheMaxMib: COPYEDIT_PROMPT_CACHE_MAX_MIB,
  }
}

export async function readCopyeditMachine(io: CopyeditMachineIo = {}): Promise<CopyeditMachine> {
  const platform = io.platform ?? process.platform
  const hasStub = io.run !== undefined || io.adapters !== undefined
  const llama = !hasStub && readStandInLocalMachine() === undefined && platform !== 'darwin' ? await readLlamaFacts({ platform }) : undefined
  const local = await readLocalMachineHardware({ ...io, ...(llama?.gpu !== undefined ? { llamaGpu: llama.gpu } : {}) })
  const usableBytes =
    local.gpu === undefined
      ? local.ramUsableBytes
      : local.gpu.kind === 'unified'
        ? local.gpu.usableBytes
        : Math.max(local.gpu.usableBytes, local.ramUsableBytes)
  return {
    ramBytes: local.ramBytes,
    usableBytes,
    ...(local.gpu !== undefined
      ? {
          gpuBytes: local.gpu.totalBytes,
          gpuUsableBytes: local.gpu.usableBytes,
          ...(local.gpu.estimated === true ? { gpuEstimated: true, ...(local.gpu.contextAllowanceBytes !== undefined ? { gpuContextAllowanceBytes: local.gpu.contextAllowanceBytes } : {}) } : {}),
        }
      : {}),
    gpuState: local.gpuState,
    local,
  }
}

export function copyeditOnCpu(row: CopyeditEngineRow, machine: CopyeditMachine): boolean {
  const local = toLocalMachine(machine)
  if (local.gpuState === 'unreadable' && local.gpu === undefined) return false
  return evaluateLocalFit(local, copyeditLoad(row)).backend === 'cpu'
}

export function copyeditFit(row: CopyeditEngineRow, machine: CopyeditMachine): CopyeditFit {
  const local = toLocalMachine(machine)
  const res = evaluateLocalFit(local, copyeditLoad(row))
  const fits = res.verdict === 'fits' || res.verdict === 'close-apps'
  const onCpu = res.placement === 'cpu' && !(local.gpuState === 'unreadable' && local.gpu === undefined)
  const placement: LocalPlacement = local.gpuState === 'unreadable' && local.gpu === undefined ? 'gpu' : res.placement
  const neededBytes = placement === 'gpu-cpu' ? res.hostBytes : res.totalMemoryBytes
  const where = placement === 'gpu-cpu' ? ' (GPU + CPU)' : onCpu ? ' (on the CPU, slow)' : ''
  const sentence = fits
    ? `${row.label} needs ${gibWords(neededBytes)} of the ${gibWords(res.limitBytes)} this machine can give a model${where}.`
    : `${row.label} needs ${gibWords(res.deviceNeedBytes)} and this machine can give a model ${gibWords(res.limitBytes)} (${gibWords(machine.ramBytes)} memory): pick a smaller engine in /copyedit.`
  return { fits, onCpu, placement, ...(res.fitTargetMib !== undefined ? { fitTargetMib: res.fitTargetMib } : {}), neededBytes, promptCacheMib: res.promptCacheMib, sentence }
}

export function copyeditStartNeed(fit: Pick<CopyeditFit, 'neededBytes'>): LocalStartNeed {
  return { needBytes: fit.neededBytes, onDiscreteCard: false }
}

export function copyeditShortWords(neededBytes: number, freeBytes: number): string {
  return `needs ${gibWords(neededBytes)} free and ${gibWords(freeBytes)} is free right now (${freeMemoryGapWords(neededBytes, freeBytes)}): ${START_REFUSED_WORDS}`
}

export function bestCopyeditFit(rows: readonly CopyeditEngineRow[], machine: CopyeditMachine): string | undefined {
  const local = toLocalMachine(machine)
  if (local.gpu === undefined || local.gpuState !== 'present') return undefined
  const fitting = rows.filter(row => {
    const res = evaluateLocalFit(local, copyeditLoad(row))
    if (res.verdict !== 'fits' && res.verdict !== 'close-apps') return false
    if (res.placement !== 'gpu') return false
    return local.gpu!.kind === 'discrete' || res.totalMemoryBytes <= machine.ramBytes * COPYEDIT_ROOM_SHARE
  })
  return fitting.sort((a, b) => b.bytes - a.bytes)[0]?.id
}
