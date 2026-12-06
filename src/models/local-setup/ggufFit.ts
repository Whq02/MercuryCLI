import type { parseGgufHeader } from '../hosting/ggufHeader.js'
import { gibWords, kvBytesPerElement } from '../local-server/localServerMemory.js'
import { readAcceleratorTruth, type AcceleratorIo } from '../local-server/acceleratorTruth.js'
import { defaultMachineTruth } from '../local-server/localServerTruth.js'

export type GgufHeader = Extract<ReturnType<typeof parseGgufHeader>, { state: 'ok' }>['header']

const GGML_TYPE_BLOCKS: Readonly<Record<number, readonly [number, number]>> = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34], 9: [32, 36],
  10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176], 14: [256, 210], 15: [256, 292],
  16: [256, 66], 17: [256, 74], 18: [256, 98], 19: [256, 50], 20: [32, 18], 21: [256, 110], 22: [256, 82], 23: [256, 136],
  24: [1, 1], 25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8], 29: [256, 56], 30: [1, 2], 34: [256, 54], 35: [256, 66],
  39: [32, 17], 40: [64, 36], 41: [128, 18], 42: [64, 18], 43: [1, 1],
}

const GGUF_FIT_UBATCH = 512
export const GGUF_FIT_MARGIN_BYTES = 1024 ** 3
const GGUF_FIT_RECEIPT_ACTIVATIONS_BYTES = 152 * 1024 ** 2
const GGUF_FIT_FLOOR_WINDOW = 32_768
const GGUF_CACHE_TYPES = ['f16', 'q8_0', 'q4_0'] as const
type GgufCacheType = (typeof GGUF_CACHE_TYPES)[number]
export const GGUF_CACHE_WORDS: Readonly<Record<GgufCacheType, string>> = { f16: 'at full precision', q8_0: 'with an 8-bit cache', q4_0: 'with a 4-bit cache' }
export const GGUF_DERIVED_ARCHITECTURES: readonly string[] = ['qwen4exp']
export const GGUF_FIT_REACH_WORDS = `larger windows are worked out for ${GGUF_DERIVED_ARCHITECTURES.join(', ')} only`
const GGUF_INPUT_TENSORS: readonly string[] = ['token_embd.', 'per_layer_token_embd.']
export const GGUF_LAZY_TENSOR = 'per_layer_token_embd'
export const GGUF_DRAFT_HEAD_TENSOR = /\.nextn\.eh_proj\.weight$/
export const GGUF_DRAFT: { readonly depth: number; readonly cache: GgufCacheType; readonly ubatch: number } = { depth: 2, cache: 'q4_0', ubatch: 64 }

export interface GgufMachine { limitBytes: number; source: string }
interface GgufFitParts { weights: number; caches: number; recurrent: number; compute: number; projector: number; draft: number; margin: number }
export interface GgufFitOption { window: number; cache: GgufCacheType; draft: boolean; needBytes: number; parts: GgufFitParts; fits: boolean }
export interface GgufFit { architecture: string; trainedWindow: number; limitBytes: number; limitSource: string; chosen?: GgufFitOption; next?: GgufFitOption; options: GgufFitOption[]; drafted: GgufFitOption[]; smallest: GgufFitOption; lazyTable: boolean }
interface GgufFitInput { headers: readonly GgufHeader[]; projector?: GgufHeader; machine: GgufMachine }

const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

function ggufTensorBytes(dims: readonly number[], type: number): number | undefined {
  const block = GGML_TYPE_BLOCKS[type]
  if (block === undefined) return undefined
  const elements = dims.reduce((product, dim) => product * dim, 1)
  return (elements / block[0]) * block[1]
}

function tensorsOf(headers: readonly GgufHeader[]): { name: string; bytes: number }[] | undefined {
  const rows: { name: string; bytes: number }[] = []
  for (const header of headers) {
    if (header.dims === undefined || header.types === undefined) return undefined
    for (let i = 0; i < header.tensors.length; i++) {
      const bytes = ggufTensorBytes(header.dims[i] ?? [], header.types[i] ?? -1)
      if (bytes === undefined) return undefined
      rows.push({ name: header.tensors[i]!, bytes })
    }
  }
  return rows
}

const onInputLayer = (name: string): boolean => GGUF_INPUT_TENSORS.some(prefix => name.startsWith(prefix))

function layerOf(name: string): number | undefined {
  const match = /^blk\.(\d+)\./.exec(name)
  return match ? Number(match[1]) : undefined
}

