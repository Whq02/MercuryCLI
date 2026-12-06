import type { parseGgufHeader } from '../hosting/ggufHeader.js'
import { llamaProjectionNeeds, llamaProjectionRefuses, type LlamaProjection } from '../local-engine/server/projection.js'
import { gibWords } from '../local-server/localServerMemory.js'
import { readAcceleratorTruth, type AcceleratorIo } from '../local-server/acceleratorTruth.js'
import { defaultMachineTruth } from '../local-server/localServerTruth.js'

export type GgufHeader = Extract<ReturnType<typeof parseGgufHeader>, { state: 'ok' }>['header']

const GGUF_FIT_MARGIN_BYTES = 1024 ** 3
const GGUF_FIT_FLOOR_WINDOW = 32_768
const GGUF_CACHE_TYPES = ['f16', 'q8_0', 'q4_0'] as const
type GgufCacheType = (typeof GGUF_CACHE_TYPES)[number]
export const GGUF_CACHE_WORDS: Readonly<Record<GgufCacheType, string>> = { f16: 'at full precision', q8_0: 'with an 8-bit cache', q4_0: 'with a 4-bit cache' }
export const GGUF_LARGEST_FIRST: readonly string[] = ['qwen4exp']
export const GGUF_LAZY_TENSOR = 'per_layer_token_embd'
export const GGUF_DRAFT_HEAD_TENSOR = /\.nextn\.eh_proj\.weight$/
export const GGUF_DRAFT: { readonly depth: number; readonly cache: GgufCacheType; readonly ubatch: number } = { depth: 1, cache: 'q4_0', ubatch: 64 }

export interface GgufMachine { limitBytes: number; source: string }
export interface GgufLine { window: number; cache: GgufCacheType; draft: boolean }
export interface GgufFitOption extends GgufLine { needBytes: number; takesBytes: number; limitBytes: number; fits: boolean }
export interface GgufFit { trainedWindow: number; limitBytes: number; chosen?: GgufFitOption; next?: GgufFitOption; options: GgufFitOption[]; drafted: GgufFitOption[]; smallest?: GgufFitOption }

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

export async function ggufProjectedFit(trainedWindow: number, head: boolean, ask: (line: GgufLine) => Promise<LlamaProjection | undefined>): Promise<GgufFit | undefined> {
  const windows = ggufFitWindows(trainedWindow)
  const known = new Map<string, GgufFitOption>()
  const keyOf = (line: GgufLine): string => `${line.window}:${line.cache}:${line.draft}`
  const largest = async (cache: GgufCacheType, draft: boolean): Promise<GgufFitOption | 'none' | undefined> => {
    for (const window of windows) {
      const line = { window, cache, draft }
      const projection = await ask(line)
      if (projection === undefined) return undefined
      const option = ggufOptionOf(line, projection)
      known.set(keyOf(line), option)
      if (option.fits) return option
    }
    return 'none'
  }
  const walks = await Promise.all([false, ...(head ? [true] : [])].map(draft => Promise.all(GGUF_CACHE_TYPES.map(cache => largest(cache, draft)))))
  const ladders: GgufFitOption[][] = []
  for (const walk of walks) {
    const found: GgufFitOption[] = []
    for (const best of walk) {
      if (best === undefined) return undefined
      if (best !== 'none' && !found.some(option => option.window >= best.window)) found.push(best)
    }
    ladders.push(found.sort((a, b) => b.window - a.window))
  }
  const options = ladders[0]!
  const chosen = options[0]
  const smallest = known.get(keyOf({ window: windows[windows.length - 1]!, cache: 'q4_0', draft: false }))
  const above = chosen === undefined ? undefined : windows.filter(window => window > chosen.window).at(-1)
  const next = above === undefined ? undefined : known.get(keyOf({ window: above, cache: 'q4_0', draft: false }))
  return { trainedWindow, limitBytes: [...known.values()][0]!.limitBytes, ...(chosen !== undefined ? { chosen } : {}), ...(next !== undefined ? { next } : {}), options, drafted: ladders[1] ?? [], ...(smallest !== undefined ? { smallest } : {}) }
}

export function ggufWindowWords(window: number): string {
  return window >= 1_048_576 && window % 1_048_576 === 0 ? `${window / 1_048_576}M` : window % 1024 === 0 ? `${window / 1024}k` : String(window)
}

export function ggufCacheWords(option: GgufFitOption): string {
  return GGUF_CACHE_WORDS[option.cache] + (option.draft ? `${option.cache === 'f16' ? ' with' : ' and'} the draft head` : '')
}

export function ggufOptionWords(option: GgufFitOption): string {
  return `${option.window.toLocaleString('en-US')} ${ggufCacheWords(option)}`
}

export function ggufFitRowWords(fit: GgufFit): string {
  if (fit.chosen === undefined) return `does not fit · needs ${gibWords(fit.smallest!.needBytes)} of ${gibWords(fit.limitBytes)}`
  const window = ggufWindowWords(fit.chosen.window)
  if (fit.chosen.window === fit.trainedWindow || fit.next === undefined) return `fits · ${window} ctx ${GGUF_CACHE_WORDS[fit.chosen.cache]}`
  return `fits at ${window} ${GGUF_CACHE_WORDS[fit.chosen.cache]} · ${ggufWindowWords(fit.next.window)} needs ${gibWords(fit.next.needBytes - fit.limitBytes)} more`
}

export async function readGgufMachine(platform: NodeJS.Platform, totalBytes: number, io: AcceleratorIo = {}): Promise<GgufMachine> {
  if (platform === 'darwin' || platform === 'linux') {
    const truth = await readAcceleratorTruth({ ...io, platform, ramBytes: totalBytes })
    if (truth.usableSource === 'metal') return { limitBytes: truth.usableBytes, source: "Metal's working set" }
    if (truth.usableSource === 'wired-limit') return { limitBytes: truth.usableBytes, source: 'iogpu.wired_limit_mb' }
    if (truth.usableSource === 'cuda') return { limitBytes: truth.usableBytes, source: `${truth.chip}'s memory` }
  }
  if (platform !== 'darwin') return { limitBytes: totalBytes, source: 'total memory (no GPU reading)' }
  const today = defaultMachineTruth(platform, totalBytes)
  return { limitBytes: today.usableMemoryBytes, source: today.usableSource }
}
