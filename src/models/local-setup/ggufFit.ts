import type { parseGgufHeader } from '../hosting/ggufHeader.js'
import { llamaProjectionNeeds, llamaProjectionRefuses, type LlamaProjection } from '../local-engine/server/projection.js'
import { gibWords } from '../local-server/localServerMemory.js'
import type { AcceleratorIo } from '../local-server/acceleratorTruth.js'
import { freeMemoryGapWords } from '../local-fit/evaluate.js'
import { localStartShort } from '../local-fit/gate.js'
import { localMachineFrom, readLocalMachineHardware, readStandInLocalMachine } from '../local-fit/machine.js'

export type GgufHeader = Extract<ReturnType<typeof parseGgufHeader>, { state: 'ok' }>['header']

const GGUF_FIT_MARGIN_BYTES = 1024 ** 3
const GGUF_FIT_FLOOR_WINDOW = 32_768
const GGUF_CACHE_TYPES = ['f16', 'q8_0', 'q4_0'] as const
type GgufCacheType = (typeof GGUF_CACHE_TYPES)[number]
export const GGUF_CACHE_WORDS: Readonly<Record<GgufCacheType, string>> = { f16: 'at full precision', q8_0: 'with an 8-bit cache', q4_0: 'with a 4-bit cache' }
export const GGUF_LARGEST_FIRST: readonly string[] = ['qwen4exp']
export const GGUF_LAZY_TENSOR = 'per_layer_token_embd'
export const GGUF_DRAFT_HEAD_TENSOR = /\.nextn\.eh_proj\.weight$/
export const GGUF_DRAFT: { readonly depth: number; readonly cache: GgufCacheType; readonly ubatch: number } = { depth: 2, cache: 'q4_0', ubatch: 64 }

export interface GgufMachine { limitBytes: number; source: string; system?: true }
interface GgufRoom { projector?: 'cpu'; ubatch?: number; depth?: number }
const NO_ROOM: GgufRoom = {}
export interface GgufLine extends GgufRoom { window: number; cache: GgufCacheType; draft: boolean }
export const GGUF_ROOM: GgufRoom = { projector: 'cpu', ubatch: 352, depth: 1 }
export interface GgufFitOption extends GgufLine { needBytes: number; takesBytes: number; limitBytes: number; fits: boolean }
export interface GgufFit { trainedWindow: number; limitBytes: number; chosen?: GgufFitOption; next?: GgufFitOption; options: GgufFitOption[]; drafted: GgufFitOption[]; smallest?: GgufFitOption; short?: { needBytes: number; freeBytes: number } }

export function ggufStartsNow(option: GgufFitOption, freeBytes: number | undefined): boolean {
  return option.fits && (freeBytes === undefined || !localStartShort({ needBytes: option.takesBytes, onDiscreteCard: false }, freeBytes))
}

export function ggufOptionOf(line: GgufLine, projection: LlamaProjection): GgufFitOption {
  return { ...line, ...llamaProjectionNeeds(projection), takesBytes: projection.projectedBytes + Math.max(0, projection.targetBytes - GGUF_FIT_MARGIN_BYTES), fits: !llamaProjectionRefuses(projection) }
}

function ggufFitWindows(trainedWindow: number): number[] {
  const windows: number[] = [trainedWindow]
  let window = 2 ** Math.floor(Math.log2(trainedWindow))
  if (window === trainedWindow) window /= 2
  for (; window >= GGUF_FIT_FLOOR_WINDOW; window /= 2) windows.push(window)
  return windows
}