interface Qwen4expShape {
  layers: number
  attentionLayers: number
  kvElements: number
  indexerElements: number
  recurrentBytes: number
  kpool: number
  topK: number
  vocab: number
  trainedWindow: number
}

function qwen4expShape(kv: GgufHeader['kv'], rows: readonly { name: string; bytes: number }[], dims: (name: string) => readonly number[] | undefined): Qwen4expShape | undefined {
  const arch = 'qwen4exp'
  const key = (name: string): unknown => kv[arch + '.' + name]
  const all = num(key('block_count'))
  const nextn = typeof key('nextn_predict_layers') === 'number' ? (key('nextn_predict_layers') as number) : 0
  const trainedWindow = num(key('context_length'))
  const keyLength = num(key('attention.key_length'))
  const valueLength = num(key('attention.value_length')) ?? keyLength
  const headsRaw = key('attention.head_count_kv')
  const dState = num(key('ssm.state_size'))
  const dConv = num(key('ssm.conv_kernel'))
  const nGroup = num(key('ssm.group_count'))
  const dtRank = num(key('ssm.time_step_rank'))
  const indexerKey = num(key('attention.indexer.key_length'))
  const topK = num(key('attention.indexer.top_k'))
  if (all === undefined || trainedWindow === undefined || keyLength === undefined || valueLength === undefined || dState === undefined || dConv === undefined || nGroup === undefined || dtRank === undefined) return undefined
  const layers = all - nextn
  const recurrentRaw = key('attention.recurrent_layers')
  const interval = num(key('full_attention_interval')) ?? 4
  const recurrent = (i: number): boolean => Array.isArray(recurrentRaw) ? recurrentRaw[i] === true || recurrentRaw[i] === 1 : i < layers && (i + 1) % interval !== 0
  const headsAt = (i: number): number | undefined => Array.isArray(headsRaw) ? num(headsRaw[i]) : num(headsRaw)
  let attentionLayers = 0
  let kvElements = 0
  let recurrentLayers = 0
  for (let i = 0; i < layers; i++) {
    if (recurrent(i)) { recurrentLayers++; continue }
    const heads = headsAt(i)
    if (heads === undefined) return undefined
    attentionLayers++
    kvElements += heads * (keyLength + valueLength)
  }
  const ratiosRaw = key('attention.compress_ratios')
  const kpool = Array.isArray(ratiosRaw) ? ratiosRaw.find(ratio => typeof ratio === 'number' && ratio > 0) as number | undefined ?? 0 : 0
  const indexed = indexerKey !== undefined && rows.some(row => /\.indexer\.k_proj\.weight$/.test(row.name))
  const convDim = dState * nGroup * 2 + dState * dtRank
  const recurrentBytes = recurrentLayers * ((dConv - 1) * convDim + dState * dState * dtRank) * 4
  const vocab = (dims('output.weight') ?? dims('token_embd.weight'))?.[1]
  if (vocab === undefined || !indexed || topK === undefined || kpool < 2) return undefined
  return { layers, attentionLayers, kvElements, indexerElements: attentionLayers * 2 * indexerKey!, recurrentBytes, kpool, topK, vocab, trainedWindow }
}

function qwen4expCompute(shape: Qwen4expShape, window: number, ubatch: number): number {
  const logits = 4 * shape.vocab * ubatch
  const pools = Math.ceil(window / shape.kpool)
  const selected = shape.kpool * Math.min(pools, Math.floor(shape.topK / shape.kpool)) + shape.kpool - 1
  return ubatch * (6 * window + 6 * pools + 2 * selected) + logits + GGUF_FIT_RECEIPT_ACTIVATIONS_BYTES
}

function ggufFitWindows(trainedWindow: number): number[] {
  const windows: number[] = [trainedWindow]
  let window = 2 ** Math.floor(Math.log2(trainedWindow))
  if (window === trainedWindow) window /= 2
  for (; window >= GGUF_FIT_FLOOR_WINDOW; window /= 2) windows.push(window)
  return windows
}

function derivedShapeOf(input: GgufFitInput): { shape: Qwen4expShape; rows: { name: string; bytes: number }[]; projector: number; nextnLayers: number } | undefined {
  const first = input.headers[0]
  if (first?.architecture === undefined || !GGUF_DERIVED_ARCHITECTURES.includes(first.architecture)) return undefined
  const rows = tensorsOf(input.headers)
  if (rows === undefined) return undefined
  const dimsByName = new Map<string, readonly number[]>()
  for (const header of input.headers) header.tensors.forEach((name, i) => dimsByName.set(name, header.dims?.[i] ?? []))
  const shape = qwen4expShape(first.kv, rows, name => dimsByName.get(name))
  if (shape === undefined) return undefined
  const projectorRows = input.projector === undefined ? [] : tensorsOf([input.projector])
  if (projectorRows === undefined) return undefined
  const all = num(first.kv['qwen4exp.block_count']) ?? shape.layers
  return { shape, rows, projector: projectorRows.reduce((sum, row) => sum + row.bytes, 0), nextnLayers: all - shape.layers }
}

export function ggufTodayStartNeed(input: GgufFitInput, window: number): number | undefined {
  const derived = derivedShapeOf(input)
  if (derived === undefined) return undefined
  const { shape, rows, projector, nextnLayers } = derived
  const weights = rows.filter(row => !onInputLayer(row.name)).reduce((sum, row) => sum + row.bytes, 0)
  const perLayer = (shape.kvElements + shape.indexerElements) / shape.attentionLayers
  const caches = Math.round((shape.kvElements + shape.indexerElements + nextnLayers * perLayer) * window * kvBytesPerElement('f16'))
  return weights + caches + shape.recurrentBytes + qwen4expCompute(shape, window, GGUF_FIT_UBATCH) + projector + GGUF_FIT_MARGIN_BYTES
}

export function ggufDerivedFit(input: GgufFitInput): GgufFit | undefined {
  const derived = derivedShapeOf(input)
  if (derived === undefined) return undefined
  const { shape, rows, projector, nextnLayers } = derived
  const first = input.headers[0]!
  const lazyTable = rows.some(row => row.name.startsWith(GGUF_LAZY_TENSOR + '.'))
  const weights = rows.filter(row => !onInputLayer(row.name) && (layerOf(row.name) ?? 0) < shape.layers).reduce((sum, row) => sum + row.bytes, 0)
  const headWeights = rows.filter(row => (layerOf(row.name) ?? 0) >= shape.layers).reduce((sum, row) => sum + row.bytes, 0)
  const headElements = (nextnLayers * (shape.kvElements + shape.indexerElements)) / shape.attentionLayers
  const optionAt = (window: number, cache: GgufCacheType, draft: boolean): GgufFitOption => {
    const caches = Math.round((shape.kvElements + shape.indexerElements) * window * kvBytesPerElement(cache))
    const compute = qwen4expCompute(shape, window, GGUF_FIT_UBATCH)
    const head = draft ? headWeights + Math.round(headElements * window * kvBytesPerElement(GGUF_DRAFT.cache)) + qwen4expCompute(shape, window, GGUF_DRAFT.ubatch) : 0
    const parts: GgufFitParts = { weights, caches, recurrent: shape.recurrentBytes, compute, projector, draft: head, margin: GGUF_FIT_MARGIN_BYTES }
    const needBytes = weights + caches + shape.recurrentBytes + compute + projector + head + GGUF_FIT_MARGIN_BYTES
    return { window, cache, draft, needBytes, parts, fits: needBytes <= input.machine.limitBytes }
  }
  const ladder = (rungs: readonly number[], draft: boolean): GgufFitOption[] => {
    const found: GgufFitOption[] = []
    for (const cache of GGUF_CACHE_TYPES) {
      const best = rungs.map(window => optionAt(window, cache, draft)).find(option => option.fits)
      if (best !== undefined && !found.some(option => option.window >= best.window)) found.push(best)
    }
    return found.sort((a, b) => b.window - a.window)
  }
  const windows = ggufFitWindows(shape.trainedWindow)
  const options = ladder(windows, false)
  const drafted = first.tensors.some(name => GGUF_DRAFT_HEAD_TENSOR.test(name)) ? ladder(windows.slice(1), true) : []
  const smallest = optionAt(windows[windows.length - 1]!, 'q4_0', false)
  const chosen = options[0]
  const above = chosen === undefined ? undefined : windows.filter(window => window > chosen.window).at(-1)
  const next = above === undefined ? undefined : optionAt(above, 'q4_0', false)
  return { architecture: first.architecture!, trainedWindow: shape.trainedWindow, limitBytes: input.machine.limitBytes, limitSource: input.machine.source, ...(chosen !== undefined ? { chosen } : {}), ...(next !== undefined ? { next } : {}), options, drafted, smallest, lazyTable }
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
  if (fit.chosen === undefined) return `does not fit · needs ${gibWords(fit.smallest.needBytes)} of ${gibWords(fit.limitBytes)}`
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