export async function ggufProjectedFit(trainedWindow: number, head: boolean, ask: (line: GgufLine) => Promise<LlamaProjection | undefined>, room?: GgufRoom, freeBytes?: number): Promise<GgufFit | undefined> {
  const windows = ggufFitWindows(trainedWindow)
  const known = new Map<string, GgufFitOption>()
  const keyOf = (line: GgufLine): string => `${line.window}:${line.cache}:${line.draft}`
  const largest = async (cache: GgufCacheType, draft: boolean, rungs: readonly number[], more: GgufRoom): Promise<GgufFitOption | 'none' | undefined> => {
    for (const window of rungs) {
      const line = { window, cache, draft, ...more }
      const projection = await ask(line)
      if (projection === undefined) return undefined
      const option = ggufOptionOf(line, projection)
      if (more === NO_ROOM) known.set(keyOf(line), option)
      if (ggufStartsNow(option, freeBytes)) return option
    }
    return 'none'
  }
  const ladder = (walk: readonly (GgufFitOption | 'none' | undefined)[], above: readonly GgufFitOption[] = []): GgufFitOption[] | undefined => {
    const found = [...above]
    for (const best of walk) {
      if (best === undefined) return undefined
      if (best !== 'none' && !found.some(option => option.window >= best.window)) found.push(best)
    }
    return found.sort((a, b) => b.window - a.window)
  }
  const [plain, drafted] = await Promise.all([false, ...(head ? [true] : [])].map(async draft => ladder(await Promise.all(GGUF_CACHE_TYPES.map(cache => largest(cache, draft, windows, NO_ROOM))))))
  if (plain === undefined || (head && drafted === undefined)) return undefined
  const top = drafted?.[0]?.window ?? 0
  const roomy = room === undefined || drafted === undefined ? drafted : (ladder(await Promise.all(GGUF_CACHE_TYPES.map(async cache => (await largest(cache, true, windows.filter(window => window > top), room)) ?? 'none')), drafted) ?? drafted)
  const smallest = known.get(keyOf({ window: windows[windows.length - 1]!, cache: 'q4_0', draft: false }))
  const short = plain.length === 0 && freeBytes !== undefined && smallest?.fits === true ? { needBytes: smallest.takesBytes, freeBytes } : undefined
  const options = short !== undefined ? [smallest!] : plain
  const chosen = options[0]
  const above = chosen === undefined ? undefined : windows.filter(window => window > chosen.window).at(-1)
  const next = above === undefined ? undefined : known.get(keyOf({ window: above, cache: 'q4_0', draft: false }))
  return { trainedWindow, limitBytes: [...known.values()][0]!.limitBytes, ...(chosen !== undefined ? { chosen } : {}), ...(next !== undefined ? { next } : {}), options, drafted: roomy ?? [], ...(smallest !== undefined ? { smallest } : {}), ...(short !== undefined ? { short } : {}) }
}

export function ggufWindowWords(window: number): string {
  return window >= 1_048_576 && window % 1_048_576 === 0 ? `${window / 1_048_576}M` : window % 1024 === 0 ? `${window / 1024}k` : String(window)
}

export function ggufCacheWords(option: GgufFitOption): string {
  return GGUF_CACHE_WORDS[option.cache] + (option.draft ? `${option.cache === 'f16' ? ' with' : ' and'} the draft head` : '') + (option.projector === 'cpu' ? ', pictures on the CPU' : '') + (option.ubatch !== undefined ? `, batch ${option.ubatch}` : '')
}

export function ggufRoomWords(option: GgufFitOption): string {
  const made = [...(option.projector === 'cpu' ? ['pictures are read on the CPU'] : []), ...(option.ubatch !== undefined ? [`a prompt is read ${option.ubatch} tokens at a time`] : [])]
  return made.length === 0 ? '' : ` The draft head fits at this window because ${made.join(' and ')}: ${made.length > 1 ? 'both are' : 'that is'} slower.`
}

export function ggufOptionWords(option: GgufFitOption): string {
  return `${option.window.toLocaleString('en-US')} ${ggufCacheWords(option)}`
}

export function ggufFitRowWords(fit: GgufFit): string {
  if (fit.chosen === undefined) return `does not fit · needs ${gibWords(fit.smallest!.needBytes)} of ${gibWords(fit.limitBytes)}`
  const window = ggufWindowWords(fit.chosen.window)
  if (fit.short !== undefined) return `${freeMemoryGapWords(fit.short.needBytes, fit.short.freeBytes)} · ${window} ctx ${GGUF_CACHE_WORDS[fit.chosen.cache]}`
  if (fit.chosen.window === fit.trainedWindow || fit.next === undefined) return `fits · ${window} ctx ${GGUF_CACHE_WORDS[fit.chosen.cache]}`
  return `fits at ${window} ${GGUF_CACHE_WORDS[fit.chosen.cache]} · ${ggufWindowWords(fit.next.window)} needs ${gibWords(fit.next.needBytes - fit.limitBytes)} more`
}

export async function readGgufMachine(platform: NodeJS.Platform, totalBytes: number, io: AcceleratorIo = {}): Promise<GgufMachine> {
  const standIn = readStandInLocalMachine()
  if (standIn !== undefined) {
    if (standIn.gpu !== undefined) return { limitBytes: standIn.gpu.usableBytes, source: standIn.gpu.source }
    return { limitBytes: standIn.ramBytes, source: 'total memory', system: true }
  }
  const machine = await readLocalMachineHardware({ ...io, platform, ramBytes: totalBytes })
  if (machine.gpu !== undefined) return { limitBytes: machine.gpu.usableBytes, source: machine.gpu.source, ...(machine.gpu.kind === 'discrete' ? { system: true } : {}) }
  if (platform !== 'darwin') return { limitBytes: totalBytes, source: 'total memory', system: true }
  const fallback = localMachineFrom({ platform, ramBytes: totalBytes })
  return { limitBytes: fallback.gpu?.usableBytes ?? fallback.ramUsableBytes, source: fallback.gpu?.source ?? 'usable memory' }
}
